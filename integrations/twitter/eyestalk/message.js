// Discord message builder: one "new tweet"/"new retweet"/"new quote tweet" line
// plus regular media attachments.
const MAX_CONTENT_CHARS = 2000; // Discord message content limit
const EMBED_HOST = "fxtwitter.com"; // mirror that lets Discord render the tweet embed

const TWITTER_HOSTS = new Set([
    "x.com",
    "www.x.com",
    "mobile.x.com",
    "twitter.com",
    "www.twitter.com",
    "mobile.twitter.com",
]);

function tweetEmbedUrl(url) {
    // Rewrite x.com / twitter.com links to the configured embed mirror; other links are returned as-is.
    let parts;
    try {
        parts = new URL(url);
    } catch {
        return url;
    }
    if (!TWITTER_HOSTS.has(parts.hostname.toLowerCase())) return url;
    return `https://${EMBED_HOST}${parts.pathname}${parts.search}${parts.hash}`;
}

function cleanHandle(value) {
    return String(value ?? "").trim().replace(/^@+/, "");
}

function originalTweetHandle(tweet) {
    const explicit = cleanHandle(tweet.retweeted_author_handle);
    if (explicit) return explicit;
    const fromText = String(tweet.text ?? "").match(/^\s*RT\s+@([A-Za-z0-9_]{1,15})\b/);
    return fromText ? fromText[1] : "";
}

function quotedTweetHandle(tweet) {
    return cleanHandle(tweet.quoted_author_handle);
}

function handleLink(handle) {
    return `[@${handle}](<https://x.com/${handle}>)`;
}

function buildMessageContent(tweet) {
    const handle = cleanHandle(tweet.author_handle);
    const link = tweetEmbedUrl(tweet.url);

    if (tweet.is_retweet) {
        const original = originalTweetHandle(tweet);
        const attribution = original
            ? ` from ${handleLink(handle)} of ${handleLink(original)}'s tweet`
            : ` from ${handleLink(handle)}`;
        return `New **[retweet](${link})**${attribution} ⤵`;
    }
    if (tweet.is_quote) {
        const quoted = quotedTweetHandle(tweet);
        const attribution = quoted
            ? ` from ${handleLink(handle)} on ${handleLink(quoted)}'s tweet`
            : ` from ${handleLink(handle)}`;
        return `New **[quote tweet](${link})**${attribution} ⤵`;
    }
    return `New **[tweet](${link})** from ${handleLink(handle)} ⤵`;
}

function buildTweetMessage(tweet) {
    // Plain message payload: content; media files are uploaded as regular attachments.
    let content = buildMessageContent(tweet);
    if (content.length > MAX_CONTENT_CHARS) {
        content = content.slice(0, MAX_CONTENT_CHARS - 1) + "…";
    }
    return { content };
}

function attachmentNames(mediaFiles) {
    return mediaFiles.map((p) => p.split(/[\\/]/).at(-1));
}

module.exports = {
    MAX_CONTENT_CHARS,
    EMBED_HOST,
    tweetEmbedUrl,
    buildMessageContent,
    buildTweetMessage,
    attachmentNames
};
