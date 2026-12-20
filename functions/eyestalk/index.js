// Simplified Twitter/X fetching, filtering, media, state, and Discord formatting.
import { FetchError, FetcherChain, RetryableError } from "./fetchers/base.js";
import { FxTwitterFetcher } from "./fetchers/fxtwitter.js";
import { DEFAULT_NITTER_BASE, NitterFetcher, itemToTweet, parseRss } from "./fetchers/nitter.js";
import { XSsrFetcher, extractTweetsFromHtml } from "./fetchers/x-ssr.js";

export const WATERMARK_KEY = "watermark_id";

export function watermarkKeyFor(handle) {
  const name = String(handle ?? "").trim().replace(/^@+/, "").toLowerCase();
  return `${WATERMARK_KEY}:${name}`;
}

export function resolveTargetHandles(target = {}) {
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

export function buildFetcherChain(cfg) {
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

export {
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
};
export {
  FilterChain,
  KeywordFilter,
  MediaRuleFilter,
  StructuralFilter,
  VerdictKind,
  buildFilterChain,
} from "./filters.js";
export {
  MediaDownloadError,
  MediaDownloader,
  mediaKind,
  purgeOrphans,
  purgeTweetDir,
} from "./media.js";
export { StateStore, TweetStatus } from "./store.js";
export {
  EMBED_HOST,
  MAX_CONTENT_CHARS,
  attachmentNames,
  buildMessageContent,
  buildTweetMessage,
  tweetEmbedUrl,
} from "./message.js";
export { createFetch } from "./http.js";
