// X profile SSR fetcher: parses tweet JSON server-rendered on x.com profile pages.
//
// How it works: for logged-out visitors, x.com server-renders recent tweets into
// the profile HTML (React Flight style `id:"VHdlZXRSZXN1bHRzOj..."` object
// literals), so no transaction signing, guest token or official API is needed.
// Downside: a page only holds the most recent few tweets, with no pagination.
const { createFetch, parseRetryAfter } = require("../http.js");
const { FetchError, RetryableError, compareTweetIds, selectRecentTweets } = require("./base.js");

const MEDIA_LINK_PAT = /^https?:\/\/pic\.twitter\.com\/|\/status\/\d+\/photo/;
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function expandTcoLinks(text, urlEntities = {}) {
    let out = text ?? "";
    for (const [tco, expanded] of Object.entries(urlEntities ?? {})) {
        if (!tco || !out.includes(tco)) continue;
        if (MEDIA_LINK_PAT.test(expanded ?? "")) {
            out = out.replace(new RegExp(`[ \\t]*${escapeRegExp(tco)}`), "");
        } else {
            out = out.split(tco).join(expanded || tco);
        }
    }
    return out.trim();
}

const UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// Tweet object marker: id:"<base64 with 'TweetResults:' prefix>"
const TWEET_MARKER = /id:"(VHdlZXRSZXN1bHRz[A-Za-z0-9+/=]*)"/g;
const STR = '"((?:[^"\\\\]|\\\\.)*)"';

function unescapeStr(s) {
    try {
        return JSON.parse(`"${s}"`);
    } catch {
        return s;
    }
}

function decodeTweetId(b64) {
    try {
        const raw = Buffer.from(b64 + "==", "base64").toString("utf8");
        const m = raw.match(/(\d+)$/); // "TweetResults:<digits>"
        return m ? m[1] : null;
    } catch {
        return null;
    }
}

const allMatches = (text, re) => [...text.matchAll(re)];

function extractTweetsFromHtml(html, fallbackHandle = "") {
    const markers = allMatches(html, TWEET_MARKER);
    const out = [];
    const seen = new Set();

    markers.forEach((m, i) => {
        const start = m.index;
        const end =
            i + 1 < markers.length
                ? markers[i + 1].index
                : Math.min(start + 30000, html.length);
        const block = html.slice(start, end);

        // Tweet ID: decode the marker's base64, falling back to the following rest_id
        let tweetId = decodeTweetId(m[1]);
        if (!tweetId) {
            const rm = block.match(new RegExp(`rest_id:${STR}`));
            tweetId = rm ? unescapeStr(rm[1]) : "";
        }
        if (!tweetId || !/^\d+$/.test(tweetId) || seen.has(tweetId)) return;

        // Text (required)
        const textM = block.match(new RegExp(`full_text:${STR}`));
        if (!textM) return;
        let text = unescapeStr(textM[1]);

        // t.co short link -> real URL (entities.urls: expanded_url sits next to url)
        const urlEntities = {};
        for (const em of allMatches(block, new RegExp(`expanded_url:${STR}`, "g"))) {
            const expanded = unescapeStr(em[1]);
            const around = block.slice(em.index + em[0].length, em.index + em[0].length + 250);
            const um = around.match(/url:"(https:\/\/t\.co\/[^"]+)"/);
            if (um) urlEntities[unescapeStr(um[1])] = expanded;
        }
        text = expandTcoLinks(text, urlEntities);

        // Time: created_at_ms (millisecond timestamp)
        let createdAt = new Date();
        const tsM = block.match(/created_at_ms:(\d{10,13})/);
        if (tsM) {
            let ts = Number(tsM[1]);
            if (ts > 10 ** 12) ts = Math.floor(ts / 1000);
            createdAt = new Date(ts * 1000);
        }

        // Author: first screen_name in the block (core.user_results sorts before
        // entities.mentions alphabetically)
        let handle = fallbackHandle;
        const snM = block.match(new RegExp(`screen_name:${STR}`));
        if (snM) handle = unescapeStr(snM[1]) || fallbackHandle;

        // Photos: only /media/ paths count (video thumbnails go through thumb)
        const photos = [];
        for (const raw of allMatches(block, new RegExp(`media_url_https:${STR}`, "g"))) {
            const url = unescapeStr(raw[1]);
            if (url.includes("pbs.twimg.com/media/")) {
                const base = url.split("?")[0];
                photos.push({ kind: "photo", url: `${base}?name=orig` });
            }
        }

        // Video: best-bitrate mp4 (keys are alphabetical, bitrate precedes url,
        // so look back 80 characters)
        let thumb = null;
        for (const raw of allMatches(block, new RegExp(`media_url_https:${STR}`, "g"))) {
            const u = unescapeStr(raw[1]);
            if (
                u.includes("amplify_video_thumb") ||
                u.includes("ext_tw_video") ||
                u.includes("tweet_video_thumb")
            ) {
                thumb = u;
                break;
            }
        }
        let bestMp4 = "";
        let bestBr = 0;
        for (const vm of allMatches(block, new RegExp(`url:${STR}`, "g"))) {
            const url = unescapeStr(vm[1]);
            if (!(url.startsWith("https://video.twimg.com/") && url.includes(".mp4"))) {
                continue;
            }
            const lookback = block.slice(Math.max(0, vm.index - 80), vm.index);
            const brMatches = [...lookback.matchAll(/bitrate:(\d+)/g)];
            const br = brMatches.length ? Number(brMatches.at(-1)[1]) : 0;
            if (br >= bestBr) {
                bestMp4 = url;
                bestBr = br;
            }
        }

        const media = [...photos];
        if (bestMp4) {
            const isGif = block.includes('type:"animated_gif"');
            media.push({
                kind: isGif ? "gif" : "video",
                url: bestMp4,
                thumbnail_url: thumb,
                duration_s: null,
                bitrate: bestBr || null,
            });
        }

        const findFieldKey = (src, key) => {
            const target = `${key}:`;
            let inStr = false;
            let quote = "";
            let esc = false;
            for (let i = 0; i < src.length; i++) {
                const ch = src[i];
                if (inStr) {
                    if (esc) { esc = false; continue; }
                    if (ch === "\\") { esc = true; continue; }
                    if (ch === quote) inStr = false;
                    continue;
                }
                if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue; }
                if (src.startsWith(target, i)) {
                    const prev = i > 0 ? src[i - 1] : "";
                    if (!/[A-Za-z0-9_$]/.test(prev)) return i;
                }
            }
            return -1;
        };

        // Retweets carry the nested original under retweeted_status_result(s),
        // and their full_text starts with "RT @<original>:". Pull the original
        // author from the prefix first, then from the nested user object.
        const nestedAt = findFieldKey(block, "retweeted_status_result");
        const isRetweet = nestedAt !== -1;
        let retweetedAuthorHandle = "";
        if (isRetweet) {
            const rtPrefix = text.match(/^\s*RT\s+@([A-Za-z0-9_]{1,15})\b/);
            if (rtPrefix) {
                retweetedAuthorHandle = rtPrefix[1];
            } else {
                const nested = block.slice(nestedAt);
                const nestedSn = nested.match(new RegExp(`screen_name:${STR}`));
                if (nestedSn) retweetedAuthorHandle = unescapeStr(nestedSn[1]);
            }
        }

        // Quote tweets nest the quoted status under quoted_status_result; its
        // first screen_name inside that section is the quoted author.
        const quotedAt = findFieldKey(block, "quoted_status_result");
        const isQuote = quotedAt !== -1;
        let quotedAuthorHandle = "";
        if (isQuote) {
            const quoted = block.slice(quotedAt);
            const quotedSn = quoted.match(new RegExp(`screen_name:${STR}`));
            if (quotedSn) quotedAuthorHandle = unescapeStr(quotedSn[1]);
        }

        seen.add(tweetId);
        out.push({
            tweet_id: tweetId,
            author_handle: handle,
            author_id: "",
            text,
            lang: null,
            created_at: createdAt,
            url: handle
                ? `https://x.com/${handle}/status/${tweetId}`
                : `https://x.com/i/status/${tweetId}`,
            is_retweet: isRetweet,
            retweeted_author_handle: retweetedAuthorHandle,
            is_reply: /in_reply_to_status_id_str:"\d+"/.test(block),
            is_quote: isQuote,
            quoted_author_handle: quotedAuthorHandle,
            media,
            url_entities: urlEntities,
            source_fetcher: "x_ssr",
        });
    });

    out.sort((a, b) => compareTweetIds(a.tweet_id, b.tweet_id));
    return out;
}

class XSsrFetcher {
    name = "x_ssr";
    supportsTimeline = true;

    constructor({ proxy = "", timeoutMs = 25000 } = {}) {
        this.fetch = createFetch(proxy);
        this.timeoutMs = timeoutMs;
    }

    async start() {}

    async close() {}

    async fetchUserTimeline({ targetHandle, sinceId = null, limit = 20 }) {
        let html;
        try {
            const resp = await this.fetch(`https://x.com/${targetHandle}`, {
                headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" },
                signal: AbortSignal.timeout(this.timeoutMs),
                redirect: "follow",
            });
            if (!resp.ok) {
                if (resp.status === 429 || resp.status >= 500) {
                    throw new RetryableError(
                        `x_ssr HTTP ${resp.status} for @${targetHandle}`,
                        {
                            retryAfterMs: parseRetryAfter(resp.headers?.get?.("retry-after")),
                            status: resp.status,
                        },
                    );
                }
                throw new Error(`HTTP ${resp.status}`);
            }
            html = await resp.text();
        } catch (e) {
            if (e instanceof RetryableError) throw e;
            throw new FetchError(
                `x_ssr failed to fetch @${targetHandle} page: ${e.name}: ${e.message}`,
            );
        }

        if (html.includes('"isSsrDisabled":true')) {
            throw new FetchError(
                `x_ssr cannot read @${targetHandle}: x.com served a client-only page (SSR disabled)`,
            );
        }
        const tweets = extractTweetsFromHtml(html, targetHandle);
        if (!tweets.length) {
            throw new FetchError(
                `x_ssr could not parse tweets from @${targetHandle} page ` +
                    "(page structure may have changed)",
            );
        }
        return selectRecentTweets(tweets, { sinceId, limit });
    }

    async fetchTweet(tweetId) {
        let html;
        try {
            const resp = await this.fetch(`https://x.com/i/status/${tweetId}`, {
                headers: { "User-Agent": UA },
                signal: AbortSignal.timeout(this.timeoutMs),
                redirect: "follow",
            });
            if (!resp.ok) {
                if (resp.status === 429 || resp.status >= 500) {
                    throw new RetryableError(
                        `x_ssr HTTP ${resp.status} for tweet ${tweetId}`,
                        {
                            retryAfterMs: parseRetryAfter(resp.headers?.get?.("retry-after")),
                            status: resp.status,
                        },
                    );
                }
                throw new Error(`HTTP ${resp.status}`);
            }
            html = await resp.text();
        } catch (e) {
            if (e instanceof RetryableError) throw e;
            throw new FetchError(
                `x_ssr failed to fetch tweet ${tweetId} page: ${e.name}: ${e.message}`,
            );
        }
        const tweets = extractTweetsFromHtml(html);
        // never fall back to another tweet: relaying the wrong status is worse than
        // leaving the row pending for the next round.
        return tweets.find((t) => t.tweet_id === tweetId) ?? null;
    }
}

module.exports = { extractTweetsFromHtml, XSsrFetcher };
