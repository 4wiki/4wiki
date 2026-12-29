const { fetchChecked } = require("./net.js");

let fetchInstance;

// runs an operation up to `attempts` times, logging a warning only when an
// attempt fails (a successful first try stays quiet).
async function retry(operation, label, attempts = 3, formatError = error => error?.message || error, shouldRetry = () => true) {
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            return await operation();
        } catch (err) {
            lastError = err;
            if (attempt === attempts) break;
            if (!shouldRetry(err)) throw err;

            console.warn(`${label} failed on attempt ${attempt}/${attempts}: ${formatError(err)}`);
        }
    }

    console.error(`${label} failed after ${attempts} attempts:`, formatError(lastError));
    throw lastError;
}

// node-fetch wrapper: retries server errors, applies a per-attempt timeout and
// can validate/pin the destination. logLabel, redactUrl and validateDestination
// are wrapper options, never part of the request payload.
const fetch = async (urlOrRequest, options = {}) => {
    if (!fetchInstance) {
        const module = await import("node-fetch");
        fetchInstance = module.default;
    }

    const { logLabel, redactUrl, validateDestination, ...requestOptionsBase } = options;
    const hasExplicitSignal = Boolean(requestOptionsBase.signal);
    const label = logLabel || (typeof urlOrRequest === "string" ? urlOrRequest : "request");
    const formatError = redactUrl && typeof urlOrRequest === "string"
        ? error => String(error?.message || error).split(urlOrRequest).join("<redacted>")
        : error => error?.message || error;

    return retry(async () => {
        const requestOptions = { ...requestOptionsBase };

        // add a fresh timeout for each attempt so one timeout doesn't cancel all retries.
        if (!hasExplicitSignal) requestOptions.signal = AbortSignal.timeout(10000);

        const response = validateDestination && typeof urlOrRequest === "string"
            ? await fetchChecked(fetchInstance, urlOrRequest, requestOptions)
            : await fetchInstance(urlOrRequest, requestOptions);

        if (response.status >= 500 || response.status === 429) {
            throw new Error(`HTTP ${response.status}`);
        }

        return response;
    }, `fetch ${label}`, 3, formatError, error =>
        !requestOptionsBase.signal?.aborted && error?.name !== "AbortError");
};

/**
 * truncates a markdown string to a certain number of paragraphs.
 * paragraphs are assumed to be separated by double newlines (\n\n).
 * @param {string} text - the markdown text to truncate.
 * @param {number} maxParagraphs - maximum number of paragraphs to keep.
 * @returns {string} - the truncated text.
 */
function truncateToParagraphs(text, maxParagraphs = 2, maxCharacters = null) {
    if (!text) return "";
    const paragraphs = text.split(/\n\n+/).filter(p => p.trim().length > 0);

    const ellipsis = (value) => value.replace(/\.\s*$/, '') + '...';
    let result = paragraphs.length <= maxParagraphs
        ? text
        : ellipsis(paragraphs.slice(0, maxParagraphs).join('\n\n'));

    if (maxCharacters && result.length > maxCharacters) {
        result = result.slice(0, Math.max(0, maxCharacters - 3)).replace(/\s+$/, '') + '...';
    }

    // preserve the original discord message limit for general page content.
    if (result.length > 2000) {
        let truncated = "";
        for (const para of paragraphs) {
            const testResult = truncated ? truncated + '\n\n' + para : para;
            if (testResult.length + 3 > 2000) break;
            truncated = testResult;
        }
        result = ellipsis(truncated);

        if (result.length > 2000) {
            result = result.substring(0, 1997) + '...';
        }
    }

    return result;
}

/**
 * fail loudly with the real HTTP status when a mediawiki API responds with a
 * Cloudflare challenge/block page instead of json, before attempting to parse it.
 */
async function assertJsonResponse(res) {
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && /json/i.test(contentType)) return;

    // we only reach here when we're about to throw, so consume the body directly.
    // (res.clone() can stall on large challenge pages because the original body
    // is never read.)
    const body = await res.text().catch(() => '');
    const meta = [
        `HTTP ${res.status} ${res.statusText}`,
        `content-type=${contentType || '(none)'}`,
        `cf-ray=${res.headers.get('cf-ray') || '-'}`,
        `cf-mitigated=${res.headers.get('cf-mitigated') || '-'}`,
        `url=${res.url || '(unknown)'}`
    ].join('; ');
    console.warn('API returned a non-JSON response:', meta, 'body:', JSON.stringify(body.slice(0, 200)));
    throw new Error(`API returned a non-JSON response (${meta})`);
}

/**
 * inline code span that stays intact when the text itself contains backticks.
 * @param {string} value - the text to show as code.
 * @returns {string} - a markdown code span with a safe fence.
 */
function formatInlineCode(value) {
    const text = String(value ?? "");
    const fence = "`".repeat((text.match(/`+/g) || []).reduce((max, run) => Math.max(max, run.length), 0) + 1);
    const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
    return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * a markdown link, falling back to inline code when the label has square
 * brackets (they would break the link).
 * @param {string} label - the link text.
 * @param {string} url - the link destination.
 * @returns {string} - markdown for the label.
 */
function formatMarkdownLink(label, url) {
    const text = String(label ?? "");
    return /[[\]]/.test(text) ? formatInlineCode(text) : `[${text}](<${url}>)`;
}

// encodes a wiki title for an article path, keeping namespace colons.
function encodeWikiTitle(title) {
    return String(title).split(':').map(part => encodeURIComponent(part.replace(/ /g, "_"))).join(':');
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// emojis that discord rejected once aren't used again this process.
const invalidEmojis = new Set();

function safeEmoji(emoji) {
    if (!emoji) return null;
    const id = typeof emoji === "object" ? emoji.id : String(emoji);
    return id && invalidEmojis.has(id) ? null : emoji;
}

// called when Discord rejects an emoji, so it isn't retried.
function markEmojiInvalid(emoji) {
    if (!emoji) return;
    invalidEmojis.add(typeof emoji === "object" ? String(emoji.id || "") : String(emoji));
}

// how long to wait before retrying a request: Retry-After when the server
// sent one, exponential backoff with jitter otherwise.
function retryDelayMs(response, attempt) {
    const retryAfter = response?.headers?.get?.("retry-after");
    if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds)) return Math.max(1000, Math.min(60_000, seconds * 1000));
        const date = Date.parse(retryAfter);
        if (Number.isFinite(date)) return Math.max(1000, Math.min(60_000, date - Date.now()));
    }
    return Math.min(30_000, 500 * (2 ** (attempt - 1))) + Math.floor(Math.random() * 250);
}

module.exports = {
    fetch,
    retry,
    truncateToParagraphs,
    assertJsonResponse,
    formatInlineCode,
    formatMarkdownLink,
    encodeWikiTitle,
    sleep,
    safeEmoji,
    markEmojiInvalid,
    retryDelayMs
};
