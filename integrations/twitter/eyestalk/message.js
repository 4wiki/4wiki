// Discord message builder: tweet notifications use plain messages, while
// article tweets use a Components V2 layout with their article media.
const MAX_CONTENT_CHARS = 2000; // Discord message content limit
const EMBED_HOST = "fxtwitter.com"; // mirror that lets Discord render the tweet embed
const {
    ContainerBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    TextDisplayBuilder,
} = require("discord.js");
const MAX_TEXT_DISPLAY_CHARS = 4000;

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

function formatQuotedLines(text, maxLength = MAX_TEXT_DISPLAY_CHARS, appendEllipsis = false) {
    const lines = String(text ?? "").split(/\r?\n/);
    const output = [];
    let length = 0;
    for (const [index, line] of lines.entries()) {
        const separatorLength = index === 0 ? 0 : 1;
        const available = maxLength - length - separatorLength - 2;
        if (available < 0) break;
        const content = appendEllipsis && index === lines.length - 1 ? `${line}...` : line;
        const truncated = content.length > available;
        const quotedLine = `> ${truncated ? `${content.slice(0, Math.max(0, available - 3))}...` : content}`;
        output.push(quotedLine);
        length += separatorLength + quotedLine.length;
        if (truncated) break;
    }
    return output.join("\n");
}

function handleLink(handle) {
    return `[@${handle}](<https://x.com/${handle}>)`;
}

function buildMessageContent(tweet) {
    const handle = cleanHandle(tweet.author_handle);
    const link = tweetEmbedUrl(tweet.url);

    if (tweet.article) {
        return `New **[article](${link})** from ${handleLink(handle)} ⤵`;
    }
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

function formatArticleDisplay(article) {
    const title = String(article.title ?? "")
        .trim()
        .slice(0, MAX_TEXT_DISPLAY_CHARS - 10);
    const heading = `## ${title}\n`;
    const bodyLimit = MAX_TEXT_DISPLAY_CHARS - heading.length;
    const text = String(article.text ?? "");
    const quotedText = formatQuotedLines(text, bodyLimit, true);
    return `${heading}${quotedText}`;
}

function buildTweetMessage(tweet) {
    if (tweet.article) {
        const articleHeading = buildMessageContent(tweet);
        const caption = String(tweet.article.caption ?? "");
        const captionDisplay = caption
            ? `\n${formatQuotedLines(caption, MAX_TEXT_DISPLAY_CHARS - articleHeading.length - 1)}`
            : "";
        const container = new ContainerBuilder();
        if (tweet.article.image_url) {
            container.addMediaGalleryComponents(
                new MediaGalleryBuilder().addItems(
                    new MediaGalleryItemBuilder()
                        .setURL(tweet.article.image_url)
                        .setDescription("Article image"),
                ),
            );
        }
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(formatArticleDisplay(tweet.article)),
        );
        return {
            flags: MessageFlags.IsComponentsV2,
            components: [
                new TextDisplayBuilder().setContent(`${articleHeading}${captionDisplay}`),
                container,
            ],
        };
    }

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
