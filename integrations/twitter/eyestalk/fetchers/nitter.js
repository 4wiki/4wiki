// Nitter RSS backend: reads {base_url}/{handle}/rss (no login, no official API).
const { createFetch, parseRetryAfter } = require("../http.js");
const { FetchError, RetryableError, selectRecentTweets } = require("./base.js");

const DEFAULT_NITTER_BASE = "https://nitter.net";

function decodeEntities(s) {
    return s
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&");
}

function parseArticle(description) {
    const anchor = description.match(
        /<a\b[^>]*href=["']([^"']*\/i\/article\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/i,
    );
    if (!anchor) return null;

    const anchorHtml = anchor[2];
    const imageUrl = anchorHtml.match(/<img\b[^>]*src=["']([^"']+)["']/i)?.[1];
    const titleHtml = anchorHtml.match(/<b\b[^>]*>([\s\S]*?)<\/b>/i)?.[1] ?? "";
    const captionHtml = description.split(/<hr\s*\/?>/i, 1)[0];
    const bodyHtml = description.slice(anchor.index + anchor[0].length);
    const extractParagraphText = (html) =>
        [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
            .map((match) =>
                decodeEntities(
                    match[1]
                        .replace(/<br\s*\/?>\s*/gi, "\n")
                        .replace(/<\/(?:div|li)>/gi, "\n")
                        .replace(/<[^>]*>/g, ""),
                ),
            )
            .map((paragraph) =>
                paragraph
                    .split(/\r?\n/)
                    .map((line) => line.replace(/[ \t]+/g, " ").trim())
                    .join("\n"),
            )
            .join("\n");

    const article = {
        title: decodeEntities(titleHtml.replace(/<[^>]*>/g, "")).trim(),
        url: decodeEntities(anchor[1]),
        image_url: imageUrl ? decodeEntities(imageUrl) : "",
        caption: extractParagraphText(captionHtml),
        text: extractParagraphText(bodyHtml),
    };
    return article.title || article.image_url || article.text ? article : null;
}

function extractTag(block, tag) {
    const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
    if (!m) return "";
    const cdata = m[1].match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
    return decodeEntities(cdata ? cdata[1] : m[1]);
}

function extractRawTag(block, tag) {
    const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
    if (!m) return "";
    const cdata = m[1].match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
    return cdata ? cdata[1] : m[1];
}

function parseRss(xml) {
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
        const block = m[1];
        return {
            title: extractTag(block, "title"),
            creator: extractTag(block, "dc:creator"),
            description: extractRawTag(block, "description"),
            pubDate: extractTag(block, "pubDate"),
            guid: extractTag(block, "guid"),
            link: extractTag(block, "link"),
        };
    });
}

function normalizePhoto(url) {
    if (!url.includes("pbs.twimg.com/media/")) return null;
    return `${url.split("?")[0]}?name=orig`;
}

function itemToTweet(item) {
    const linkId = item.link.match(/\/status\/(\d+)/)?.[1];
    const tweetId = /^\d+$/.test(item.guid) ? item.guid : linkId;
    if (!tweetId) return null;

    // Nitter RSS prefixes a retweet's title with "RT by @<retweeter>:", while
    // dc:creator and the link point at the original tweet's author.
    const retweetBy = item.title.match(/^RT by @([A-Za-z0-9_]{1,15}):/);
    const linkAuthor =
        item.link.match(/^https?:\/\/[^/]+\/([^/]+)\/status\//)?.[1] ??
        item.creator.replace(/^@/, "");
    const originalAuthor = item.creator.replace(/^@/, "") || linkAuthor;
    const author = retweetBy ? (retweetBy[1] || linkAuthor) : linkAuthor;

    // Only the tweet body (before the first <hr>) holds its own media; card and
    // quote images come after it. Nitter RSS has no direct mp4 URL, so video
    // tweets keep no media (the Discord embed shows the video instead).
    const bodyHtml = item.description.split(/<hr\s*\/?>/)[0];
    // A quote tweet's <blockquote> names the quoted author in bold and links
    // to the quoted status in its footer.
    const quoteBlock = item.description.match(/<blockquote>([\s\S]*?)<\/blockquote>/)?.[1] ?? "";
    const quotedAuthor =
        quoteBlock.match(/<b>[^<]*\(@([A-Za-z0-9_]{1,15})\)<\/b>/)?.[1] ||
        quoteBlock.match(/<cite><a href="[^"]*\/([^/]+)\/status\/\d+/)?.[1] ||
        "";
    const media = [];
    if (!/\bVideo\b/.test(bodyHtml)) {
        for (const m of bodyHtml.matchAll(/<img[^>]+src="([^"]+)"/g)) {
            const url = normalizePhoto(decodeEntities(m[1]));
            if (url) media.push({ kind: "photo", url });
        }
    }

    const createdAt = new Date(item.pubDate);
    const article = parseArticle(item.description);
    if (article) {
        article.published_at = Number.isNaN(createdAt.getTime())
            ? null
            : Math.floor(createdAt.getTime() / 1000);
    }
    return {
        tweet_id: tweetId,
        author_handle: author,
        author_id: "",
        text: item.title,
        lang: null,
        created_at: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
        url: `https://x.com/${retweetBy ? originalAuthor : author}/status/${tweetId}`,
        is_retweet: Boolean(retweetBy),
        retweeted_author_handle: retweetBy ? originalAuthor : "",
        is_reply: item.title.startsWith("R to "),
        is_quote: Boolean(quoteBlock),
        quoted_author_handle: quotedAuthor,
        media,
        ...(article ? { article } : {}),
        url_entities: {},
        source_fetcher: "nitter",
    };
}

class NitterFetcher {
    name = "nitter";
    supportsTimeline = true;

    constructor({ baseUrl = "", proxy = "", timeoutMs = 20000 } = {}) {
        this.baseUrl = (baseUrl || "").replace(/\/+$/, "");
        this.fetch = createFetch(proxy);
        this.timeoutMs = timeoutMs;
    }

    async start() {
        if (!this.baseUrl) {
            throw new FetchError("nitter backend has no base_url configured (disabled)");
        }
    }

    async close() {}

    async fetchUserTimeline({ targetHandle, sinceId = null, limit = 20 }) {
        const handle = targetHandle.replace(/^@/, "");
        let xml;
        try {
            const resp = await this.fetch(`${this.baseUrl}/${handle}/rss`, {
                headers: { "User-Agent": "Mandrake/0.4 (sync bot)" },
                signal: AbortSignal.timeout(this.timeoutMs),
                redirect: "follow",
            });
            if (!resp.ok) {
                if (resp.status === 429 || resp.status >= 500) {
                    throw new RetryableError(
                        `nitter HTTP ${resp.status} for @${handle} RSS`,
                        {
                            retryAfterMs: parseRetryAfter(resp.headers?.get?.("retry-after")),
                            status: resp.status,
                        },
                    );
                }
                throw new Error(`HTTP ${resp.status}`);
            }
            xml = await resp.text();
        } catch (e) {
            if (e instanceof RetryableError) throw e;
            throw new FetchError(
                `nitter failed to fetch @${handle} RSS: ${e.name}: ${e.message}`,
            );
        }

        const tweets = parseRss(xml).map(itemToTweet).filter(Boolean);
        if (!tweets.length) {
            throw new FetchError(
                `nitter returned no tweets for @${handle} (instance may be blocked)`,
            );
        }
        return selectRecentTweets(tweets, { sinceId, limit });
    }

    // Nitter status pages are brittle to parse; return null so the chain falls
    // through to x_ssr / fxtwitter for single tweets.
    async fetchTweet() {
        return null;
    }
}

module.exports = { DEFAULT_NITTER_BASE, parseRss, itemToTweet, NitterFetcher };
