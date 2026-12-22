let fetchInstance;
const dns = require("dns");
const http = require("http");
const https = require("https");
const net = require("net");

// the IPv4 address embedded in an IPv4-mapped IPv6 address written in hex
// (::ffff:7f00:1) or an expanded form; null when it isn't one.
function mappedIPv4(ip) {
    const parts = String(ip).split("::");
    if (parts.length > 2) return null;
    const head = parts[0] ? parts[0].split(":") : [];
    const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
    const groups = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail];
    if (groups.length !== 8 || groups.some(group => !/^[0-9a-f]{1,4}$/i.test(group))) return null;
    const nums = groups.map(group => parseInt(group, 16));
    if (!nums.slice(0, 5).every(num => num === 0) || nums[5] !== 0xffff) return null;
    return [nums[6] >> 8, nums[6] & 0xff, nums[7] >> 8, nums[7] & 0xff].join(".");
}

// address ranges a wiki/media URL must never reach on the bot's network.
function isPrivateAddress(address) {
    const ip = String(address || "").replace(/^\[|\]$/g, "").toLowerCase();
    const family = net.isIP(ip);

    if (family === 4) {
        const [a, b] = ip.split(".").map(Number);
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true; // link-local + metadata
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a === 192 && b === 0) return true;
        if (a === 198 && (b === 18 || b === 19)) return true;
        if (a >= 224) return true; // multicast/reserved
        return false;
    }

    if (family === 6) {
        if (ip === "::" || ip === "::1") return true;
        if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // unique local
        if (ip.startsWith("fe80")) return true; // link-local
        if (ip.startsWith("ff")) return true; // multicast
        // an IPv4-mapped address is IPv4 in disguise: classify the embedded
        // address, whether it's written dotted or in hex.
        const mapped = ip.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1] || mappedIPv4(ip);
        if (mapped) return isPrivateAddress(mapped);
        return false;
    }

    return false;
}

// resolves the destination before requesting it. (DNS can still change
// between this check and the connection; this stops the ordinary cases.)
async function assertPublicDestination(rawUrl) {
    let url;
    try {
        url = new URL(String(rawUrl));
    } catch {
        throw new Error("Invalid destination URL.");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("Only http(s) destinations are allowed.");
    }

    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host)) {
        if (isPrivateAddress(host)) throw new Error("Refusing to fetch a private network address.");
        return { url, addresses: [{ address: host, family: net.isIP(host) }] };
    }
    const lower = host.toLowerCase();
    if (!lower || lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local") || lower.endsWith(".internal")) {
        throw new Error("Refusing to fetch a private network address.");
    }

    const addresses = await dns.promises.lookup(host, { all: true });
    if (addresses.length === 0 || addresses.some(entry => isPrivateAddress(entry.address))) {
        throw new Error(`Refusing to fetch ${host}: it resolves to a private address.`);
    }
    return { url, addresses };
}

function createPinnedAgent(protocol, addresses) {
    const AgentClass = protocol === "https:" ? https.Agent : http.Agent;
    const lookup = (_hostname, options, callback) => {
        if (typeof options === "function") {
            callback = options;
            options = {};
        }
        if (options?.all) {
            return callback(null, addresses);
        }
        const chosen = addresses[0];
        return callback(null, chosen.address, chosen.family);
    };
    return new AgentClass({ lookup });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// destroys the pinned agent once the response body is finished, cancelled or
// failed. destroying it right after the headers would abort a slow download.
function releaseAgentWhenDone(agent, response) {
    const body = response?.body;
    if (!body || typeof body.once !== "function") {
        agent.destroy();
        return;
    }
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        agent.destroy();
    };
    body.once("end", release);
    body.once("error", release);
    body.once("close", release);
}

// follows redirects manually so every hop is checked, not just the first URL,
// and pins the validated DNS result to prevent DNS rebinding
async function fetchChecked(fetchImpl, rawUrl, options = {}, maxRedirects = 5) {
    let currentUrl = String(rawUrl);
    let currentOptions = { ...options };

    for (let redirects = 0; ; redirects++) {
        const { url, addresses } = await assertPublicDestination(currentUrl);
        const agent = createPinnedAgent(url.protocol, addresses);
        const hopOptions = { ...currentOptions, redirect: "manual" };
        if (!hopOptions.agent) hopOptions.agent = agent;
        let response;
        try {
            response = await fetchImpl(currentUrl, hopOptions);
        } catch (error) {
            // no response was returned: release the agent immediately.
            agent.destroy();
            throw error;
        }
        if (!REDIRECT_STATUSES.has(response.status)) {
            releaseAgentWhenDone(agent, response);
            return response;
        }

        const location = response.headers.get("location");
        if (!location) {
            releaseAgentWhenDone(agent, response);
            return response;
        }
        // don't leave the redirect body's connection open.
        try {
            response.body?.destroy?.();
        } catch {}
        agent.destroy();
        if (redirects >= maxRedirects) throw new Error("Too many redirects.");

        currentUrl = new URL(location, currentUrl).toString();
        // a redirected POST becomes a body-less GET.
        if (response.status === 303 ||
            ((response.status === 301 || response.status === 302) &&
                currentOptions.method && currentOptions.method !== "GET" && currentOptions.method !== "HEAD")) {
            currentOptions = { ...currentOptions, method: "GET" };
            delete currentOptions.body;
        }
    }
}

/**
 * lazy-loading node-fetch wrapper.
 * requires Node.js >= 17.3.0 for AbortSignal.timeout support in callers.
 */
async function retry(operation, label, attempts = 3, formatError = error => error?.message || error) {
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            console.log(`${label} (${attempt}/${attempts})`);
            return await operation();
        } catch (err) {
            lastError = err;
            if (attempt === attempts) break;

            console.warn(`${label} failed on attempt ${attempt}/${attempts}: ${formatError(err)}`);
        }
    }

    console.error(`${label} failed after ${attempts} attempts:`, formatError(lastError));
    throw lastError;
}

const fetch = async (...args) => {
    if (!fetchInstance) {
        const module = await import("node-fetch");
        fetchInstance = module.default;
    }

    let [urlOrRequest, options = {}] = args;
    // logLabel/redactUrl/validateDestination only affect diagnostics and
    // destination checks, never the request payload itself.
    const { logLabel, redactUrl, validateDestination, ...requestOptionsBase } = options;
    const hasExplicitSignal = Boolean(requestOptionsBase.signal);
    const label = logLabel || (typeof urlOrRequest === "string" ? urlOrRequest : "request");
    const formatError = redactUrl && typeof urlOrRequest === "string"
        ? error => String(error?.message || error).split(urlOrRequest).join("<redacted>")
        : error => error?.message || error;

    return retry(async () => {
        const requestOptions = { ...requestOptionsBase };

        // add a fresh timeout for each attempt so one timeout doesn't cancel all retries.
        if (AbortSignal.timeout && !hasExplicitSignal) {
            requestOptions.signal = AbortSignal.timeout(10000);
        }

        const response = validateDestination && typeof urlOrRequest === "string"
            ? await fetchChecked(fetchInstance, urlOrRequest, requestOptions)
            : await fetchInstance(urlOrRequest, requestOptions);

        if (response.status >= 500 || response.status === 429) {
            throw new Error(`HTTP ${response.status}`);
        }

        return response;
    }, `fetch ${label}`, 3, formatError);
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

module.exports = { fetch, retry, truncateToParagraphs, assertJsonResponse, formatInlineCode, formatMarkdownLink, isPrivateAddress, assertPublicDestination, fetchChecked };
