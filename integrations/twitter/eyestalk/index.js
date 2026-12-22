// Simplified Twitter/X fetching, filtering, media, state, and Discord formatting.
const { FetchError, FetcherChain, RetryableError } = require("./fetchers/base.js");
const { FxTwitterFetcher } = require("./fetchers/fxtwitter.js");
const { DEFAULT_NITTER_BASE, NitterFetcher, itemToTweet, parseRss } = require("./fetchers/nitter.js");
const { XSsrFetcher, extractTweetsFromHtml } = require("./fetchers/x-ssr.js");
const { FilterChain, KeywordFilter, MediaRuleFilter, StructuralFilter, VerdictKind, buildFilterChain } = require("./filters.js");
const { MediaDownloadError, MediaDownloader, mediaKind, purgeOrphans, purgeTweetDir } = require("./media.js");
const { StateStore, TweetStatus } = require("./store.js");
const { EMBED_HOST, MAX_CONTENT_CHARS, attachmentNames, buildMessageContent, buildTweetMessage, tweetEmbedUrl } = require("./message.js");
const { createFetch } = require("./http.js");

const WATERMARK_KEY = "watermark_id";

function watermarkKeyFor(handle) {
    const name = String(handle ?? "").trim().replace(/^@+/, "").toLowerCase();
    return `${WATERMARK_KEY}:${name}`;
}

function resolveTargetHandles(target = {}) {
    if (!target || typeof target !== "object") return [];
    const normalize = (v) =>
        (Array.isArray(v) ? v : String(v ?? "").split(","))
            .map((s) => String(s ?? "").trim().replace(/^@+/, ""))
            .filter(Boolean);
    const explicit = normalize(target.handles);
    const pool = explicit.length ? explicit : normalize(target.handle);
    const seen = new Set();
    const out = [];
    for (const handle of pool) {
        const key = handle.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(handle);
    }
    return out;
}

function buildFetcherChain(cfg) {
    const fetchers = [];
    for (const name of cfg.twitter.backend_order) {
        if (name === "x_ssr") {
            fetchers.push(new XSsrFetcher({ proxy: cfg.twitter.proxy }));
        } else if (name === "nitter") {
            fetchers.push(
                new NitterFetcher({
                    baseUrl: cfg.twitter.nitter_base_url,
                    proxy: cfg.twitter.proxy,
                }),
            );
        } else if (name === "fxtwitter") {
            fetchers.push(new FxTwitterFetcher({ proxy: cfg.twitter.proxy }));
        } else {
            console.warn(`twitterWatch: unknown fetcher backend: ${name}, ignoring`);
        }
    }
    return new FetcherChain(fetchers);
}

module.exports = {
    WATERMARK_KEY,
    watermarkKeyFor,
    resolveTargetHandles,
    buildFetcherChain,
    DEFAULT_NITTER_BASE,
    FetchError,
    FetcherChain,
    FxTwitterFetcher,
    NitterFetcher,
    RetryableError,
    XSsrFetcher,
    extractTweetsFromHtml,
    itemToTweet,
    parseRss,
    FilterChain,
    KeywordFilter,
    MediaRuleFilter,
    StructuralFilter,
    VerdictKind,
    buildFilterChain,
    MediaDownloadError,
    MediaDownloader,
    mediaKind,
    purgeOrphans,
    purgeTweetDir,
    StateStore,
    TweetStatus,
    EMBED_HOST,
    MAX_CONTENT_CHARS,
    attachmentNames,
    buildMessageContent,
    buildTweetMessage,
    tweetEmbedUrl,
    createFetch,
};
