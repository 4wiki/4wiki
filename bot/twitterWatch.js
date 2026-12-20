// Periodically polls configured Twitter/X accounts using Eyestalk's shared
// fetching, filtering, media, and state primitives, and posts new tweets
// through Wikiguy's own discord.js client.

const path = require("path");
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
    const idA = BigInt(/^\d+$/.test(String(a ?? "")) ? String(a) : "0");
    const idB = BigInt(/^\d+$/.test(String(b ?? "")) ? String(b) : "0");
    return idA < idB ? -1 : idA > idB ? 1 : 0;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_MAX_TWEET_AGE_DAYS = 30;
const DEFAULT_CATCH_UP_MAX_AGE_HOURS = 24;

function tweetDate(tweet) {
    const value = tweet?.created_at;
    const date = value instanceof Date ? value : new Date(value ?? NaN);
    return Number.isNaN(date.getTime()) ? null : date;
}

// a tweet with no usable timestamp is treated as fresh rather than dropped.
function isStaleTweet(tweet, maxAgeDays, now = Date.now()) {
    if (!maxAgeDays || maxAgeDays <= 0) return false;
    const created = tweetDate(tweet);
    if (!created) return false;
    return now - created.getTime() > maxAgeDays * DAY_MS;
}

// On a watermark-less first round only the last few hours are relayed, so a
// tweet that landed while the bot was restarting is not swallowed, while the
// account's older timeline is left alone. No timestamp means no catch-up.
function isWithinCatchUp(tweet, cutoffMs) {
    if (cutoffMs === null) return true;
    const created = tweetDate(tweet);
    return created !== null && created.getTime() >= cutoffMs;
}

// the watermark only ever moves forward: a stale/rotated timeline page must
// not drag it back and make already-seen posts look fresh again.
function advanceWatermark(store, key, tweetId) {
    const current = store.getMeta(key);
    if (current && compareTweetIds(tweetId, current) <= 0) return;
    store.setMeta(key, tweetId);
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

async function publishTweetToChannels(channels, tweet, buildTweetMessage) {
    const payload = buildTweetMessage(tweet);
    const failures = [];
    for (const channel of channels) {
        try {
            await channel.send({
                content: payload.content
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
    channels,
    eyestalk
}) {
    const { VerdictKind, TweetStatus, mediaKind, buildTweetMessage } = eyestalk;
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

        await publishTweetToChannels(channels, tweet, buildTweetMessage);
        store.mark(tid, TweetStatus.PUBLISHED, {
            reason: "discord.js",
            mediaKind: mediaKind(tweet)
        });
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
    const store = new StateStore(dbPath);
    const fetchChain = options.chain || buildFetcherChain(cfg);
    const filters = buildFilterChain(cfg);
    const maxAgeDays = watchConfig.maxTweetAgeDays ?? DEFAULT_MAX_TWEET_AGE_DAYS;
    const catchUpHours = watchConfig.catchUpMaxAgeHours ?? DEFAULT_CATCH_UP_MAX_AGE_HOURS;

    const stats = { fetched: 0, published: 0, filtered: 0, failed: 0, deferred: 0 };

    try {
        await fetchChain.start();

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
            if (isStaleTweet(tweet, maxAgeDays)) {
                store.mark(row.tweet_id, TweetStatus.FILTERED, { reason: "older than maxTweetAgeDays" });
                continue;
            }
            const outcome = await processTweet({
                tweet,
                store,
                filters,
                channels,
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

            // no watermark yet (fresh state, new account or lost db): relay
            // only the recent window so a tweet posted during a restart is not
            // swallowed, then jump the watermark to the newest tweet so the
            // rest of the old timeline is never replayed.
            const baseline = sinceId === null;
            const newest = baseline
                ? tweets.reduce(
                    (max, t) => (compareTweetIds(t.tweet_id, max) > 0 ? t.tweet_id : max),
                    "0"
                )
                : null;
            const catchUpCutoff = baseline && catchUpHours > 0
                ? Date.now() - catchUpHours * HOUR_MS
                : null;

            for (const tweet of fresh) {
                if (baseline && !isWithinCatchUp(tweet, catchUpCutoff)) continue;
                if (isStaleTweet(tweet, maxAgeDays)) {
                    const row = store.get(tweet.tweet_id);
                    if (!row || (row.status !== TweetStatus.PUBLISHED && row.status !== TweetStatus.FILTERED)) {
                        store.mark(tweet.tweet_id, TweetStatus.FILTERED, { reason: "older than maxTweetAgeDays" });
                    }
                    advanceWatermark(store, wmKey, tweet.tweet_id);
                    stats.filtered += 1;
                    continue;
                }
                const outcome = await processTweet({
                    tweet,
                    store,
                    filters,
                    channels,
                    eyestalk
                });
                advanceWatermark(store, wmKey, tweet.tweet_id);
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

            // only skip ahead when the catch-up was not cut short by the
            // per-round publish limit; otherwise the next round continues.
            if (baseline && !stopRound) {
                advanceWatermark(store, wmKey, newest);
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
