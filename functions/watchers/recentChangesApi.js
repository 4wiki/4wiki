const { fetch } = require("../utils/index.js");
const { getBotUserAgent } = require("../../bot/name.js");

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_PAGE_LIMIT = 500;
const RECENT_CHANGE_PROPERTIES = "title|ids|timestamp|user|comment|flags|loginfo|tags";
const RECENT_CHANGE_TYPES = "edit|new|log|categorize|external";

function normalizeApiEndpoint(rawUrl) {
    let url;
    try {
        const value = String(rawUrl || "").trim();
        url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    } catch {
        throw new Error("Enter a valid wiki URL or MediaWiki api.php URL.");
    }

    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error("Wiki URLs must use HTTP or HTTPS and cannot include credentials.");
    }
    if (url.search || url.hash) {
        url.search = "";
        url.hash = "";
    }

    return url;
}

function apiCandidates(rawUrl) {
    const url = normalizeApiEndpoint(rawUrl);
    const pathname = url.pathname.replace(/\/+$/, "");
    if (/\/api\.php$/i.test(pathname)) {
        return [url.href];
    }

    const basePath = pathname.replace(/\/(?:index\.php|wiki)$/i, "");
    const candidates = [
        `${url.origin}${basePath}/w/api.php`,
        `${url.origin}${basePath}/api.php`,
        `${url.origin}/w/api.php`,
        `${url.origin}/api.php`
    ];
    return [...new Set(candidates)];
}

async function readJsonResponse(response) {
    if (!response.ok) {
        throw new Error(`MediaWiki returned HTTP ${response.status}.`);
    }
    let text;
    if (response.body && response.body[Symbol.asyncIterator]) {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of response.body) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            bytes += buffer.length;
            if (bytes > MAX_RESPONSE_BYTES) {
                response.body.destroy?.();
                throw new Error("The MediaWiki response was too large.");
            }
            chunks.push(buffer);
        }
        text = Buffer.concat(chunks).toString("utf8");
    } else {
        text = await response.text();
        if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
            throw new Error("The MediaWiki response was too large.");
        }
    }

    let json;
    try {
        json = JSON.parse(text);
    } catch {
        throw new Error("The wiki did not return valid MediaWiki API JSON.");
    }
    if (json?.error) {
        const info = String(json.error.info || json.error.code || "API request failed").slice(0, 180);
        throw new Error(`MediaWiki API error: ${info}`);
    }
    return json;
}

async function requestApi(apiEndpoint, params, request = fetch) {
    const url = new URL(apiEndpoint);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const response = await request(url.href, {
        headers: { "User-Agent": getBotUserAgent() },
        validateDestination: true,
        logLabel: "recentChangesApi"
    });
    return readJsonResponse(response);
}

function getArticlePath(apiEndpoint, general) {
    const origin = new URL(apiEndpoint).origin;
    const articlePath = String(general?.articlepath || "/wiki/$1");
    try {
        const url = new URL(articlePath, `${origin}/`);
        if (["http:", "https:"].includes(url.protocol) && url.origin === origin) {
            return url.href;
        }
    } catch {
    }
    return `${origin}/wiki/$1`;
}

async function validateWiki(rawUrl, request = fetch) {
    const candidates = apiCandidates(rawUrl);
    let lastError = null;

    for (const apiEndpoint of candidates) {
        try {
            const json = await requestApi(apiEndpoint, {
                action: "query",
                meta: "siteinfo",
                siprop: "general",
                list: "recentchanges",
                rcprop: "title|ids|timestamp|user|comment|flags|loginfo|tags",
                rctype: RECENT_CHANGE_TYPES,
                rcdir: "older",
                rclimit: 1,
                format: "json"
            }, request);
            const recentchanges = json.query?.recentchanges;
            const general = json.query?.general;
            if (!Array.isArray(recentchanges) || !general || typeof general !== "object") {
                throw new Error("This installation does not expose MediaWiki Recent Changes.");
            }

            const latest = recentchanges[0];
            const rcid = Number(latest?.rcid);
            const timestamp = typeof latest?.timestamp === "string" &&
                Number.isFinite(Date.parse(latest.timestamp))
                ? latest.timestamp
                : new Date().toISOString();
            return {
                apiEndpoint,
                baseUrl: new URL(apiEndpoint).origin,
                articlePath: getArticlePath(apiEndpoint, general),
                wikiName: String(general.sitename || new URL(apiEndpoint).hostname).slice(0, 120),
                baseline: {
                    rcid: Number.isSafeInteger(rcid) && rcid > 0 ? rcid : 0,
                    timestamp
                }
            };
        } catch (error) {
            lastError = error;
            if (/\/api\.php$/i.test(new URL(apiEndpoint).pathname) &&
                candidates.length === 1) {
                break;
            }
        }
    }

    if (lastError?.message?.startsWith("Refusing to fetch")) {
        throw new Error("That wiki URL is not publicly reachable.");
    }
    if (/^(MediaWiki API error:|This installation|Unexpected MediaWiki response|The wiki did not return valid MediaWiki API JSON)/.test(lastError?.message || "")) {
        throw lastError;
    }
    throw new Error("Could not reach a MediaWiki Recent Changes API at that URL.");
}

function buildRecentChangesParams(startTimestamp, continuation = null, limit = DEFAULT_PAGE_LIMIT) {
    const params = {
        action: "query",
        list: "recentchanges",
        format: "json",
        rcprop: RECENT_CHANGE_PROPERTIES,
        rctype: RECENT_CHANGE_TYPES,
        rcdir: "newer",
        rclimit: limit
    };
    if (startTimestamp) params.rcstart = startTimestamp;
    if (continuation && typeof continuation === "object") Object.assign(params, continuation);
    return params;
}

async function getRecentChanges(apiEndpoint, startTimestamp, {
    request = fetch,
    maxPages = 5,
    limit = DEFAULT_PAGE_LIMIT
} = {}) {
    const changes = [];
    let continuation = null;
    let pages = 0;
    const seenContinuations = new Set();

    do {
        const json = await requestApi(
            apiEndpoint,
            buildRecentChangesParams(startTimestamp, continuation, limit),
            request
        );
        if (!Array.isArray(json.query?.recentchanges)) {
            throw new Error("Unexpected MediaWiki response (no recentchanges list).");
        }
        changes.push(...json.query.recentchanges);
        const nextContinuation = json.continue && typeof json.continue === "object"
            ? json.continue
            : null;
        if (nextContinuation) {
            const token = nextContinuation.rccontinue;
            if (typeof token !== "string" || token.length === 0 || seenContinuations.has(token)) {
                throw new Error("MediaWiki returned invalid Recent Changes continuation data.");
            }
            seenContinuations.add(token);
        }
        continuation = nextContinuation;
        pages++;
    } while (continuation && pages < maxPages);

    return { changes, hasMore: Boolean(continuation) };
}

module.exports = {
    DEFAULT_PAGE_LIMIT,
    RECENT_CHANGE_PROPERTIES,
    RECENT_CHANGE_TYPES,
    normalizeApiEndpoint,
    apiCandidates,
    readJsonResponse,
    requestApi,
    validateWiki,
    buildRecentChangesParams,
    getRecentChanges
};
