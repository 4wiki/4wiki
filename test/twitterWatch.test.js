const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const config = require("../config.js");

const {
    resolveWatchConfig,
    runTwitterWatchRound,
    startTwitterWatch,
    getActiveWatchTargets,
    migrateGlobalStateIfNeeded,
    reconcileAcknowledgedDeliveries
} = require("../integrations/twitter/twitterWatch.js");
const { StateStore, TweetStatus } = require("../integrations/twitter/eyestalk/store.js");
const { buildModal } = require("../bot/adminPanel.js");
const { EMBED_HOST, buildMessageContent } = require("../integrations/twitter/eyestalk/message.js");
const { getTwitterWatchConfig, resolveTwitterChannelIds } = require("../functions/serverConfig.js");

test("the temporary global disable switch blocks saved server targets", () => {
    assert.equal(getActiveWatchTargets().length, 0);
    const timer = startTwitterWatch({});
    assert.equal(timer, null);
});

test("global watch coverage resolves singular handles and prefers explicit plural handles", () => {
    const guildId = "999999999999999991";
    const originalGlobalConfig = structuredClone(config.TWITTER_WATCH);
    const originalGuildConfig = config.editMe[guildId];
    try {
        config.TWITTER_WATCH.enabled = true;
        config.TWITTER_WATCH.temporarilyDisabled = false;
        config.TWITTER_WATCH.channelId = "shared-channel";
        config.TWITTER_WATCH.handles = [];
        config.TWITTER_WATCH.handle = "doorswiki";
        config.editMe[guildId] = {
            features: { twitterWatch: true },
            twitterWatch: {
                channelIds: ["shared-channel"],
                handles: [],
                handle: "anotherwiki"
            }
        };

        let targets = getActiveWatchTargets({});
        assert.deepEqual(targets.map(target => target.id), [guildId, "global"]);
        assert.equal(targets[0].migrateFromGlobal, undefined);

        config.TWITTER_WATCH.handles = ["doorswiki"];
        config.TWITTER_WATCH.handle = "ignored-global-fallback";
        config.editMe[guildId].twitterWatch.handles = ["doorswiki"];
        config.editMe[guildId].twitterWatch.handle = "ignored-guild-fallback";
        targets = getActiveWatchTargets({});
        assert.deepEqual(targets.map(target => target.id), [guildId]);
        assert.equal(targets[0].migrateFromGlobal, true);
    } finally {
        for (const key of Object.keys(config.TWITTER_WATCH)) delete config.TWITTER_WATCH[key];
        Object.assign(config.TWITTER_WATCH, originalGlobalConfig);
        if (originalGuildConfig === undefined) delete config.editMe[guildId];
        else config.editMe[guildId] = originalGuildConfig;
    }
});

test("migration reopens recent published tweets only for unacknowledged channels", () => {
    const testDir = path.join(__dirname, ".state-test");
    const dbPath = path.join(testDir, `migration-${process.pid}-${Date.now()}.db`);
    fs.mkdirSync(testDir, { recursive: true });
    try {
        const initial = new StateStore(dbPath);
        initial.tryBegin("100");
        initial.mark("100", TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] })
        });
        initial.close();

        migrateGlobalStateIfNeeded({
            id: "guild-a",
            dbPath,
            globalChannelIds: ["channel-a"],
            watchConfig: { channelIds: ["channel-a", "channel-b"], catchUpMaxAgeHours: 24 },
            migrateFromGlobal: true
        });

        const migrated = new StateStore(dbPath);
        const row = migrated.get("100");
        assert.equal(row.status, TweetStatus.FAILED);
        assert.deepEqual(JSON.parse(row.result_json).deliveredChannels, ["channel-a"]);
        migrated.close();

        migrateGlobalStateIfNeeded({
            id: "guild-a",
            dbPath,
            globalChannelIds: ["channel-a"],
            watchConfig: { channelIds: ["channel-a", "channel-b"], catchUpMaxAgeHours: 24 },
            migrateFromGlobal: true
        });
        const retried = new StateStore(dbPath);
        assert.equal(retried.get("100").status, TweetStatus.FAILED);
        retried.close();
    } finally {
        fs.rmSync(dbPath, { force: true });
        fs.rmSync(`${dbPath}-wal`, { force: true });
        fs.rmSync(`${dbPath}-shm`, { force: true });
        try { fs.rmdirSync(testDir); } catch {}
    }
});

test("Wikiguy imports eyestalk without starting Eyestalk's bot or creating data/", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-eyestalk-"));
    const prevCwd = process.cwd();
    try {
        process.chdir(tmpDir);
        const eyestalk = await import("../integrations/twitter/eyestalk/index.js");
        assert.equal(typeof eyestalk.FetcherChain, "function");
        assert.equal(typeof eyestalk.StateStore, "function");
        assert.equal(typeof eyestalk.buildTweetMessage, "function");
        assert.equal(fs.existsSync(path.join(tmpDir, "data")), false);
    } finally {
        process.chdir(prevCwd);
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("runTwitterWatchRound uses Eyestalk primitives and posts via Wikiguy channel", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-round-"));
    try {
        const dbPath = path.join(tmpDir, "state.db");
        const sentMessages = [];
        const mockChannel = {
            async send(payload) {
                sentMessages.push(payload);
            }
        };

        let timelineCalls = 0;
        const mockChain = {
            async start() {},
            async close() {},
            async fetchTweet() {
                return null;
            },
            async fetchUserTimeline() {
                timelineCalls += 1;
                if (timelineCalls === 1) {
                    return [
                        {
                            tweet_id: "100",
                            author_handle: "doorswiki",
                            text: "Initial baseline tweet",
                            url: "https://x.com/doorswiki/status/100",
                            is_retweet: false,
                            is_reply: false,
                            is_quote: false,
                            media: []
                        }
                    ];
                }
                return [
                    {
                        tweet_id: "101",
                        author_handle: "doorswiki",
                        text: "Filtered spam tweet",
                        url: "https://x.com/doorswiki/status/101",
                        is_retweet: false,
                        is_reply: false,
                        is_quote: false,
                        media: []
                    },
                    {
                        tweet_id: "102",
                        author_handle: "doorswiki",
                        text: "Real update!",
                        url: "https://x.com/doorswiki/status/102",
                        is_retweet: false,
                        is_reply: false,
                        is_quote: false,
                        media: [],
                        article: {
                            title: "Update article",
                            text: "A formatted article.",
                            image_url: "https://pbs.twimg.com/media/article.jpg"
                        }
                    }
                ];
            }
        };

        const watchConfig = {
            enabled: true,
            channelId: "123456789",
            handles: ["doorswiki"],
            keywordBlacklist: ["spam"],
            publishGapSeconds: 0
        };

        const round1 = await runTwitterWatchRound(null, {
            watchConfig,
            channel: mockChannel,
            chain: mockChain,
            dbPath,
            tmpDir: path.join(tmpDir, "tmp"),
            skipPublishDelay: true
        });
        assert.equal(round1.fetched, 1);
        assert.equal(round1.published, 0);
        assert.equal(sentMessages.length, 0);

        const round2 = await runTwitterWatchRound(null, {
            watchConfig,
            channel: mockChannel,
            chain: mockChain,
            dbPath,
            tmpDir: path.join(tmpDir, "tmp"),
            skipPublishDelay: true
        });
        assert.equal(round2.fetched, 2);
        assert.equal(round2.filtered, 1);
        assert.equal(round2.published, 1);
        assert.equal(sentMessages.length, 1);
        const { ComponentType, MessageFlags } = require("discord.js");
        assert.equal(sentMessages[0].flags, MessageFlags.IsComponentsV2);
        const [intro, container] = sentMessages[0].components.map((component) => component.toJSON());
        assert.match(intro.content, new RegExp(`https://${EMBED_HOST.replace(/\./g, "\\.")}/doorswiki/status/102`));
        assert.match(intro.content, /@doorswiki/);
        assert.equal(container.type, ComponentType.Container);
        assert.equal(container.components[0].type, ComponentType.MediaGallery);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("runTwitterWatchRound relays each post to every configured channel", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-multi-"));
    try {
        const dbPath = path.join(tmpDir, "state.db");
        const sent = { a: [], b: [] };
        const channels = [
            { async send(payload) { sent.a.push(payload); } },
            { async send(payload) { sent.b.push(payload); } }
        ];

        let timelineCalls = 0;
        const mockChain = {
            async start() {},
            async close() {},
            async fetchTweet() {
                return null;
            },
            async fetchUserTimeline() {
                timelineCalls += 1;
                const tweet_id = timelineCalls === 1 ? "200" : "201";
                return [{
                    tweet_id,
                    author_handle: "doorswiki",
                    text: timelineCalls === 1 ? "Baseline tweet" : "Relayed update",
                    url: `https://x.com/doorswiki/status/${tweet_id}`,
                    is_retweet: false,
                    is_reply: false,
                    is_quote: false,
                    media: []
                }];
            }
        };

        const watchConfig = {
            enabled: true,
            channelIds: ["111111111111111111", "222222222222222222"],
            handles: ["doorswiki"],
            publishGapSeconds: 0
        };

        const round1 = await runTwitterWatchRound(null, {
            watchConfig,
            channels,
            chain: mockChain,
            dbPath,
            tmpDir: path.join(tmpDir, "tmp"),
            skipPublishDelay: true
        });
        assert.equal(round1.published, 0);

        const round2 = await runTwitterWatchRound(null, {
            watchConfig,
            channels,
            chain: mockChain,
            dbPath,
            tmpDir: path.join(tmpDir, "tmp"),
            skipPublishDelay: true
        });
        assert.equal(round2.published, 1);
        assert.equal(sent.a.length, 1);
        assert.equal(sent.b.length, 1);
        assert.match(sent.a[0].content, /status\/201/);
        assert.match(sent.b[0].content, /status\/201/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("failed lookups for acknowledged destinations do not block recovery or its publication budget", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-unresolved-channel-"));
    const sent = { a: [], b: [] };
    let channelBAvailable = false;
    let channelAAvailable = true;
    let timelineCalls = 0;
    const tweets = ["401", "402"].map(tweet_id => ({
        tweet_id,
        created_at: new Date().toISOString(),
        author_handle: "doorswiki",
        text: "A recent update",
        url: `https://x.com/doorswiki/status/${tweet_id}`,
        is_retweet: false,
        is_reply: false,
        is_quote: false,
        media: []
    }));
    const chain = {
        async start() {},
        async close() {},
        async fetchTweet(id) { return tweets.find(tweet => tweet.tweet_id === id) || null; },
        async fetchUserTimeline() {
            timelineCalls += 1;
            return timelineCalls === 1 ? tweets : [];
        }
    };
    const client = {
        channels: {
            async fetch(id) {
                if (id === "channel-a" && channelAAvailable) return { id, guildId: "guild-a", async send(payload) { sent.a.push(payload); } };
                if (id === "channel-b" && channelBAvailable) return { id, guildId: "guild-a", async send(payload) { sent.b.push(payload); } };
                throw new Error("channel unavailable");
            }
        }
    };
    const options = {
        watchConfig: {
            enabled: true,
            channelIds: ["channel-a", "channel-b"],
            handles: ["doorswiki"],
            catchUpMaxAgeHours: 24,
            maxPublishPerRound: 1,
            publishGapSeconds: 0
        },
        chain,
        dbPath: path.join(tmpDir, "state.db"),
        tmpDir: path.join(tmpDir, "tmp"),
        skipPublishDelay: true
    };

    try {
        const first = await runTwitterWatchRound(client, options);
        assert.equal(first.failed, 1);
        assert.equal(sent.a.length, 1);
        assert.equal(sent.b.length, 0);

        channelAAvailable = false;
        channelBAvailable = true;
        const retry = await runTwitterWatchRound(client, options);
        assert.equal(retry.published, 1);
        assert.equal(sent.a.length, 1);
        assert.equal(sent.b.length, 1);
        assert.equal(timelineCalls, 1, "the recovered delivery uses the publication budget before fetching another timeline");
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("failed catch-up relays retain the cutoff marker for still-missing destinations", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-catchup-retry-"));
    const dbPath = path.join(tmpDir, "state.db");
    const initial = new StateStore(dbPath);
    initial.tryBegin("catch-up-retry");
    initial.mark("catch-up-retry", TweetStatus.FAILED, {
        error: "catch-up pending for destination(s): channel-b",
        resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] }),
        watchedHandle: "doorswiki"
    });
    initial.close();

    let tweetAgeHours = 23;
    let channelBAttempts = 0;
    const tweet = {
        tweet_id: "catch-up-retry",
        get created_at() { return new Date(Date.now() - tweetAgeHours * 60 * 60 * 1000); },
        author_handle: "doorswiki",
        text: "Catch-up retry",
        url: "https://x.com/doorswiki/status/catch-up-retry",
        media: []
    };
    const chain = {
        async start() {},
        async close() {},
        async fetchTweet() { return tweet; },
        async fetchUserTimeline() { return []; }
    };
    const options = {
        watchConfig: {
            enabled: true,
            channelIds: ["channel-a", "channel-b"],
            handles: ["doorswiki"],
            catchUpMaxAgeHours: 24,
            maxTweetAgeDays: 30,
            publishGapSeconds: 0
        },
        channels: [
            { id: "channel-a", async send() { assert.fail("already-acknowledged channel must not receive a duplicate"); } },
            { id: "channel-b", async send() {
                channelBAttempts += 1;
                if (channelBAttempts === 1) throw new Error("temporarily unavailable");
            } }
        ],
        chain,
        dbPath,
        skipPublishDelay: true
    };

    try {
        await runTwitterWatchRound(null, options);
        const afterFailure = new StateStore(dbPath);
        assert.equal(
            afterFailure.get("catch-up-retry").last_error,
            "catch-up pending for destination(s): channel-b"
        );
        afterFailure.close();

        tweetAgeHours = 25;
        await runTwitterWatchRound(null, options);
        const afterExpiry = new StateStore(dbPath);
        assert.equal(afterExpiry.get("catch-up-retry").status, TweetStatus.FILTERED);
        assert.equal(afterExpiry.get("catch-up-retry").reason, "outside catch-up window");
        assert.equal(channelBAttempts, 1);
        afterExpiry.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("recovered migration rows use tweet publication time for the catch-up cutoff", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-migration-age-"));
    try {
        const dbPath = path.join(tmpDir, "state.db");
        const store = new StateStore(dbPath);
        store.tryBegin("old-catch-up");
        store.mark("old-catch-up", TweetStatus.FAILED, {
            error: "catch-up pending for destination(s): channel-b",
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] })
        });
        store.close();

        const sent = [];
        const oldTweet = {
            tweet_id: "old-catch-up",
            created_at: new Date(Date.now() - 48 * 60 * 60 * 1000),
            author_handle: "doorswiki",
            text: "Outside the catch-up window",
            url: "https://x.com/doorswiki/status/old-catch-up",
            media: []
        };
        const chain = {
            async start() {},
            async close() {},
            async fetchTweet() { return oldTweet; },
            async fetchUserTimeline() { return []; }
        };
        await runTwitterWatchRound(null, {
            watchConfig: {
                enabled: true,
                channelIds: ["channel-a", "channel-b"],
                handles: ["doorswiki"],
                catchUpMaxAgeHours: 24,
                publishGapSeconds: 0
            },
            channels: [{ id: "channel-a", async send(payload) { sent.push(payload); } }],
            chain,
            dbPath,
            skipPublishDelay: true
        });

        const verified = new StateStore(dbPath);
        assert.equal(verified.get("old-catch-up").status, TweetStatus.FILTERED);
        assert.equal(verified.get("old-catch-up").reason, "outside catch-up window");
        assert.equal(sent.length, 0);
        verified.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("recovery fetches are bounded per round and rotate across retry rows", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-recovery-limit-"));
    const dbPath = path.join(tmpDir, "state.db");
    const store = new StateStore(dbPath);
    for (const id of ["retry-a", "retry-b", "retry-c", "retry-d", "retry-e"]) {
        store.tryBegin(id);
        store.setWatchedHandle(id, "doorswiki");
    }
    store.close();

    const fetched = [];
    let timelineCalls = 0;
    const chain = {
        async start() {},
        async close() {},
        async fetchTweet(id) {
            fetched.push(id);
            throw new Error("temporary fetch failure");
        },
        async fetchUserTimeline() {
            timelineCalls += 1;
            return [];
        }
    };
    const options = {
        watchConfig: {
            enabled: true,
            channelIds: ["channel-a"],
            handles: ["doorswiki"],
            maxPublishPerRound: 2,
            publishGapSeconds: 0
        },
        channels: [{ id: "channel-a", async send() {} }],
        chain,
        dbPath,
        skipPublishDelay: true
    };

    try {
        await runTwitterWatchRound(null, options);
        assert.equal(fetched.length, 2);
        assert.equal(timelineCalls, 1);
        await runTwitterWatchRound(null, options);
        assert.equal(fetched.length, 4);
        assert.equal(new Set(fetched).size, 4);
        assert.equal(timelineCalls, 2);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("guild-watch acknowledgments are reconciled before the global watch resumes", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-handoff-"));
    try {
        const globalDbPath = path.join(tmpDir, "global.db");
        const guildDbPath = path.join(tmpDir, "guild.db");
        const twitterEpoch = 1288834974657n;
        const newHandoffTweetId = String((BigInt(Date.now() - 60 * 60 * 1000) - twitterEpoch) << 22n);
        const global = new StateStore(globalDbPath);
        global.tryBegin("handoff-tweet");
        global.mark("handoff-tweet", TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] })
        });
        global.tryBegin("retryable-global-tweet");
        global.mark("retryable-global-tweet", TweetStatus.FAILED, {
            error: "temporary destination failure",
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] }),
            watchedHandle: "doorswiki",
            incAttempt: true
        });
        global.close();

        const guild = new StateStore(guildDbPath);
        guild.tryBegin("handoff-tweet");
        guild.mark("handoff-tweet", TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a", "channel-b", "channel-c"] }),
            watchedHandle: "doorswiki"
        });
        guild.tryBegin(newHandoffTweetId);
        guild.mark(newHandoffTweetId, TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] }),
            watchedHandle: "doorswiki"
        });
        guild.tryBegin("guild-only-tweet");
        guild.mark("guild-only-tweet", TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] }),
            watchedHandle: "guildonly"
        });
        guild.tryBegin("retryable-global-tweet");
        guild.mark("retryable-global-tweet", TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a", "channel-b"] }),
            watchedHandle: "doorswiki"
        });
        guild.close();

        const emptyDbPath = path.join(tmpDir, "empty.db");
        fs.writeFileSync(emptyDbPath, Buffer.alloc(0));
        const missingTableDbPath = path.join(tmpDir, "missing-table.db");
        const missingTable = new DatabaseSync(missingTableDbPath);
        missingTable.exec("CREATE TABLE unrelated (id TEXT)");
        missingTable.close();

        assert.equal(reconcileAcknowledgedDeliveries({
            id: "global",
            dbPath: globalDbPath,
            watchConfig: { channelIds: ["channel-a", "channel-b", "channel-c"], handles: ["doorswiki"] }
        }, [
            { id: "zero-byte", dbPath: emptyDbPath },
            { id: "no-tweets-table", dbPath: missingTableDbPath },
            { id: "guild-a", dbPath: guildDbPath }
        ]), 3);

        const reconciled = new StateStore(globalDbPath);
        assert.equal(reconciled.get("handoff-tweet").status, TweetStatus.PUBLISHED);
        assert.deepEqual(
            JSON.parse(reconciled.get("handoff-tweet").result_json).deliveredChannels,
            ["channel-a", "channel-b", "channel-c"]
        );
        assert.equal(reconciled.get(newHandoffTweetId).status, TweetStatus.FAILED);
        assert.deepEqual(
            JSON.parse(reconciled.get(newHandoffTweetId).result_json).deliveredChannels,
            ["channel-a"]
        );
        assert.equal(reconciled.get(newHandoffTweetId).watched_handle, "doorswiki");
        assert.equal(reconciled.get("guild-only-tweet"), null);
        assert.equal(reconciled.get("retryable-global-tweet").last_error, "temporary destination failure");
        assert.deepEqual(
            JSON.parse(reconciled.get("retryable-global-tweet").result_json).deliveredChannels,
            ["channel-a", "channel-b"]
        );
        assert.ok(reconciled.retryableFailed(3).some(row => row.tweet_id === "retryable-global-tweet"));
        reconciled.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("expired acknowledged tweets keep their delivery record without catch-up retries", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-expired-handoff-"));
    try {
        const globalDbPath = path.join(tmpDir, "global.db");
        const guildDbPath = path.join(tmpDir, "guild.db");
        const twitterEpoch = 1288834974657n;
        const expiredTweetId = String((BigInt(Date.now() - 48 * 60 * 60 * 1000) - twitterEpoch) << 22n);

        const guild = new StateStore(guildDbPath);
        guild.tryBegin(expiredTweetId);
        guild.mark(expiredTweetId, TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] }),
            watchedHandle: "doorswiki"
        });
        guild.close();

        assert.equal(reconcileAcknowledgedDeliveries({
            id: "global",
            dbPath: globalDbPath,
            watchConfig: {
                channelIds: ["channel-a", "channel-b"],
                handles: ["doorswiki"],
                maxTweetAgeDays: 30,
                catchUpMaxAgeHours: 24
            }
        }, [{ id: "guild-a", dbPath: guildDbPath }]), 1);

        const global = new StateStore(globalDbPath);
        const row = global.get(expiredTweetId);
        assert.equal(row.status, TweetStatus.PUBLISHED);
        assert.equal(row.last_error, "");
        assert.deepEqual(JSON.parse(row.result_json).deliveredChannels, ["channel-a"]);
        global.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("guild acknowledgments preserve an unfinished global retry past the catch-up cutoff", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-expired-retry-"));
    try {
        const globalDbPath = path.join(tmpDir, "global.db");
        const guildDbPath = path.join(tmpDir, "guild.db");
        const twitterEpoch = 1288834974657n;
        const oldTweetId = String((BigInt(Date.now() - 48 * 60 * 60 * 1000) - twitterEpoch) << 22n);

        const global = new StateStore(globalDbPath);
        global.tryBegin(oldTweetId);
        global.mark(oldTweetId, TweetStatus.FAILED, {
            error: "temporary destination failure",
            watchedHandle: "doorswiki"
        });
        global.close();

        const guild = new StateStore(guildDbPath);
        guild.tryBegin(oldTweetId);
        guild.mark(oldTweetId, TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] }),
            watchedHandle: "doorswiki"
        });
        guild.close();

        reconcileAcknowledgedDeliveries({
            id: "global",
            dbPath: globalDbPath,
            watchConfig: {
                channelIds: ["channel-a", "channel-b"],
                handles: ["doorswiki"],
                maxTweetAgeDays: 30,
                catchUpMaxAgeHours: 24
            }
        }, [{ id: "guild-a", dbPath: guildDbPath }]);

        const retried = new StateStore(globalDbPath);
        const row = retried.get(oldTweetId);
        assert.equal(row.status, TweetStatus.FAILED);
        assert.equal(row.last_error, "temporary destination failure");
        assert.deepEqual(JSON.parse(row.result_json).deliveredChannels, ["channel-a"]);
        retried.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("new destinations on a completed delivery use the catch-up cutoff", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-completed-catchup-"));
    try {
        const globalDbPath = path.join(tmpDir, "global.db");
        const guildDbPath = path.join(tmpDir, "guild.db");
        const twitterEpoch = 1288834974657n;
        const recentTweetId = String((BigInt(Date.now() - 60 * 60 * 1000) - twitterEpoch) << 22n);

        const global = new StateStore(globalDbPath);
        global.tryBegin(recentTweetId);
        global.mark(recentTweetId, TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] }),
            watchedHandle: "doorswiki"
        });
        global.close();

        const guild = new StateStore(guildDbPath);
        guild.tryBegin(recentTweetId);
        guild.mark(recentTweetId, TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] }),
            watchedHandle: "doorswiki"
        });
        guild.close();

        reconcileAcknowledgedDeliveries({
            id: "global",
            dbPath: globalDbPath,
            watchConfig: {
                channelIds: ["channel-a", "channel-b"],
                handles: ["doorswiki"],
                maxTweetAgeDays: 30,
                catchUpMaxAgeHours: 24
            }
        }, [{ id: "guild-a", dbPath: guildDbPath }]);

        const catchUp = new StateStore(globalDbPath);
        const row = catchUp.get(recentTweetId);
        assert.equal(row.status, TweetStatus.FAILED);
        assert.equal(row.last_error, "catch-up pending for destination(s): channel-b");
        assert.deepEqual(JSON.parse(row.result_json).deliveredChannels, ["channel-a"]);
        catchUp.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("retry rows from a replaced feed are not delivered to the new handles", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-feed-replaced-"));
    try {
        const dbPath = path.join(tmpDir, "state.db");
        const store = new StateStore(dbPath);
        store.tryBegin("old-feed-tweet");
        store.mark("old-feed-tweet", TweetStatus.FAILED, {
            error: "temporary failure",
            watchedHandle: "oldfeed"
        });
        store.close();

        let tweetFetches = 0;
        const sent = [];
        const chain = {
            async start() {},
            async close() {},
            async fetchTweet() { tweetFetches += 1; return null; },
            async fetchUserTimeline() { return []; }
        };
        await runTwitterWatchRound(null, {
            watchConfig: {
                enabled: true,
                channelIds: ["channel-a"],
                handles: ["newfeed"],
                publishGapSeconds: 0
            },
            channels: [{ id: "channel-a", async send(payload) { sent.push(payload); } }],
            chain,
            dbPath,
            skipPublishDelay: true
        });

        assert.equal(tweetFetches, 0);
        assert.equal(sent.length, 0);
        const verified = new StateStore(dbPath);
        assert.equal(verified.get("old-feed-tweet").status, TweetStatus.FAILED);
        verified.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("reconciliation reads legacy guild databases without watched-handle metadata", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-legacy-handoff-"));
    try {
        const globalDbPath = path.join(tmpDir, "global.db");
        const guildDbPath = path.join(tmpDir, "guild.db");
        const twitterEpoch = 1288834974657n;
        const legacyTweetId = String((BigInt(Date.now() - 60 * 60 * 1000) - twitterEpoch) << 22n);
        const global = new StateStore(globalDbPath);
        global.tryBegin(legacyTweetId);
        global.mark(legacyTweetId, TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-a"] })
        });
        global.close();

        const guildDb = new DatabaseSync(guildDbPath);
        guildDb.exec(`
            CREATE TABLE tweets (
                tweet_id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                result_json TEXT,
                updated_at TEXT
            );
            INSERT INTO tweets VALUES (
                '${legacyTweetId}',
                'published',
                '{"deliveredChannels":["channel-a","channel-b"]}',
                '2026-01-01T00:00:00Z'
            );
        `);
        guildDb.close();

        assert.equal(reconcileAcknowledgedDeliveries({
            id: "global",
            dbPath: globalDbPath,
            watchConfig: { channelIds: ["channel-a", "channel-b", "channel-c"], handles: ["doorswiki"] }
        }, [{ id: "guild-a", dbPath: guildDbPath }]), 1);

        const reconciled = new StateStore(globalDbPath);
        assert.equal(reconciled.get(legacyTweetId).status, TweetStatus.FAILED);
        assert.equal(reconciled.get(legacyTweetId).last_error, "catch-up pending for destination(s): channel-c");
        assert.deepEqual(
            JSON.parse(reconciled.get(legacyTweetId).result_json).deliveredChannels,
            ["channel-a", "channel-b"]
        );
        reconciled.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("unknown legacy acknowledgments wait for global timeline eligibility", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-unknown-handoff-"));
    try {
        const globalDbPath = path.join(tmpDir, "global.db");
        const guildDbPath = path.join(tmpDir, "guild.db");
        const tweetId = "legacy-unknown-handoff";
        const guildDb = new DatabaseSync(guildDbPath);
        guildDb.exec(`
            CREATE TABLE tweets (
                tweet_id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                result_json TEXT,
                updated_at TEXT
            );
            INSERT INTO tweets VALUES (
                '${tweetId}',
                'published',
                '{"deliveredChannels":["channel-a"]}',
                '2026-12-25T00:00:00Z'
            );
        `);
        guildDb.close();

        assert.equal(reconcileAcknowledgedDeliveries({
            id: "global",
            dbPath: globalDbPath,
            watchConfig: { channelIds: ["channel-a", "channel-b"], handles: ["doorswiki"] }
        }, [{ id: "guild-a", dbPath: guildDbPath }]), 1);

        const imported = new StateStore(globalDbPath);
        assert.equal(imported.get(tweetId), null);
        assert.deepEqual(
            JSON.parse(imported.getMeta(`twitter-watch:legacy-ack:${tweetId}`)),
            ["channel-a"]
        );
        imported.close();

        const sent = [];
        const tweet = {
            tweet_id: tweetId,
            author_handle: "doorswiki",
            text: "Timeline-eligible legacy post",
            url: `https://x.com/doorswiki/status/${tweetId}`,
            created_at: new Date(),
            is_retweet: false,
            is_reply: false,
            is_quote: false,
            media: []
        };
        await runTwitterWatchRound(null, {
            watchConfig: {
                enabled: true,
                channelIds: ["channel-a", "channel-b"],
                handles: ["doorswiki"],
                publishGapSeconds: 0
            },
            channels: [
                { id: "channel-a", async send() { sent.push("channel-a"); } },
                { id: "channel-b", async send() { sent.push("channel-b"); } }
            ],
            chain: {
                async start() {},
                async close() {},
                async fetchTweet() { return null; },
                async fetchUserTimeline() { return [tweet]; }
            },
            dbPath: globalDbPath,
            skipPublishDelay: true
        });

        assert.deepEqual(sent, ["channel-b"]);
        const completed = new StateStore(globalDbPath);
        assert.equal(completed.get(tweetId).status, TweetStatus.PUBLISHED);
        assert.deepEqual(
            JSON.parse(completed.get(tweetId).result_json).deliveredChannels,
            ["channel-a", "channel-b"]
        );
        assert.equal(completed.getMeta(`twitter-watch:legacy-ack:${tweetId}`), null);
        completed.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("overlapping watches import acknowledged destinations before retrying", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-overlapping-watches-"));
    try {
        const globalDbPath = path.join(tmpDir, "global.db");
        const guildDbPath = path.join(tmpDir, "guild.db");
        const twitterEpoch = 1288834974657n;
        const tweetId = String((BigInt(Date.now() - 60 * 60 * 1000) - twitterEpoch) << 22n);

        const global = new StateStore(globalDbPath);
        global.tryBegin(tweetId);
        global.mark(tweetId, TweetStatus.PUBLISHED, {
            resultJson: JSON.stringify({ deliveredChannels: ["channel-b"] }),
            watchedHandle: "doorswiki"
        });
        global.close();

        const target = {
            id: "guild-a",
            dbPath: guildDbPath,
            watchConfig: {
                channelIds: ["channel-b", "channel-c"],
                handles: ["doorswiki"],
                maxTweetAgeDays: 30,
                catchUpMaxAgeHours: 24
            }
        };
        assert.equal(
            reconcileAcknowledgedDeliveries(target, [{ id: "global", dbPath: globalDbPath }]),
            1
        );

        const imported = new StateStore(guildDbPath);
        const importedRow = imported.get(tweetId);
        assert.equal(importedRow.status, TweetStatus.FAILED);
        assert.equal(importedRow.last_error, "catch-up pending for destination(s): channel-c");
        assert.deepEqual(JSON.parse(importedRow.result_json).deliveredChannels, ["channel-b"]);
        imported.close();

        const sent = [];
        const tweet = {
            tweet_id: tweetId,
            author_handle: "doorswiki",
            text: "Overlapping watch post",
            url: `https://x.com/doorswiki/status/${tweetId}`,
            created_at: new Date(),
            is_retweet: false,
            is_reply: false,
            is_quote: false,
            media: []
        };
        await runTwitterWatchRound(null, {
            watchConfig: { enabled: true, ...target.watchConfig, publishGapSeconds: 0 },
            channels: [
                { id: "channel-b", async send() { sent.push("channel-b"); } },
                { id: "channel-c", async send() { sent.push("channel-c"); } }
            ],
            chain: {
                async start() {},
                async close() {},
                async fetchTweet() { return tweet; },
                async fetchUserTimeline() { return []; }
            },
            dbPath: guildDbPath,
            skipPublishDelay: true
        });

        assert.deepEqual(sent, ["channel-c"]);
        const completed = new StateStore(guildDbPath);
        assert.deepEqual(
            JSON.parse(completed.get(tweetId).result_json).deliveredChannels,
            ["channel-b", "channel-c"]
        );
        completed.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("resolveWatchConfig applies TWITTER_WATCH_* env overrides over config defaults", () => {
    const base = {
        enabled: false,
        channelId: "",
        handles: [],
        nitterBaseUrl: "",
        proxy: "",
        keywordBlacklist: []
    };
    const resolved = resolveWatchConfig(base, {
        TWITTER_WATCH_HANDLES: "@doorswiki, lsplash",
        TWITTER_WATCH_NITTER_BASE_URL: "https://nitter.example",
        TWITTER_WATCH_PROXY: "http://127.0.0.1:7890",
        TWITTER_WATCH_KEYWORD_BLACKLIST: "spam, re:^test"
    });
    assert.deepEqual(resolved.handles, ["doorswiki", "lsplash"]);
    assert.equal(resolved.nitterBaseUrl, "https://nitter.example");
    assert.equal(resolved.proxy, "http://127.0.0.1:7890");
    assert.deepEqual(resolved.keywordBlacklist, ["spam", "re:^test"]);
});

test("resolveTwitterChannelIds reads the channel list and falls back to the legacy id", () => {
    assert.deepEqual(resolveTwitterChannelIds({ channelIds: ["1", "2", "2", " "] }), ["1", "2"]);
    assert.deepEqual(resolveTwitterChannelIds({ channelId: "3" }), ["3"]);
    assert.deepEqual(resolveTwitterChannelIds({ channelIds: [], channelId: "3" }), []);
    assert.deepEqual(resolveTwitterChannelIds(null), []);
});

test("getTwitterWatchConfig returns defaults when guild has no overrides", () => {
    const cfg = getTwitterWatchConfig("000000000000000000");
    assert.equal(cfg.enabled, false);
    assert.deepEqual(cfg.handles, []);
    assert.deepEqual(cfg.channelIds, []);
});

test("runTwitterWatchRound catches up recent posts on the first round without replaying old ones", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-catchup-"));
    try {
        const dbPath = path.join(tmpDir, "state.db");
        const sent = [];
        const channel = { async send(payload) { sent.push(payload); } };
        const oldDate = new Date("2025-01-15T00:00:00Z");
        const recentDate = new Date(Date.now() - 60 * 60 * 1000);
        const timeline = [
            {
                tweet_id: "500",
                author_handle: "doorswiki",
                text: "old 2025 post",
                url: "https://x.com/doorswiki/status/500",
                created_at: oldDate,
                media: []
            },
            {
                tweet_id: "501",
                author_handle: "doorswiki",
                text: "posted while restarting",
                url: "https://x.com/doorswiki/status/501",
                created_at: recentDate,
                media: []
            }
        ];

        const mockChain = {
            async start() {},
            async close() {},
            async fetchTweet() {
                return null;
            },
            async fetchUserTimeline() {
                return timeline;
            }
        };
        const watchConfig = {
            enabled: true,
            channelId: "123456789",
            handles: ["doorswiki"],
            publishGapSeconds: 0
        };
        const roundOptions = {
            watchConfig,
            channel,
            chain: mockChain,
            dbPath,
            tmpDir: path.join(tmpDir, "tmp"),
            skipPublishDelay: true
        };

        const round1 = await runTwitterWatchRound(null, roundOptions);
        assert.equal(round1.published, 1);
        assert.equal(sent.length, 1);
        assert.match(sent[0].content, /status\/501/);

        const round2 = await runTwitterWatchRound(null, roundOptions);
        assert.equal(round2.published, 0);
        assert.equal(sent.length, 1);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("runTwitterWatchRound skips posts older than maxTweetAgeDays", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-age-"));
    try {
        const dbPath = path.join(tmpDir, "state.db");
        const sent = [];
        const channel = { async send(payload) { sent.push(payload); } };
        const oldDate = new Date("2025-01-15T00:00:00Z");
        const newDate = new Date();

        let timelineCalls = 0;
        const mockChain = {
            async start() {},
            async close() {},
            async fetchTweet() {
                return null;
            },
            async fetchUserTimeline() {
                timelineCalls += 1;
                if (timelineCalls === 1) {
                    return [{
                        tweet_id: "1000",
                        author_handle: "doorswiki",
                        text: "baseline",
                        url: "https://x.com/doorswiki/status/1000",
                        created_at: oldDate,
                        media: []
                    }];
                }
                return [
                    {
                        tweet_id: "1001",
                        author_handle: "doorswiki",
                        text: "old 2025 post",
                        url: "https://x.com/doorswiki/status/1001",
                        created_at: oldDate,
                        media: []
                    },
                    {
                        tweet_id: "1002",
                        author_handle: "doorswiki",
                        text: "new post",
                        url: "https://x.com/doorswiki/status/1002",
                        created_at: newDate,
                        media: []
                    }
                ];
            }
        };

        const watchConfig = {
            enabled: true,
            channelId: "123456789",
            handles: ["doorswiki"],
            maxTweetAgeDays: 30,
            publishGapSeconds: 0
        };
        const roundOptions = {
            watchConfig,
            channel,
            chain: mockChain,
            dbPath,
            tmpDir: path.join(tmpDir, "tmp"),
            skipPublishDelay: true
        };

        await runTwitterWatchRound(null, roundOptions);
        const round2 = await runTwitterWatchRound(null, roundOptions);

        assert.equal(round2.filtered, 1);
        assert.equal(round2.published, 1);
        assert.equal(sent.length, 1);
        assert.match(sent[0].content, /status\/1002/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("NitterFetcher.fetchUserTimeline keeps the most recent limit tweets and compares 64-bit IDs accurately", async () => {
    const { NitterFetcher } = await import("../integrations/twitter/eyestalk/index.js");
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <item>
      <title>Newest 2026 post B</title>
      <dc:creator>@twostacking</dc:creator>
      <description><![CDATA[<p>Newest 2026 post B</p>]]></description>
      <pubDate>Sun, 20 Dec 2026 00:59:36 GMT</pubDate>
      <guid isPermaLink="false">2134453629549691186</guid>
      <link>https://nitter.netbub.com/twostacking/status/2134453629549691186#m</link>
    </item>
    <item>
      <title>Newest 2026 post A</title>
      <dc:creator>@twostacking</dc:creator>
      <description><![CDATA[<p>Newest 2026 post A</p>]]></description>
      <pubDate>Sun, 20 Dec 2026 00:58:00 GMT</pubDate>
      <guid isPermaLink="false">2134453629549691185</guid>
      <link>https://nitter.netbub.com/twostacking/status/2134453629549691185#m</link>
    </item>
    <item>
      <title>Old 2023 post 2</title>
      <dc:creator>@twostacking</dc:creator>
      <description><![CDATA[<p>Old 2023 post 2</p>]]></description>
      <pubDate>Tue, 10 Oct 2023 12:00:00 GMT</pubDate>
      <guid isPermaLink="false">1711713100000000000</guid>
      <link>https://nitter.netbub.com/twostacking/status/1711713100000000000#m</link>
    </item>
    <item>
      <title>Old 2023 post 1</title>
      <dc:creator>@twostacking</dc:creator>
      <description><![CDATA[<p>Old 2023 post 1</p>]]></description>
      <pubDate>Mon, 09 Oct 2023 12:00:00 GMT</pubDate>
      <guid isPermaLink="false">1711350700000000000</guid>
      <link>https://nitter.netbub.com/twostacking/status/1711350700000000000#m</link>
    </item>
  </channel>
</rss>`;

    const fetcher = new NitterFetcher({ baseUrl: "https://nitter.netbub.com" });
    fetcher.fetch = async () => ({
        ok: true,
        status: 200,
        async text() {
            return rssXml;
        }
    });

    const recent = await fetcher.fetchUserTimeline({
        targetHandle: "twostacking",
        sinceId: null,
        limit: 2
    });
    assert.deepEqual(
        recent.map((t) => t.tweet_id),
        ["2134453629549691185", "2134453629549691186"]
    );

    const since = await fetcher.fetchUserTimeline({
        targetHandle: "twostacking",
        sinceId: "2134453629549691185",
        limit: 2
    });
    assert.deepEqual(
        since.map((t) => t.tweet_id),
        ["2134453629549691186"]
    );
});

test("NitterFetcher reports HTTP 429 as retryable and keeps its Retry-After", async () => {
    const { NitterFetcher, RetryableError } = await import("../integrations/twitter/eyestalk/index.js");
    const fetcher = new NitterFetcher({ baseUrl: "https://nitter.example" });
    fetcher.fetch = async () => ({
        ok: false,
        status: 429,
        headers: { get: (name) => (name.toLowerCase() === "retry-after" ? "2" : null) }
    });

    await assert.rejects(
        () => fetcher.fetchUserTimeline({ targetHandle: "doorswiki" }),
        (err) => err instanceof RetryableError && err.status === 429 && err.retryAfterMs === 2000
    );
});

test("NitterFetcher reports HTTP 502 as retryable", async () => {
    const { NitterFetcher, RetryableError } = await import("../integrations/twitter/eyestalk/index.js");
    const fetcher = new NitterFetcher({ baseUrl: "https://nitter.example" });
    fetcher.fetch = async () => ({
        ok: false,
        status: 502,
        headers: { get: () => null }
    });

    await assert.rejects(
        () => fetcher.fetchUserTimeline({ targetHandle: "doorswiki" }),
        (err) => err instanceof RetryableError && err.status === 502
    );
});

test("FetcherChain retries a rate-limited backend after its Retry-After", async () => {
    const { FetcherChain, RetryableError } = await import("../integrations/twitter/eyestalk/index.js");
    let calls = 0;
    const fetcher = {
        name: "flaky",
        supportsTimeline: true,
        async fetchUserTimeline() {
            calls += 1;
            if (calls === 1) throw new RetryableError("HTTP 429", { retryAfterMs: 5, status: 429 });
            return [{ tweet_id: "1" }];
        }
    };

    const chain = new FetcherChain([fetcher]);
    const tweets = await chain.fetchUserTimeline({ targetHandle: "doorswiki" });

    assert.deepEqual(tweets, [{ tweet_id: "1" }]);
    assert.equal(calls, 2);
});

test("FetcherChain retries a backend that failed with a transient 5xx", async () => {
    const { FetcherChain, RetryableError } = await import("../integrations/twitter/eyestalk/index.js");
    let calls = 0;
    const fetcher = {
        name: "flaky",
        supportsTimeline: true,
        async fetchUserTimeline() {
            calls += 1;
            if (calls === 1) throw new RetryableError("HTTP 502", { status: 502 });
            return [{ tweet_id: "2" }];
        }
    };

    const chain = new FetcherChain([fetcher], { transientCooldownMs: 5 });
    const tweets = await chain.fetchUserTimeline({ targetHandle: "doorswiki" });

    assert.deepEqual(tweets, [{ tweet_id: "2" }]);
    assert.equal(calls, 2);
});

test("FetcherChain parks a rate-limited backend instead of waiting out a long Retry-After", async () => {
    const { FetcherChain, RetryableError } = await import("../integrations/twitter/eyestalk/index.js");
    const fetcher = {
        name: "flaky",
        supportsTimeline: true,
        async fetchUserTimeline() {
            throw new RetryableError("HTTP 429", { retryAfterMs: 10 * 60 * 1000, status: 429 });
        }
    };

    const chain = new FetcherChain([fetcher], { maxRetryWaitMs: 1000 });
    const startedAt = Date.now();
    await assert.rejects(
        () => chain.fetchUserTimeline({ targetHandle: "doorswiki" }),
        /All available backends failed/
    );
    assert.ok(Date.now() - startedAt < 1000, "should not wait out the long Retry-After");

    // parked until the Retry-After elapses, so the next call skips it
    await assert.rejects(
        () => chain.fetchUserTimeline({ targetHandle: "doorswiki" }),
        /No available backend/
    );
});

test("buildMessageContent distinguishes a normal tweet from a retweet", () => {
    const tweet = {
        author_handle: "DoorsWiki",
        url: "https://x.com/DoorsWiki/status/123",
        is_retweet: false,
        text: "Hello"
    };
    assert.match(buildMessageContent(tweet), /New \*\*\[tweet\]\(https:\/\/fxtwitter\.com\/DoorsWiki\/status\/123\)\*\* from \[@DoorsWiki\]/);

    const retweet = {
        ...tweet,
        is_retweet: true,
        retweeted_author_handle: "PM_FOUR4",
        text: "ONGOING PIZZA PARTY"
    };
    assert.match(
        buildMessageContent(retweet),
        /New \*\*\[retweet\]\(https:\/\/fxtwitter\.com\/DoorsWiki\/status\/123\)\*\* from \[@DoorsWiki\]\(<https:\/\/x\.com\/DoorsWiki>\) of \[@PM_FOUR4\]\(<https:\/\/x\.com\/PM_FOUR4>\)'s tweet/
    );

    // Fall back to the "RT @handle:" prefix when a fetcher omits the field.
    assert.match(
        buildMessageContent({ ...retweet, retweeted_author_handle: "", text: "RT @PM_FOUR4: hello" }),
        /of \[@PM_FOUR4\]\(<https:\/\/x\.com\/PM_FOUR4>\)'s tweet/
    );
});

test("FxTwitterFetcher.normalize identifies the retweeter and original author from reposted_by", async () => {
    const { FxTwitterFetcher } = await import("../integrations/twitter/eyestalk/index.js");
    const fetcher = new FxTwitterFetcher();
    const tweet = fetcher.normalize({
        id: "456",
        url: "https://x.com/PM_FOUR4/status/456",
        text: "Original text",
        author: { screen_name: "PM_FOUR4", id: "111" },
        reposted_by: { screen_name: "DoorsWiki", id: "222" }
    });
    assert.equal(tweet.is_retweet, true);
    assert.equal(tweet.author_handle, "DoorsWiki");
    assert.equal(tweet.retweeted_author_handle, "PM_FOUR4");

    const normal = fetcher.normalize({
        id: "457",
        text: "Normal post",
        author: { screen_name: "DoorsWiki", id: "222" },
        reposted_by: null
    });
    assert.equal(normal.is_retweet, false);
    assert.equal(normal.author_handle, "DoorsWiki");
    assert.equal(normal.retweeted_author_handle, "");
});

test("NitterFetcher.itemToTweet attributes RT by @retweeter to the right handles", async () => {
    const { itemToTweet } = await import("../integrations/twitter/eyestalk/index.js");
    const tweet = itemToTweet({
        title: "RT by @DoorsWiki: Pizza party",
        creator: "@PM_FOUR4",
        description: "<p>Pizza party</p>",
        pubDate: "Sun, 20 Dec 2026 00:59:36 GMT",
        guid: "2134453629549691186",
        link: "https://nitter.example/PM_FOUR4/status/2134453629549691186#m"
    });
    assert.equal(tweet.is_retweet, true);
    assert.equal(tweet.author_handle, "DoorsWiki");
    assert.equal(tweet.retweeted_author_handle, "PM_FOUR4");
    assert.equal(tweet.url, "https://x.com/PM_FOUR4/status/2134453629549691186");
});

test("XSsrFetcher.extractTweetsFromHtml reads the original author of a retweet", async () => {
    const { extractTweetsFromHtml } = await import("../integrations/twitter/eyestalk/index.js");
    const marker = Buffer.from("TweetResults:888").toString("base64");
    const html = `id:"${marker}",rest_id:"888",core:{user_results:{result:{legacy:{screen_name:"DoorsWiki"}}}},legacy:{full_text:"RT @PM_FOUR4: Pizza party",retweeted_status_result:{result:{core:{user_results:{result:{legacy:{screen_name:"PM_FOUR4"}}}}}}},created_at_ms:1797723600000`;
    const tweets = extractTweetsFromHtml(html);
    assert.equal(tweets.length, 1);
    assert.equal(tweets[0].is_retweet, true);
    assert.equal(tweets[0].author_handle, "DoorsWiki");
    assert.equal(tweets[0].retweeted_author_handle, "PM_FOUR4");
});

test("runTwitterWatchRound relays retweets with clear attribution", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-tw-rt-"));
    try {
        const sent = [];
        const channel = { async send(payload) { sent.push(payload); } };
        const retweet = {
            tweet_id: "900",
            author_handle: "DoorsWiki",
            retweeted_author_handle: "PM_FOUR4",
            text: "Original pizza party",
            url: "https://x.com/PM_FOUR4/status/900",
            created_at: new Date(),
            is_retweet: true,
            is_reply: false,
            is_quote: false,
            media: []
        };
        const mockChain = {
            async start() {},
            async close() {},
            async fetchTweet() { return null; },
            async fetchUserTimeline() { return [retweet]; }
        };
        await runTwitterWatchRound(null, {
            watchConfig: {
                enabled: true,
                channelId: "123456789",
                handles: ["DoorsWiki"],
                publishGapSeconds: 0
            },
            channel,
            chain: mockChain,
            dbPath: path.join(tmpDir, "state.db"),
            skipPublishDelay: true
        });
        assert.equal(sent.length, 1);
        assert.match(sent[0].content, /New \*\*\[retweet\]/);
        assert.match(sent[0].content, /from \[@DoorsWiki\].*of \[@PM_FOUR4\]\(<https:\/\/x\.com\/PM_FOUR4>\)'s tweet/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("buildMessageContent differentiates quote tweets from retweets", () => {
    const base = {
        author_handle: "DoorsWiki",
        url: "https://x.com/DoorsWiki/status/123",
        text: "Thoughts on this"
    };
    const retweet = {
        ...base,
        is_retweet: true,
        retweeted_author_handle: "PM_FOUR4"
    };
    const quote = {
        ...base,
        is_quote: true,
        quoted_author_handle: "bleebtown"
    };

    assert.match(buildMessageContent(base), /New \*\*\[tweet\].*\*\* from \[@DoorsWiki\]/);
    assert.match(buildMessageContent(retweet), /New \*\*\[retweet\].*\*\* from \[@DoorsWiki\].*of \[@PM_FOUR4\]\(<https:\/\/x\.com\/PM_FOUR4>\)'s tweet/);
    assert.match(buildMessageContent(quote), /New \*\*\[quote tweet\].*\*\* from \[@DoorsWiki\].*on \[@bleebtown\]\(<https:\/\/x\.com\/bleebtown>\)'s tweet/);
    assert.doesNotMatch(buildMessageContent(quote), /retweet/);
});

test("article labels preserve retweet and quote attribution", () => {
    const base = {
        author_handle: "DoorsWiki",
        url: "https://x.com/DoorsWiki/status/123",
        article: { title: "An article" }
    };
    const retweetArticle = {
        ...base,
        is_retweet: true,
        retweeted_author_handle: "PM_FOUR4"
    };
    const quoteArticle = {
        ...base,
        is_quote: true,
        quoted_author_handle: "bleebtown"
    };

    assert.match(buildMessageContent(retweetArticle), /New \*\*\[article\].*\*\* from \[@DoorsWiki\].*of \[@PM_FOUR4\].*tweet/);
    assert.match(buildMessageContent(quoteArticle), /New \*\*\[article\].*\*\* from \[@DoorsWiki\].*on \[@bleebtown\].*tweet/);
    assert.doesNotMatch(buildMessageContent(quoteArticle), /quote tweet/);
});

test("FxTwitterFetcher.normalize reads the quoted author", async () => {
    const { FxTwitterFetcher } = await import("../integrations/twitter/eyestalk/index.js");
    const fetcher = new FxTwitterFetcher();
    const tweet = fetcher.normalize({
        id: "460",
        text: "Look at this",
        author: { screen_name: "DoorsWiki" },
        quote: { id: "459", author: { screen_name: "bleebtown" } }
    });
    assert.equal(tweet.is_retweet, false);
    assert.equal(tweet.is_quote, true);
    assert.equal(tweet.author_handle, "DoorsWiki");
    assert.equal(tweet.quoted_author_handle, "bleebtown");
});

test("NitterFetcher.itemToTweet reads the quoted author from the blockquote", async () => {
    const { itemToTweet } = await import("../integrations/twitter/eyestalk/index.js");
    const tweet = itemToTweet({
        title: "Look at this",
        creator: "@DoorsWiki",
        description: '<p>Look at this</p><hr/><blockquote><b>Bleeb (@bleebtown)</b><p>Quoted text</p><footer>— <cite><a href="https://nitter.example/bleebtown/status/999">link</a></cite></footer></blockquote>',
        pubDate: "Sun, 20 Dec 2026 00:59:36 GMT",
        guid: "2134453629549691186",
        link: "https://nitter.example/DoorsWiki/status/2134453629549691186#m"
    });
    assert.equal(tweet.is_retweet, false);
    assert.equal(tweet.is_quote, true);
    assert.equal(tweet.author_handle, "DoorsWiki");
    assert.equal(tweet.quoted_author_handle, "bleebtown");
});

test("NitterFetcher.itemToTweet extracts article data and builds a Components V2 message", async () => {
    const { itemToTweet, buildTweetMessage } = await import("../integrations/twitter/eyestalk/index.js");
    const { ComponentType, MessageFlags } = require("discord.js");
    const tweet = itemToTweet({
        title: "tagmas: part 1 - update log",
        creator: "@utgwiki",
        description: `<p>see what's new this update for tagmas: part 1 ↓</p>
            <hr/>
            <b>Article</b><br>
            <a href="https://nitter.netbub.com/i/article/2136015775894765629">
                <img src="https://pbs.twimg.com/media/HaSj2C2akAAvHXF.jpg" />
                <br><b>tagmas: part 1 - update log</b>
            </a>
            <p>The following is copied from @untitledtaggame&apos;s Discord #announcements channel, with formatting and capitalisation modifications.
Additions
Advent calendar
Login for the next 8 days to claim free</p>`,
        pubDate: "Sun, 20 Dec 2026 00:59:36 GMT",
        guid: "2134453629549691186",
        link: "https://nitter.netbub.com/utgwiki/status/2134453629549691186#m"
    });

    assert.deepEqual(tweet.article, {
        title: "tagmas: part 1 - update log",
        url: "https://nitter.netbub.com/i/article/2136015775894765629",
        image_url: "https://pbs.twimg.com/media/HaSj2C2akAAvHXF.jpg",
        caption: "see what's new this update for tagmas: part 1 ↓",
        published_at: Math.floor(Date.parse("Sun, 20 Dec 2026 00:59:36 GMT") / 1000),
        text: "The following is copied from @untitledtaggame's Discord #announcements channel, with formatting and capitalisation modifications.\nAdditions\nAdvent calendar\nLogin for the next 8 days to claim free"
    });
    const payload = buildTweetMessage(tweet);
    assert.equal(payload.flags, MessageFlags.IsComponentsV2);
    assert.equal(payload.content, undefined);
    assert.equal(payload.components.length, 2);

    const [intro, container] = payload.components.map((component) => component.toJSON());
    assert.equal(intro.type, ComponentType.TextDisplay);
    assert.match(intro.content, /^New \*\*\[article\]/);
    assert.match(intro.content, /\n> see what's new this update for tagmas: part 1 ↓$/);
    assert.equal(container.type, ComponentType.Container);
    assert.equal(container.components[0].type, ComponentType.MediaGallery);
    assert.equal(
        container.components[0].items[0].media.url,
        "https://pbs.twimg.com/media/HaSj2C2akAAvHXF.jpg"
    );
    assert.equal(container.components[0].items[0].description, "Article image");
    assert.equal(container.components[1].type, ComponentType.TextDisplay);
    assert.equal(
        container.components[1].content,
        `## [tagmas: part 1 - update log](<https://nitter.netbub.com/i/article/2136015775894765629>)\n-# **Published** <t:${Math.floor(Date.parse("Sun, 20 Dec 2026 00:59:36 GMT") / 1000)}:R>\n> The following is copied from @untitledtaggame's Discord #announcements channel, with formatting and capitalisation modifications.\n> Additions\n> Advent calendar\n> Login for the next 8 days to claim free...`
    );

    const longPayload = buildTweetMessage({
        ...tweet,
        article: {
            title: "A",
            url: "https://nitter.example/article",
            published_at: null,
            text: "x".repeat(5000),
            caption: "y".repeat(5000),
            image_url: ""
        }
    });
    const introContent = longPayload.components[0].toJSON().content;
    const longArticle = longPayload.components[1].toJSON().components[0].content;
    assert.ok(introContent.length + longArticle.length <= 4000);
    assert.ok(longArticle.endsWith("..."));
    assert.deepEqual(longPayload.allowedMentions, { parse: [] });

    const blankQuoteLine = buildTweetMessage({
        ...tweet,
        article: { title: "A", url: "https://nitter.example/article", published_at: null, text: "First paragraph\n\nSecond paragraph", image_url: "" }
    }).components[1].toJSON().components[0].content;
    assert.equal(
        blankQuoteLine,
        "## [A](<https://nitter.example/article>)\n> First paragraph\n> \n> Second paragraph..."
    );

    const bracketTitle = buildTweetMessage({
        ...tweet,
        article: { ...tweet.article, title: "[Update] part 1", text: "Body" }
    }).components[1].toJSON().components[1].content;
    assert.match(bracketTitle, /^## \[Update\] part 1\n-# \*\*Published\*\*/);
    assert.doesNotMatch(bracketTitle, /\[Update\] part 1\]\(<https:/);
});

test("Nitter articles with no rendered content are ignored", async () => {
    const { itemToTweet } = await import("../integrations/twitter/eyestalk/index.js");
    const tweet = itemToTweet({
        title: "A tweet",
        creator: "@user",
        description: '<a href="https://nitter.example/i/article/123">Article</a>',
        pubDate: "Sun, 20 Dec 2026 00:59:36 GMT",
        guid: "123",
        link: "https://nitter.example/user/status/123"
    });
    assert.equal(tweet.article, undefined);
});

test("Nitter article without an image quotes its tweet caption after the New article line", async () => {
    const { itemToTweet, buildTweetMessage } = await import("../integrations/twitter/eyestalk/index.js");
    const { ComponentType } = require("discord.js");
    const tweet = itemToTweet({
        title: "wow wow wow",
        creator: "@twostacking",
        description: `<p>omg!<br>
second caption line

fourth caption line</p>
<hr/>
<b>Article</b><br>
<a href="https://nitter.netbub.com/i/article/2136108640977482233">
<b>wow wow wow</b>
</a>
<p>Hello everybody im markiplier</p>`,
        pubDate: "Thu, 24 Dec 2026 14:36:01 GMT",
        guid: "2136108640977482233",
        link: "https://nitter.netbub.com/twostacking/status/2136108640977482233#m"
    });

    assert.deepEqual(tweet.article, {
        title: "wow wow wow",
        url: "https://nitter.netbub.com/i/article/2136108640977482233",
        image_url: "",
        caption: "omg!\nsecond caption line\n\nfourth caption line",
        published_at: Math.floor(Date.parse("Thu, 24 Dec 2026 14:36:01 GMT") / 1000),
        text: "Hello everybody im markiplier"
    });
    const [intro, container] = buildTweetMessage(tweet).components.map((component) => component.toJSON());
    assert.equal(intro.type, ComponentType.TextDisplay);
    assert.match(intro.content, /^New \*\*\[article\]/);
    assert.match(
        intro.content,
        /\n> omg!\n> second caption line\n> \n> fourth caption line$/
    );
    assert.equal(container.type, ComponentType.Container);
    assert.equal(container.components[0].type, ComponentType.TextDisplay);
});

test("custom regex filters run with a hard execution deadline", async () => {
    const { KeywordFilter, VerdictKind } = require("../integrations/twitter/eyestalk/filters.js");
    const filter = new KeywordFilter({ keyword_blacklist: ["re:^(a+)+$"] });
    try {
        const start = Date.now();
        const verdict = await filter.check({ tweet: { text: `${"a".repeat(32)}!` } });
        assert.equal(verdict.kind, VerdictKind.DROP);
        assert.ok(Date.now() - start < 1000);
        assert.match(verdict.reason, /execution limit/);
    } finally {
        await filter.close();
    }
});

test("a regex timeout drops one tweet without disabling the pattern for later tweets", async () => {
    const { BoundedRegexMatcher } = require("../integrations/twitter/eyestalk/boundedRegex.js");
    const matcher = new BoundedRegexMatcher(["^(a+)+$"], 20);
    try {
        const timedOut = await matcher.test(`${"a".repeat(36)}!`);
        assert.equal(timedOut.timedOut, true);
        assert.equal(timedOut.matched, true);

        const later = await matcher.test("aaa");
        assert.equal(later.timedOut, undefined);
        assert.equal(later.matched, true);
        assert.equal(later.index, 0);
    } finally {
        await matcher.close();
    }
});

test("a regex worker startup fault keeps the blacklist fail-closed on later posts", async () => {
    const { BoundedRegexMatcher } = require("../integrations/twitter/eyestalk/boundedRegex.js");
    const matcher = new BoundedRegexMatcher(["["], 20);
    try {
        const first = await matcher.test("first");
        const second = await matcher.test("second");
        assert.equal(first.matched, true);
        assert.equal(first.timedOut, true);
        assert.equal(second.matched, true);
        assert.equal(second.timedOut, true);
    } finally {
        await matcher.close();
    }
});

test("XSsrFetcher.extractTweetsFromHtml reads the quoted author from quoted_status_result", async () => {
    const { extractTweetsFromHtml } = await import("../integrations/twitter/eyestalk/index.js");
    const marker = Buffer.from("TweetResults:889").toString("base64");
    const html = `id:"${marker}",rest_id:"889",core:{user_results:{result:{legacy:{screen_name:"DoorsWiki"}}}},legacy:{full_text:"Look at this",quoted_status_result:{result:{core:{user_results:{result:{legacy:{screen_name:"bleebtown"}}}}}}},created_at_ms:1797723600000`;
    const tweets = extractTweetsFromHtml(html);
    assert.equal(tweets.length, 1);
    assert.equal(tweets[0].is_retweet, false);
    assert.equal(tweets[0].is_quote, true);
    assert.equal(tweets[0].author_handle, "DoorsWiki");
    assert.equal(tweets[0].quoted_author_handle, "bleebtown");
});

test("twitterwatcher modal stays within Discord's 5-component limit", () => {
    const components = buildModal("twitterwatcher", { id: "000000000000000000" }).toJSON().components;
    assert.ok(components.length <= 5, `expected at most 5 modal components, got ${components.length}`);
    assert.equal(components.find(label => label.label === "Post terminology"), undefined);
});
