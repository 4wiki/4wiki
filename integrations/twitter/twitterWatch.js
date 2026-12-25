// Periodically polls configured Twitter/X accounts using Eyestalk's shared
// fetching, filtering, media, and state primitives, and posts new tweets
// through Wikiguy's own discord.js client.

const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { StateStore, TweetStatus } = require("./eyestalk/store.js");
const config = require("../../config.js");
const { sleep } = require("../../functions/utils/index.js");
const { MONITOR_DIR } = require("../../functions/utils/state.js");
const { getTwitterWatchGuildConfigs, getTwitterWatchConfig, resolveTwitterChannelIds } = require("../../functions/serverConfig.js");
const { ChannelSelectMenuBuilder, ChannelType, LabelBuilder } = require("discord.js");
const { registerPanelModal } = require("../../bot/panel/registry.js");
const { textInput, checkboxGroup, MAX_CHANNEL_SELECT_VALUES } = require("../../bot/panel/fields.js");

const DEFAULT_DB_PATH = path.join(MONITOR_DIR, "eyestalk", "state.db");
const DEFAULT_TMP_DIR = path.join(MONITOR_DIR, "eyestalk", "tmp");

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
const LEGACY_ACK_META_PREFIX = "twitter-watch:legacy-ack:";

function tweetDate(tweet) {
    const value = tweet?.created_at;
    const date = value instanceof Date ? value : new Date(value ?? NaN);
    return Number.isNaN(date.getTime()) ? null : date;
}

function tweetDateFromId(tweetId) {
    const id = String(tweetId ?? "");
    if (!/^\d{16,}$/.test(id)) return null;
    const timestamp = Number((BigInt(id) >> 22n) + 1288834974657n);
    const date = new Date(timestamp);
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

function normalizeHandle(handle) {
    return String(handle || "").trim().replace(/^@+/, "").toLowerCase();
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

function readDeliveredChannels(row) {
    if (!row?.result_json) return [];
    try {
        const parsed = JSON.parse(row.result_json);
        return Array.isArray(parsed?.deliveredChannels)
            ? parsed.deliveredChannels.map(String)
            : [];
    } catch {
        return [];
    }
}

const CATCH_UP_PENDING_PREFIX = "catch-up pending for destination(s):";

function legacyAcknowledgementKey(tweetId) {
    return `${LEGACY_ACK_META_PREFIX}${tweetId}`;
}

function readLegacyAcknowledgements(store, tweetId) {
    const value = store.getMeta(legacyAcknowledgementKey(tweetId));
    if (!value) return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? [...new Set(parsed.map(String))] : [];
    } catch (err) {
        console.warn(`twitterWatch: could not read legacy acknowledgments for ${tweetId}:`, err.message);
        return [];
    }
}

function clearLegacyAcknowledgements(store, tweetId) {
    store.db.prepare("DELETE FROM meta WHERE key = ?").run(legacyAcknowledgementKey(tweetId));
}

function failureErrorForRow(row, channels, deliveryFailures, deliveredChannels, fallbackError) {
    if (!String(row?.last_error || "").startsWith(CATCH_UP_PENDING_PREFIX)) return fallbackError;
    const delivered = new Set(deliveredChannels.map(String));
    const destinations = new Set([
        ...channels.map(channel => channel.id),
        ...deliveryFailures.map(failure => failure.channelId)
    ].filter(Boolean).map(String));
    const missing = [...destinations].filter(channelId => !delivered.has(channelId));
    return missing.length
        ? `${CATCH_UP_PENDING_PREFIX} ${missing.join(", ")}`
        : fallbackError;
}

async function publishTweetToChannels(channels, tweet, buildTweetMessage, alreadyDelivered = [], unresolvedFailures = []) {
    const deliveredSet = new Set(alreadyDelivered.map(String));
    const payload = buildTweetMessage(tweet);
    const failures = unresolvedFailures
        .filter(({ channelId }) => !deliveredSet.has(String(channelId)))
        .map(({ channelId, message }) => `${channelId}: ${message}`);
    let newlyDelivered = 0;
    for (const channel of channels) {
        const id = String(channel.id || "");
        if (id && deliveredSet.has(id)) continue;
        try {
            await channel.send(payload);
            newlyDelivered += 1;
            if (id) deliveredSet.add(id);
        } catch (err) {
            // one bad channel must not stop the others from receiving the post.
            failures.push(`${channel.id || "channel"}: ${err.message}`);
        }
    }
    return {
        deliveredChannels: [...deliveredSet],
        failures,
        newlyDelivered
    };
}

async function processTweet({
    tweet,
    store,
    filters,
    channels,
    deliveryFailures = [],
    eyestalk,
    watchedHandle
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
    store.setWatchedHandle(tid, watchedHandle);

    const previousDelivered = [...new Set([
        ...readDeliveredChannels(row),
        ...readLegacyAcknowledgements(store, tid)
    ])];
    try {
        const ctx = { tweet, extras: {} };
        const verdict = await filters.run(ctx);
        if (verdict.kind === VerdictKind.DEFER) {
            return { status: TweetStatus.PENDING, skipped: false, newlyDelivered: 0 };
        }
        if (verdict.kind === VerdictKind.DROP) {
            store.mark(tid, TweetStatus.FILTERED, {
                reason: `${verdict.rule}: ${verdict.reason}`,
                mediaKind: mediaKind(tweet)
            });
            clearLegacyAcknowledgements(store, tid);
            return { status: TweetStatus.FILTERED, skipped: false, newlyDelivered: 0 };
        }

        const { deliveredChannels, failures, newlyDelivered } = await publishTweetToChannels(
            channels,
            tweet,
            buildTweetMessage,
            previousDelivered,
            deliveryFailures
        );
        const resultJson = JSON.stringify({ deliveredChannels });
        if (failures.length) {
            store.mark(tid, TweetStatus.FAILED, {
                error: failureErrorForRow(
                    row,
                    channels,
                    deliveryFailures,
                    deliveredChannels,
                    `could not relay to ${failures.join("; ")}`
                ),
                mediaKind: mediaKind(tweet),
                resultJson,
                incAttempt: true
            });
            clearLegacyAcknowledgements(store, tid);
            return { status: TweetStatus.FAILED, skipped: false, newlyDelivered };
        }
        store.mark(tid, TweetStatus.PUBLISHED, {
            reason: "discord.js",
            mediaKind: mediaKind(tweet),
            resultJson
        });
        clearLegacyAcknowledgements(store, tid);
        return { status: TweetStatus.PUBLISHED, skipped: false, newlyDelivered };
    } catch (err) {
        store.mark(tid, TweetStatus.FAILED, {
            error: failureErrorForRow(row, channels, deliveryFailures, previousDelivered, err.message),
            mediaKind: mediaKind(tweet),
            ...(previousDelivered.length ? { resultJson: JSON.stringify({ deliveredChannels: previousDelivered }) } : {}),
            incAttempt: true
        });
        clearLegacyAcknowledgements(store, tid);
        return { status: TweetStatus.FAILED, skipped: false, newlyDelivered: 0 };
    }
}

const handleRotationOffsets = new Map();
const recoveryRotationOffsets = new Map();

async function runTwitterWatchRound(client, options = {}) {
    const watchConfig = options.watchConfig || resolveWatchConfig(config.TWITTER_WATCH, options.env);
    const channelIds = resolveTwitterChannelIds(watchConfig);
    if (!watchConfig.enabled || !channelIds.length) {
        return { skipped: true, reason: "disabled or missing channelId" };
    }

    const eyestalk = options.eyestalk || await import("./eyestalk/index.js");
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
    const deliveryFailures = [];
    if (!channels.length) {
        // a saved/imported channel list may name a channel of another server:
        // only the guild that owns the watch configuration may receive posts.
        const ownerGuildId = options.guildId ? String(options.guildId) : null;
        for (const channelId of channelIds) {
            try {
                const channel = await client.channels.fetch(channelId);
                if (!channel || typeof channel.send !== "function") {
                    const message = "unavailable or cannot send messages";
                    const failure = `${channelId}: ${message}`;
                    console.warn(`twitterWatch: channel ${failure}`);
                    deliveryFailures.push({ channelId, message });
                    continue;
                }
                if (ownerGuildId && String(channel.guildId || "") !== ownerGuildId) {
                    const message = "belongs to another server";
                    const failure = `${channelId}: ${message}`;
                    console.warn(`twitterWatch: channel ${failure}, skipping`);
                    deliveryFailures.push({ channelId, message });
                    continue;
                }
                channels.push(channel);
            } catch (err) {
                const message = err.message;
                const failure = `${channelId}: ${message}`;
                console.warn(`twitterWatch: could not fetch channel ${failure}`);
                deliveryFailures.push({ channelId, message });
            }
        }
        if (!channels.length) {
            throw new Error(`twitterWatch: none of the configured channels (${channelIds.join(", ")}) can receive messages`);
        }
    }

    const dbPath = options.dbPath || watchConfig.dbPath || DEFAULT_DB_PATH;
    const store = new StateStore(dbPath);
    const ownsChain = !options.chain && !options.retainChain;
    const fetchChain = options.chain || buildFetcherChain(cfg);
    const filters = buildFilterChain(cfg);
    const maxAgeDays = watchConfig.maxTweetAgeDays ?? DEFAULT_MAX_TWEET_AGE_DAYS;
    const catchUpHours = watchConfig.catchUpMaxAgeHours ?? DEFAULT_CATCH_UP_MAX_AGE_HOURS;

    const stats = { fetched: 0, published: 0, filtered: 0, failed: 0, deferred: 0 };
    let publicationCount = 0;
    const accountDelivery = async outcome => {
        if (!(outcome.newlyDelivered > 0)) return;
        publicationCount += 1;
        if (cfg.discord.publish_gap_seconds > 0 && !options.skipPublishDelay) {
            await sleep(cfg.discord.publish_gap_seconds * 1000);
        }
    };

    try {
        if (!options.chainStarted) {
            await fetchChain.start();
        }

        const maxPerRound = cfg.discord.max_publish_per_round;
        const resumeRows = [
            ...store.pendingRows(),
            ...store.retryableFailed(cfg.poll.max_attempts)
        ];
        const recoveryKey = String(options.targetId || options.dbPath || watchConfig.dbPath || "global");
        const recoveryOffset = resumeRows.length
            ? (recoveryRotationOffsets.get(recoveryKey) || 0) % resumeRows.length
            : 0;
        const maxRecoveryFetchesPerRound = Math.max(0, Math.floor(maxPerRound));
        let recoveryRowsVisited = 0;
        const configuredHandles = new Set(handles.map(normalizeHandle));
        for (let index = 0; index < Math.min(resumeRows.length, maxRecoveryFetchesPerRound); index += 1) {
            if (publicationCount >= maxPerRound) break;
            const row = resumeRows[(recoveryOffset + index) % resumeRows.length];
            recoveryRowsVisited = index + 1;
            if (row.watched_handle && !configuredHandles.has(normalizeHandle(row.watched_handle))) continue;
            let tweet;
            try {
                tweet = await fetchChain.fetchTweet(row.tweet_id);
            } catch (err) {
                console.warn(`twitterWatch: failed to re-fetch ${row.tweet_id}:`, err.message);
                continue;
            }
            if (!tweet) continue;
            const watchedHandle = row.watched_handle || tweet.author_handle;
            if (!configuredHandles.has(normalizeHandle(watchedHandle))) continue;
            if (isStaleTweet(tweet, maxAgeDays)) {
                store.mark(row.tweet_id, TweetStatus.FILTERED, { reason: "older than maxTweetAgeDays" });
                continue;
            }
            if (String(row.last_error || "").startsWith("catch-up pending for destination(s):")) {
                const catchUpCutoff = catchUpHours > 0
                    ? Date.now() - catchUpHours * HOUR_MS
                    : Date.now();
                if (!isWithinCatchUp(tweet, catchUpCutoff)) {
                    store.mark(row.tweet_id, TweetStatus.FILTERED, { reason: "outside catch-up window" });
                    continue;
                }
            }
            const outcome = await processTweet({
                tweet,
                store,
                filters,
                channels,
                deliveryFailures,
                eyestalk,
                watchedHandle
            });
            if (outcome.skipped) continue;
            if (outcome.status === TweetStatus.PUBLISHED) {
                stats.published += 1;
            }
            await accountDelivery(outcome);
        }
        if (resumeRows.length) {
            recoveryRotationOffsets.set(recoveryKey, (recoveryOffset + recoveryRowsVisited) % resumeRows.length);
        }

        let stopRound = false;
        const rotationKey = String(options.targetId || options.dbPath || watchConfig.dbPath || options.guildId || "global");
        const startOffset = handles.length > 0 ? (handleRotationOffsets.get(rotationKey) || 0) % handles.length : 0;
        const orderedHandles = handles.length > 1
            ? [...handles.slice(startOffset), ...handles.slice(0, startOffset)]
            : handles;
        if (handles.length > 1) {
            handleRotationOffsets.set(rotationKey, (startOffset + 1) % handles.length);
        }
        for (const account of orderedHandles) {
            if (stopRound || publicationCount >= maxPerRound) break;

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
                    deliveryFailures,
                    eyestalk,
                    watchedHandle: account
                });
                advanceWatermark(store, wmKey, tweet.tweet_id);
                if (outcome.skipped) continue;
                if (outcome.status === TweetStatus.PUBLISHED) {
                    stats.published += 1;
                } else if (outcome.status === TweetStatus.FILTERED) {
                    stats.filtered += 1;
                } else if (outcome.status === TweetStatus.PENDING) {
                    stats.deferred += 1;
                } else {
                    stats.failed += 1;
                }
                await accountDelivery(outcome);
                if (publicationCount >= maxPerRound) {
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
        await filters.close();
        if (ownsChain) {
            await fetchChain.close();
        }
        store.close();
    }
}

function reopenRecentPublishedForNewChannels(target) {
    const channelIds = resolveTwitterChannelIds(target.watchConfig).map(String);
    const catchUpHours = Number(target.watchConfig.catchUpMaxAgeHours ?? DEFAULT_CATCH_UP_MAX_AGE_HOURS);
    if (!channelIds.length || !(catchUpHours > 0) || !fs.existsSync(target.dbPath)) return;

    const sourceChannels = (target.globalChannelIds || []).map(String);
    const cutoff = Date.now() - catchUpHours * HOUR_MS;
    const database = new DatabaseSync(target.dbPath);
    try {
        database.exec("BEGIN IMMEDIATE");
        const rows = database.prepare("SELECT tweet_id, created_at, result_json FROM tweets WHERE status = ?")
            .all(TweetStatus.PUBLISHED);
        const update = database.prepare("UPDATE tweets SET status = ?, attempt_count = 0, last_error = ?, result_json = ?, updated_at = ? WHERE tweet_id = ?");
        for (const row of rows) {
            const createdAt = Date.parse(row.created_at);
            if (!Number.isFinite(createdAt) || createdAt < cutoff) continue;
            let delivered = readDeliveredChannels(row);
            if (delivered.length === 0) delivered = sourceChannels;
            const deliveredSet = new Set(delivered);
            const missing = channelIds.filter(id => !deliveredSet.has(id));
            if (missing.length === 0) continue;
            update.run(
                TweetStatus.FAILED,
                `catch-up pending for destination(s): ${missing.join(", ")}`,
                JSON.stringify({ deliveredChannels: [...deliveredSet] }),
                new Date().toISOString().slice(0, 19) + "Z",
                row.tweet_id
            );
        }
        database.exec("COMMIT");
    } catch (err) {
        try { database.exec("ROLLBACK"); } catch {}
        throw err;
    } finally {
        database.close();
    }
}

function migrateGlobalStateIfNeeded(target) {
    if (!target || target.id === "global" || !target.dbPath || !target.migrateFromGlobal) return;
    if (fs.existsSync(target.dbPath)) {
        // Also repairs an installed snapshot if a prior process stopped before
        // reopening its recent rows for the added destinations.
        reopenRecentPublishedForNewChannels(target);
        return;
    }
    if (!fs.existsSync(DEFAULT_DB_PATH)) return;
    const tmpPath = `${target.dbPath}.migrate.tmp`;
    let sourceDb = null;
    try {
        fs.mkdirSync(path.dirname(target.dbPath), { recursive: true });
        try { fs.rmSync(tmpPath, { force: true }); } catch {}
        // VACUUM INTO creates a consistent, WAL-safe snapshot without touching
        // or locking the source database for writes.
        sourceDb = new DatabaseSync(DEFAULT_DB_PATH, { readOnly: true });
        const escaped = tmpPath.replace(/'/g, "''");
        sourceDb.exec(`VACUUM INTO '${escaped}'`);
        sourceDb.close();
        sourceDb = null;
        if (!fs.existsSync(target.dbPath)) {
            reopenRecentPublishedForNewChannels({ ...target, dbPath: tmpPath });
            fs.renameSync(tmpPath, target.dbPath);
            console.log(`twitterWatch: migrated global state history into guild target ${target.id}.`);
        } else {
            fs.rmSync(tmpPath, { force: true });
        }
    } catch (err) {
        try { sourceDb?.close(); } catch {}
        try { fs.rmSync(tmpPath, { force: true }); } catch {}
        console.warn(`twitterWatch: could not migrate global state for guild ${target.id}:`, err.message);
        throw err;
    }
}

function reconcileAcknowledgedDeliveries(target, sourceTargets) {
    const channelIds = resolveTwitterChannelIds(target?.watchConfig).map(String);
    if (!target || !target.dbPath || !channelIds.length) return 0;

    const { resolveTargetHandles } = require("./eyestalk/index.js");
    const channelSet = new Set(channelIds);
    const globalHandles = new Set(resolveTargetHandles(target.watchConfig).map(normalizeHandle));
    const maxAgeDays = Number(target.watchConfig.maxTweetAgeDays ?? DEFAULT_MAX_TWEET_AGE_DAYS);
    const catchUpHours = Number(target.watchConfig.catchUpMaxAgeHours ?? DEFAULT_CATCH_UP_MAX_AGE_HOURS);
    const store = new StateStore(target.dbPath);
    let reconciled = 0;
    try {
        store.db.exec("BEGIN IMMEDIATE");
        try {
            for (const source of sourceTargets || []) {
                if (!source?.dbPath || path.resolve(source.dbPath) === path.resolve(target.dbPath) ||
                    !fs.existsSync(source.dbPath)) continue;
                const metaKey = `twitter-watch:handoff:${source.id}:${[...channelIds].sort().join(",")}`;
                const lastSync = store.getMeta(metaKey);
                let sourceDb = null;
                try {
                    sourceDb = new DatabaseSync(source.dbPath, { readOnly: true });
                    const hasWatchedHandle = sourceDb.prepare("PRAGMA table_info(tweets)")
                        .all()
                        .some(column => column.name === "watched_handle");
                    const watchedHandleColumn = hasWatchedHandle ? "watched_handle" : "NULL AS watched_handle";
                    const rows = lastSync
                        ? sourceDb.prepare(`SELECT tweet_id, result_json, ${watchedHandleColumn} FROM tweets WHERE result_json IS NOT NULL AND updated_at >= ?`).all(lastSync)
                        : sourceDb.prepare(`SELECT tweet_id, result_json, ${watchedHandleColumn} FROM tweets WHERE result_json IS NOT NULL`).all();
                    for (const row of rows) {
                        const acknowledgements = readDeliveredChannels(row)
                            .filter(channelId => channelSet.has(channelId));
                        if (!acknowledgements.length) continue;

                        const existing = store.get(row.tweet_id);
                        const sourceHandle = normalizeHandle(row.watched_handle);
                        const existingHandle = normalizeHandle(existing?.watched_handle);
                        if (sourceHandle && !globalHandles.has(sourceHandle)) continue;
                        if (existingHandle && !globalHandles.has(existingHandle)) continue;
                        const handleMatchesGlobal = sourceHandle
                            ? globalHandles.has(sourceHandle)
                            : Boolean(existing) && (!existingHandle || globalHandles.has(existingHandle));
                        if (!existing && !sourceHandle) {
                            const key = legacyAcknowledgementKey(row.tweet_id);
                            const previous = readLegacyAcknowledgements(store, row.tweet_id);
                            const imported = [...new Set([...previous, ...acknowledgements])];
                            if (JSON.stringify(previous) !== JSON.stringify(imported)) {
                                store.setMeta(key, JSON.stringify(imported));
                                reconciled += 1;
                            }
                            continue;
                        }
                        if (!handleMatchesGlobal) continue;
                        if (existing?.status === TweetStatus.FILTERED) continue;
                        const deliveredSet = new Set([
                            ...readDeliveredChannels(existing),
                            ...readLegacyAcknowledgements(store, row.tweet_id),
                            ...acknowledgements
                        ]);
                        const missing = channelIds.filter(channelId => !deliveredSet.has(channelId));
                        const createdAt = tweetDateFromId(row.tweet_id);
                        const expired = !createdAt || (
                            (maxAgeDays > 0 && Date.now() - createdAt.getTime() > maxAgeDays * DAY_MS) ||
                            !(catchUpHours > 0) ||
                            createdAt.getTime() < Date.now() - catchUpHours * HOUR_MS
                        );
                        const existingError = String(existing?.last_error || "");
                        const ordinaryRetry = existing &&
                            [TweetStatus.PENDING, TweetStatus.FAILED].includes(existing.status) &&
                            !existingError.startsWith(CATCH_UP_PENDING_PREFIX);
                        const shouldRetry = missing.length > 0 && (ordinaryRetry || !expired);
                        const status = shouldRetry
                            ? ordinaryRetry ? existing.status : TweetStatus.FAILED
                            : TweetStatus.PUBLISHED;
                        const lastError = shouldRetry
                            ? ordinaryRetry
                                ? existingError
                                : `${CATCH_UP_PENDING_PREFIX} ${missing.join(", ")}`
                            : "";
                        const resultJson = JSON.stringify({ deliveredChannels: [...deliveredSet] });
                        if (existing &&
                            existing.status === status &&
                            JSON.stringify(readDeliveredChannels(existing)) === JSON.stringify([...deliveredSet]) &&
                            (existing.last_error || "") === lastError) continue;

                        if (!existing) store.tryBegin(row.tweet_id);
                        store.mark(row.tweet_id, status, {
                            error: lastError,
                            resultJson,
                            ...(existing ? {} : { watchedHandle: row.watched_handle })
                        });
                        clearLegacyAcknowledgements(store, row.tweet_id);
                        reconciled += 1;
                    }
                } catch (err) {
                    console.warn(`twitterWatch: could not reconcile guild state for ${source.id}:`, err.message);
                    continue;
                } finally {
                    sourceDb?.close();
                }
                store.setMeta(metaKey, new Date().toISOString().slice(0, 19) + "Z");
            }
            store.db.exec("COMMIT");
        } catch (err) {
            try { store.db.exec("ROLLBACK"); } catch {}
            throw err;
        }
    } finally {
        store.close();
    }
    return reconciled;
}

function getGuildWatchStateTargets() {
    const root = path.join(MONITOR_DIR, "eyestalk");
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^\d{17,20}$/.test(entry.name))
        .map(entry => ({
            id: entry.name,
            dbPath: path.join(root, entry.name, "state.db")
        }));
}

function getActiveWatchTargets(env = process.env, client = null) {
    if (config.TWITTER_WATCH?.temporarilyDisabled === true) return [];

    const { resolveTargetHandles } = require("./eyestalk/index.js");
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
        const globalChannels = new Set(globalChannelIds);
        const globalHandles = new Set(resolveTargetHandles(globalConfig).map(normalizeHandle));
        const coveringTarget = targets.find((t) => {
            const tChannels = new Set(resolveTwitterChannelIds(t.watchConfig));
            const tHandles = new Set(resolveTargetHandles(t.watchConfig).map(normalizeHandle));
            const coversIds = [...globalChannels].every(id => tChannels.has(id)) &&
                [...globalHandles].every(h => tHandles.has(h));
            if (!coversIds) return false;
            // only suppress the global target when every destination is verified
            // to belong to the guild target when a client cache is available.
            if (client?.channels?.cache) {
                return [...globalChannels].every(id => {
                    const ch = client.channels.cache.get(id);
                    return ch && String(ch.guildId || "") === String(t.id);
                });
            }
            return true;
        });
        if (coveringTarget) {
            coveringTarget.migrateFromGlobal = true;
            coveringTarget.globalChannelIds = [...globalChannels];
        } else {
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

const retainedChains = new Map();
const targetNextPollAt = new Map();
let activeWatchTimer = null;
let activeWatchClient = null;

async function getRetainedChain(target) {
    const cfg = buildEyestalkConfig(target.watchConfig);
    const configKey = JSON.stringify(cfg);
    const existing = retainedChains.get(target.id);
    if (existing && existing.configKey === configKey) {
        return { chain: existing.chain, started: true };
    }
    if (existing) {
        await existing.chain.close().catch(() => {});
        retainedChains.delete(target.id);
    }
    const eyestalk = await import("./eyestalk/index.js");
    const chain = eyestalk.buildFetcherChain(cfg);
    await chain.start();
    retainedChains.set(target.id, { chain, configKey });
    return { chain, started: true };
}

async function reconcileRetainedChains(activeIds) {
    for (const [id, entry] of retainedChains.entries()) {
        if (activeIds.has(id)) continue;
        retainedChains.delete(id);
        await entry.chain.close().catch(() => {});
    }
    for (const id of targetNextPollAt.keys()) {
        if (!activeIds.has(id)) targetNextPollAt.delete(id);
    }
}

async function prefetchConfiguredChannels(client, env = process.env) {
    if (config.TWITTER_WATCH?.temporarilyDisabled === true) return;
    if (!client?.channels?.fetch) return;
    const envOverrides = resolveEnvOverrides(env);
    const watchConfigs = getTwitterWatchGuildConfigs().map(entry => ({
        ...entry.config,
        ...envOverrides
    }));
    watchConfigs.push(resolveWatchConfig(config.TWITTER_WATCH, env));
    const channelIds = new Set(watchConfigs
        .filter(watchConfig => watchConfig.enabled)
        .flatMap(resolveTwitterChannelIds));

    await Promise.all([...channelIds].map(async channelId => {
        if (client.channels.cache?.has?.(channelId)) return;
        try {
            await client.channels.fetch(channelId);
        } catch {
            // A later poll retries unresolved configured destinations.
        }
    }));
}

function hasConfiguredWatchTarget(env = process.env) {
    if (config.TWITTER_WATCH?.temporarilyDisabled === true) return false;

    const envOverrides = resolveEnvOverrides(env);
    const guildTargetExists = getTwitterWatchGuildConfigs().some(entry => {
        const watchConfig = { ...entry.config, ...envOverrides };
        return watchConfig.enabled && resolveTwitterChannelIds(watchConfig).length > 0;
    });
    const globalConfig = resolveWatchConfig(config.TWITTER_WATCH, env);
    return guildTargetExists || (globalConfig.enabled && resolveTwitterChannelIds(globalConfig).length > 0);
}

function startTwitterWatch(client) {
    if (!activeWatchTimer && !hasConfiguredWatchTarget()) return null;
    activeWatchClient = client;
    if (activeWatchTimer) return activeWatchTimer;

    const tick = async () => {
        if (pollInProgress) return;
        pollInProgress = true;
        try {
            await prefetchConfiguredChannels(activeWatchClient);
            const targets = getActiveWatchTargets(process.env, activeWatchClient);
            const activeIds = new Set(targets.map(t => t.id));
            await reconcileRetainedChains(activeIds);

            const now = Date.now();
            for (const target of targets) {
                const interval = Math.max(60 * 1000, Number(target.watchConfig.intervalMs) || 10 * 60 * 1000);
                const deadline = targetNextPollAt.get(target.id) ?? 0;
                if (now < deadline) continue;
                targetNextPollAt.set(target.id, now + interval);
                try {
                    migrateGlobalStateIfNeeded(target);
                    reconcileAcknowledgedDeliveries(target, [
                        { id: "global", dbPath: DEFAULT_DB_PATH },
                        ...getGuildWatchStateTargets()
                    ]);
                    const { chain, started } = await getRetainedChain(target);
                    await runTwitterWatchRound(activeWatchClient, {
                        watchConfig: target.watchConfig,
                        // the global deployment target isn't owned by one server.
                        guildId: target.id === "global" ? null : target.id,
                        dbPath: target.dbPath,
                        tmpDir: target.tmpDir,
                        chain,
                        chainStarted: started,
                        retainChain: true
                    });
                } catch (err) {
                    console.error(`twitterWatch: target ${target.id} round failed:`, err.message);
                }
            }
        } catch (err) {
            console.error("twitterWatch: round failed:", err.message);
        } finally {
            pollInProgress = false;
        }
    };

    tick();
    activeWatchTimer = setInterval(tick, 60 * 1000);
    activeWatchTimer.unref();
    return activeWatchTimer;
}

function ensureTwitterWatchStarted(client) {
    if (activeWatchTimer) {
        if (client) activeWatchClient = client;
        return activeWatchTimer;
    }
    return startTwitterWatch(client);
}

// the twitter relay settings editor belongs to the watcher.
registerPanelModal("twitterwatcher", (guild, { modal, minutesValue }) => {
    const tw = getTwitterWatchConfig(guild.id);
    const channelIds = Array.isArray(tw.channelIds) ? tw.channelIds : [];
    modal.setTitle("Twitter watcher").addLabelComponents(
        new LabelBuilder().setLabel("Target Discord channels").setDescription("Where posts are relayed (up to 25)").setChannelSelectMenuComponent(
            new ChannelSelectMenuBuilder()
                .setCustomId("twitterChannelIds")
                .setChannelTypes(
                    ChannelType.GuildText,
                    ChannelType.GuildAnnouncement,
                    ChannelType.AnnouncementThread,
                    ChannelType.PublicThread,
                    ChannelType.PrivateThread
                )
                .setMinValues(0)
                .setMaxValues(MAX_CHANNEL_SELECT_VALUES)
                .setRequired(false)
                .setDefaultChannels(...channelIds.slice(0, MAX_CHANNEL_SELECT_VALUES))
        ),
        new LabelBuilder().setLabel("Twitter/X handles").setDescription("Comma-separated handles without @ (e.g. doorswiki, lsplash)").setTextInputComponent(
            textInput({ id: "twitterHandles", value: Array.isArray(tw.handles) ? tw.handles.join(", ") : "" })
        ),
        new LabelBuilder().setLabel("Check interval (minutes)").setTextInputComponent(
            textInput({ id: "twitterIntervalMinutes", value: minutesValue(tw.intervalMs || 600000) })
        ),
        new LabelBuilder().setLabel("Keyword blacklist").setDescription("Comma-separated words or re:patterns to skip (optional)").setTextInputComponent(
            textInput({ id: "twitterKeywordBlacklist", value: Array.isArray(tw.keywordBlacklist) ? tw.keywordBlacklist.join(", ") : "" })
        ),
        new LabelBuilder().setLabel("Skip post types").setCheckboxGroupComponent(
            checkboxGroup({
                id: "twitterSkipFlags",
                options: [
                    { label: "Retweets", value: "retweets", description: "Posts that are retweets of another tweet", default: Boolean(tw.skipRetweets) },
                    { label: "Replies", value: "replies", description: "Posts that reply to another tweet", default: Boolean(tw.skipReplies) },
                    { label: "Quotes", value: "quotes", description: "Posts that quote another tweet", default: Boolean(tw.skipQuotes) }
                ]
            })
        )
    );
    return modal;
});

module.exports = {
    buildEyestalkConfig,
    resolveEnvOverrides,
    resolveWatchConfig,
    getActiveWatchTargets,
    reopenRecentPublishedForNewChannels,
    migrateGlobalStateIfNeeded,
    reconcileAcknowledgedDeliveries,
    runTwitterWatchRound,
    startTwitterWatch,
    ensureTwitterWatchStarted
};
