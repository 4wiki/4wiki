// FxTwitter public API backend: unauthenticated single-tweet lookup (no timeline).
const { createFetch, parseRetryAfter } = require("../http.js");
const { FetchError, RetryableError } = require("./base.js");

const API = "https://api.fxtwitter.com/2/status/{tweet_id}";

class FxTwitterFetcher {
    name = "fxtwitter";
    supportsTimeline = false; // the public API only supports single lookups

    constructor({ proxy = "", timeoutMs = 20000 } = {}) {
        this.fetch = createFetch(proxy);
        this.timeoutMs = timeoutMs;
    }

    async start() {}

    async close() {}

    async fetchUserTimeline() {
        throw new FetchError("fxtwitter does not support timelines (single lookup only)");
    }

    async fetchTweet(tweetId) {
        let data;
        try {
            const resp = await this.fetch(API.replace("{tweet_id}", tweetId), {
                headers: { "User-Agent": "Mandrake/0.4 (sync bot)" },
                signal: AbortSignal.timeout(this.timeoutMs),
                redirect: "follow",
            });
            if (!resp.ok) {
                if (resp.status === 429 || resp.status >= 500) {
                    throw new RetryableError(
                        `fxtwitter HTTP ${resp.status} for ${tweetId}`,
                        {
                            retryAfterMs: parseRetryAfter(resp.headers?.get?.("retry-after")),
                            status: resp.status,
                        },
                    );
                }
                throw new Error(`HTTP ${resp.status}`);
            }
            data = await resp.json();
        } catch (e) {
            if (e instanceof RetryableError) throw e;
            throw new FetchError(
                `fxtwitter lookup failed ${tweetId}: ${e.name}: ${e.message}`,
            );
        }
        if (data.code !== 200) {
            throw new FetchError(
                `fxtwitter returned code=${data.code} msg=${data.message}`,
            );
        }
        return this.normalize(data.status ?? {});
    }

    normalize(s) {
        const author = s.author ?? {};
        const text = s.text ?? "";
        // FxTwitter API v2 unwraps retweets: `author` is the original tweeter and
        // `reposted_by` is the account that retweeted it. Older/other shapes can
        // still carry an "RT @handle:" prefix with the retweeter as `author`.
        const repostedBy = s.reposted_by && typeof s.reposted_by === "object" ? s.reposted_by : null;
        const rtPrefix = text.match(/^\s*RT\s+@([A-Za-z0-9_]{1,15})\b/);
        let handle = author.screen_name ?? "";
        let retweetedAuthorHandle = "";
        if (repostedBy?.screen_name) {
            retweetedAuthorHandle = handle;
            handle = repostedBy.screen_name;
        } else if (rtPrefix) {
            retweetedAuthorHandle = rtPrefix[1];
        }
        const isRetweet = Boolean(repostedBy?.screen_name || rtPrefix || s.retweeted || s.retweet);
        // API v2 `quote` is a nested APITwitterStatus with its own author.
        const quotedAuthor = s.quote?.author?.screen_name ?? "";
        const tweetId = String(s.id);
        let createdAt = new Date();
        if (s.created_at) {
            const parsed = new Date(s.created_at);
            if (!Number.isNaN(parsed.getTime())) createdAt = parsed;
        }

        const media = s.media ?? {};
        const assets = [];
        for (const photo of media.photos ?? []) {
            assets.push({
                kind: "photo",
                url: photo.url ?? "",
                width: photo.width ?? null,
                height: photo.height ?? null,
            });
        }
        for (const video of media.videos ?? []) {
            assets.push({
                kind: video.type === "gif" ? "gif" : "video",
                url: video.url ?? "",
                thumbnail_url: video.thumbnail_url ?? null,
                width: video.width ?? null,
                height: video.height ?? null,
                duration_s: video.duration ?? null,
                bitrate: video.bitrate ?? null,
            });
        }

        return {
            tweet_id: tweetId,
            author_handle: handle,
            author_id: String(author.id ?? ""),
            text,
            lang: s.lang ?? null,
            created_at: createdAt,
            url:
                s.url ??
                (handle
                    ? `https://x.com/${handle}/status/${tweetId}`
                    : `https://x.com/i/status/${tweetId}`),
            is_retweet: isRetweet,
            retweeted_author_handle: retweetedAuthorHandle,
            is_reply: Boolean(s.replying_to),
            is_quote: Boolean(s.quote),
            quoted_author_handle: quotedAuthor,
            media: assets,
            url_entities: {},
            source_fetcher: this.name,
        };
    }
}

module.exports = { FxTwitterFetcher };
