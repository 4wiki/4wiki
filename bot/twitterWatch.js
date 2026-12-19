// Periodically polls configured Twitter/X accounts using Eyestalk's shared
// fetching, filtering, media, and state primitives, and posts new tweets
// through Wikiguy's own discord.js client.

const path = require("path");
const { AttachmentBuilder } = require("discord.js");
const config = require("../config.js");
const { MONITOR_DIR } = require("../functions/monitorState.js");
const { getTwitterWatchGuildConfigs, resolveTwitterChannelIds } = require("../functions/serverConfig.js");

const DEFAULT_DB_PATH = path.join(MONITOR_DIR, "eyestalk", "state.db");
const DEFAULT_TMP_DIR = path.join(MONITOR_DIR, "eyestalk", "tmp");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let pollInProgress = false;

function splitList(value) {
    return String(value ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
}

function resolveEnvOverrides(env = process.env) {
    const out = {};
    if (env.TWITTER_WATCH_HANDLES !== undefined && String(env.TWITTER_WATCH_HANDLES).trim() !== "") {
        out.handles = splitList(env.TWITTER_WATCH_HANDLES).map((h) => h.replace(/^@+/, ""));
    }
    if (env.TWITTER_WATCH_NITTER_BASE_URL !== undefined && String(env.TWITTER_WATCH_NITTER_BASE_URL).trim() !== "") {
        out.nitterBaseUrl = String(env.TWITTER_WATCH_NITTER_BASE_URL).trim();
    }
    if (env.TWITTER_WATCH_PROXY !== undefined && String(env.TWITTER_WATCH_PROXY).trim() !== "") {
        out.proxy = String(env.TWITTER_WATCH_PROXY).trim();
    }
    if (env.TWITTER_WATCH_KEYWORD_BLACKLIST !== undefined && String(env.TWITTER_WATCH_KEYWORD_BLACKLIST).trim() !== "") {
        out.keywordBlacklist = splitList(env.TWITTER_WATCH_KEYWORD_BLACKLIST);
    }
    return out;
}

function resolveWatchConfig(baseConfig = config.TWITTER_WATCH, env = process.env) {
    return {
        ...(baseConfig || {}),
        ...resolveEnvOverrides(env)
    };
}

function buildEyestalkConfig(watchConfig = config.TWITTER_WATCH || {}) {
    return {
        target: {
            handles: Array.isArray(watchConfig.handles) ? watchConfig.handles : [],
            handle: watchConfig.handle || ""
        },
        twitter: {
            backend_order: watchConfig.backendOrder || ["x_ssr", "fxtwitter"],
            proxy: watchConfig.proxy || "",
            page_size: watchConfig.pageSize || 20,
            nitter_base_url: watchConfig.nitterBaseUrl || ""
        },
        filter: {
            skip_retweets: Boolean(watchConfig.skipRetweets),
            skip_replies: Boolean(watchConfig.skipReplies),
            skip_quotes: Boolean(watchConfig.skipQuotes),
            keyword_blacklist: Array.isArray(watchConfig.keywordBlacklist)
                ? watchConfig.keywordBlacklist
                : [],
            max_images: watchConfig.maxImages ?? 9,
            max_video_mb: watchConfig.maxVideoMb ?? 25,
            max_video_s: watchConfig.maxVideoS ?? 1800
        },
        discord: {
            max_upload_mb: watchConfig.maxUploadMb ?? 25,
            max_publish_per_round: watchConfig.maxPublishPerRound ?? 5,
            publish_gap_seconds: watchConfig.publishGapSeconds ?? 2
        },
        poll: {
            max_attempts: watchConfig.maxAttempts ?? 3
        }
    };
}

function compareTweetIds(a, b) {
    const idA = BigInt(String(a || "0"));
    const idB = BigInt(String(b || "0"));
    return idA < idB ? -1 : idA > idB ? 1 : 0;
}

function readWatermark(store, handle, accountCount, watermarkKeyFor, watermarkKey) {
    const value = store.getMeta(watermarkKeyFor(handle));
    if (value !== null && value !== undefined && value !== "") return value;
    if (accountCount === 1) {
        const legacy = store.getMeta(watermarkKey);
        if (legacy !== null && legacy !== undefined && legacy !== "") return legacy;
    }
    return null;
}

async function publishTweetToChannels(channels, tweet, mediaFiles, buildTweetMessage) {
    const payload = buildTweetMessage(tweet);
    const failures = [];
    for (const channel of channels) {
        try {
            // fresh attachment builders per channel: each send consumes its own.
            const files = (mediaFiles || []).map((filePath) => new AttachmentBuilder(filePath));
            await channel.send({
                content: payload.content,
                files
            });
        } catch (err) {
            // one bad channel must not stop the others from receiving the post.
            failures.push(`${channel.id || "channel"}: ${err.message}`);
        }
    }
    if (failures.length) {
        throw new Error(`could not relay to ${failures.join("; ")}`);
    }
}

async function processTweet({
    tweet,
    store,
    filters,
    downloader,
    channels,
    tmpDir,
    eyestalk
}) {
    const { VerdictKind, TweetStatus, mediaKind, purgeTweetDir, buildTweetMessage } = eyestalk;
    const tid = tweet.tweet_id;
    const row = store.get(tid);
    if (row && (row.status === TweetStatus.PUBLISHED || row.status === TweetStatus.FILTERED)) {
        return { status: row.status, skipped: true };
    }
    if (!row && !store.tryBegin(tid)) {
        return { status: TweetStatus.PENDING, skipped: false };
    }

    try {
        const ctx = { tweet, extras: {} };
        const verdict = await filters.run(ctx);
        if (verdict.kind === VerdictKind.DEFER) {
            return { status: TweetStatus.PENDING, skipped: false };
        }
        if (verdict.kind === VerdictKind.DROP) {
            store.mark(tid, TweetStatus.FILTERED, {
                reason: `${verdict.rule}: ${verdict.reason}`,
                mediaKind: mediaKind(tweet)
            });
            return { status: TweetStatus.FILTERED, skipped: false };
        }

        let mediaFiles = [];
        if (mediaKind(tweet) !== "none") {
            mediaFiles = await downloader.downloadTweetMedia(tweet, {
                truncateImages: ctx.extras.truncateImages ?? null
            });
        }

        await publishTweetToChannels(channels, tweet, mediaFiles, buildTweetMessage);
        store.mark(tid, TweetStatus.PUBLISHED, {
            reason: "discord.js",
            mediaKind: mediaKind(tweet)
        });
        purgeTweetDir(tmpDir, tid);
        return { status: TweetStatus.PUBLISHED, skipped: false };
    } catch (err) {
        store.mark(tid, TweetStatus.FAILED, {
            error: err.message,
            mediaKind: mediaKind(tweet),
            incAttempt: true
        });
        return { status: TweetStatus.FAILED, skipped: false };
    }
}

async function runTwitterWatchRound(client, options = {}) {
    const watchConfig = options.watchConfig || resolveWatchConfig(config.TWITTER_WATCH, options.env);
    const channelIds = resolveTwitterChannelIds(watchConfig);
    if (!watchConfig?.enabled || !channelIds.length) {
        return { skipped: true, reason: "disabled or missing channelId" };
    }

    const eyestalk = options.eyestalk || await import("../functions/eyestalk/index.js");
    const {
        buildFetcherChain,
        buildFilterChain,
        MediaDownloader,
        purgeOrphans,
        StateStore,
        TweetStatus,
        resolveTargetHandles,
        watermarkKeyFor,
        WATERMARK_KEY
    } = eyestalk;

    const cfg = buildEyestalkConfig(watchConfig);
    const handles = resolveTargetHandles(cfg.target);
    if (!handles.length) {
        return { skipped: true, reason: "no target handles configured" };
    }

    const channels = options.channels
        ? [...options.channels]
        : options.channel
            ? [options.channel]
            : [];
    if (!channels.length) {
        for (const channelId of channelIds) {
            try {
                const channel = await client.channels.fetch(channelId);
                if (!channel || typeof channel.send !== "function") {
                    console.warn(`twitterWatch: channel ${channelId} is unavailable or cannot send messages`);
                    continue;
                }
                channels.push(channel);
            } catch (err) {
                console.warn(`twitterWatch: could not fetch channel ${channelId}:`, err.message);
            }
        }
        if (!channels.length) {
            throw new Error(`twitterWatch: none of the configured channels (${channelIds.join(", ")}) can receive messages`);
        }
    }

    const dbPath = options.dbPath || watchConfig.dbPath || DEFAULT_DB_PATH;
    const tmpDir = options.tmpDir || watchConfig.tmpDir || DEFAULT_TMP_DIR;
    const store = new StateStore(dbPath);
    const fetchChain = options.chain || buildFetcherChain(cfg);
    const filters = buildFilterChain(cfg);
    const downloader = options.downloader || new MediaDownloader(tmpDir, {
        maxVideoMb: Math.min(cfg.filter.max_video_mb, cfg.discord.max_upload_mb),
        maxImages: Math.min(cfg.filter.max_images, 10),
        proxy: cfg.twitter.proxy
    });

    const stats = { fetched: 0, published: 0, filtered: 0, failed: 0, deferred: 0 };

    try {
        await fetchChain.start();
        purgeOrphans(tmpDir, new Set(store.pendingRows().map((r) => r.tweet_id)));

        const resumeRows = [
            ...store.pendingRows(),
            ...store.retryableFailed(cfg.poll.max_attempts)
        ];
        for (const row of resumeRows) {
            let tweet;
            try {
                tweet = await fetchChain.fetchTweet(row.tweet_id);
            } catch (err) {
                console.warn(`twitterWatch: failed to re-fetch ${row.tweet_id}:`, err.message);
                continue;
            }
            if (!tweet) continue;
            const outcome = await processTweet({
                tweet,
                store,
                filters,
                downloader,
                channels,
                tmpDir,
                eyestalk
            });
            if (!outcome.skipped && outcome.status === TweetStatus.PUBLISHED) {
                stats.published += 1;
            }
        }

        const maxPerRound = cfg.discord.max_publish_per_round;
        let stopRound = false;
        for (const account of handles) {
            if (stopRound || stats.published >= maxPerRound) break;

            const wmKey = watermarkKeyFor(account);
            const sinceId = readWatermark(store, account, handles.length, watermarkKeyFor, WATERMARK_KEY);

            let tweets;
            try {
                tweets = await fetchChain.fetchUserTimeline({
                    targetHandle: account,
                    sinceId,
                    limit: cfg.twitter.page_size
                });
            } catch (err) {
                console.warn(`twitterWatch: timeline fetch failed for @${account}:`, err.message);
                continue;
            }

            let fresh = [...tweets];
            if (sinceId && sinceId !== "0") {
                fresh = fresh.filter((t) => compareTweetIds(t.tweet_id, sinceId) > 0);
            }
            fresh.sort((a, b) => compareTweetIds(a.tweet_id, b.tweet_id));
            stats.fetched += fresh.length;

            if (sinceId === null) {
                const newest = tweets.reduce(
                    (max, t) => (compareTweetIds(t.tweet_id, max) > 0 ? t.tweet_id : max),
                    "0"
                );
                store.setMeta(wmKey, newest);
                continue;
            }

            for (const tweet of fresh) {
                const outcome = await processTweet({
                    tweet,
                    store,
                    filters,
                    downloader,
                    channels,
                    tmpDir,
                    eyestalk
                });
                store.setMeta(wmKey, tweet.tweet_id);
                if (outcome.skipped) continue;
                if (outcome.status === TweetStatus.PUBLISHED) {
                    stats.published += 1;
                    if (cfg.discord.publish_gap_seconds > 0 && !options.skipPublishDelay) {
                        await sleep(cfg.discord.publish_gap_seconds * 1000);
                    }
                } else if (outcome.status === TweetStatus.FILTERED) {
                    stats.filtered += 1;
                } else if (outcome.status === TweetStatus.PENDING) {
                    stats.deferred += 1;
                } else {
                    stats.failed += 1;
                }
                if (stats.published >= maxPerRound) {
                    stopRound = true;
                    break;
                }
            }
        }

        return stats;
    } finally {
        await fetchChain.close();
        store.close();
    }
}

function getActiveWatchTargets(env = process.env) {
    const envOverrides = resolveEnvOverrides(env);
    const targets = [];

    for (const entry of getTwitterWatchGuildConfigs()) {
        const merged = { ...entry.config, ...envOverrides };
        if (merged.enabled && resolveTwitterChannelIds(merged).length) {
            targets.push({
                id: entry.guildId,
                watchConfig: merged,
                dbPath: path.join(MONITOR_DIR, "eyestalk", entry.guildId, "state.db"),
                tmpDir: path.join(MONITOR_DIR, "eyestalk", entry.guildId, "tmp")
            });
        }
    }

    const globalConfig = resolveWatchConfig(config.TWITTER_WATCH, env);
    const globalChannelIds = resolveTwitterChannelIds(globalConfig);
    if (globalConfig.enabled && globalChannelIds.length) {
        const alreadyCovered = targets.some(
            (t) => resolveTwitterChannelIds(t.watchConfig).some((id) => globalChannelIds.includes(id))
        );
        if (!alreadyCovered) {
            targets.push({
                id: "global",
                watchConfig: globalConfig,
                dbPath: DEFAULT_DB_PATH,
                tmpDir: DEFAULT_TMP_DIR
            });
        }
    }

    return targets;
}

function startTwitterWatch(client) {
    const initialTargets = getActiveWatchTargets();
    if (!initialTargets.length) {
        return null;
    }
    const intervalMs = Math.min(
        ...initialTargets.map((t) => t.watchConfig.intervalMs || 10 * 60 * 1000)
    );

    const tick = async () => {
        if (pollInProgress) return;
        pollInProgress = true;
        try {
            for (const target of getActiveWatchTargets()) {
                await runTwitterWatchRound(client, {
                    watchConfig: target.watchConfig,
                    dbPath: target.dbPath,
                    tmpDir: target.tmpDir
                });
            }
        } catch (err) {
            console.error("twitterWatch: round failed:", err.message);
        } finally {
            pollInProgress = false;
        }
    };

    tick();
    const timer = setInterval(tick, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
}

module.exports = {
    buildEyestalkConfig,
    resolveEnvOverrides,
    resolveWatchConfig,
    getActiveWatchTargets,
    runTwitterWatchRound,
    startTwitterWatch
};
