// Discord message builder: one "new tweet" line plus regular media attachments.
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

function buildMessageContent(tweet) {
    const handle = (tweet.author_handle ?? "").replace(/^@+/, "");
    return (
        `New **[tweet](${tweetEmbedUrl(tweet.url)})** ` +
        `from [@${handle}](<https://x.com/${handle}>) ⤵`
    );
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

module.exports = { MAX_CONTENT_CHARS, EMBED_HOST, tweetEmbedUrl, buildMessageContent, buildTweetMessage, attachmentNames };
