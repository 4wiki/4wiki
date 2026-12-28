const { fetch } = require("../index.js");
const { getBotUserAgent } = require("../../../bot/name.js");
const {
    getPeriodRange,
    isTalkNamespaceId,
    isExcludedNamespaceId,
    normalizeNamespaceIds
} = require("./processContributions.js");

const MAX_CONTRIBUTION_PAGES = 20;
const MAX_RETRIEVAL_TIME_MS = 15_000;
const MAX_RETRIEVAL_BYTES = 4 * 1024 * 1024;

class RetrievalBudgetExceeded extends Error {
    constructor(limit) {
        super(`The heatmap retrieval reached its ${limit} limit.`);
        this.code = "HEATMAP_RETRIEVAL_BUDGET";
        this.limit = limit;
    }
}

function createRetrievalBudget({
    maxPages = MAX_CONTRIBUTION_PAGES,
    maxDurationMs = MAX_RETRIEVAL_TIME_MS,
    maxResponseBytes = MAX_RETRIEVAL_BYTES
} = {}) {
    return {
        startedAt: Date.now(),
        maxPages,
        maxDurationMs,
        maxResponseBytes,
        pages: 0,
        responseBytes: 0
    };
}

function remainingTime(budget) {
    return budget.maxDurationMs - (Date.now() - budget.startedAt);
}

function throwIfTimeExceeded(budget) {
    if (remainingTime(budget) <= 0) throw new RetrievalBudgetExceeded("time");
}

function convertTimedOutAbort(error, budget, signal) {
    if ((error.name === "AbortError" || error.code === "ABORT_ERR") &&
        (signal?.aborted || remainingTime(budget) <= 0)) {
        return new RetrievalBudgetExceeded("time");
    }
    return error;
}

async function readResponseBody(response, budget, signal) {
    const remainingBytes = budget.maxResponseBytes - budget.responseBytes;
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > remainingBytes) {
        response.body?.cancel?.()?.catch?.(() => {});
        response.body?.destroy?.();
        throw new RetrievalBudgetExceeded("response data");
    }

    if (!response.body || typeof response.body[Symbol.asyncIterator] !== "function") {
        let body;
        try {
            body = typeof response.json === "function"
                ? Buffer.from(JSON.stringify(await response.json()))
                : Buffer.from(await response.arrayBuffer());
        } catch (error) {
            throw convertTimedOutAbort(error, budget, signal);
        }
        const size = body.length;
        if (size > remainingBytes) throw new RetrievalBudgetExceeded("response data");
        budget.responseBytes += size;
        throwIfTimeExceeded(budget);
        return body;
    }

    const chunks = [];
    let size = 0;
    try {
        for await (const chunk of response.body) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += buffer.length;
            if (size > remainingBytes) {
                response.body.destroy?.();
                throw new RetrievalBudgetExceeded("response data");
            }
            chunks.push(buffer);
        }
    } catch (error) {
        throw convertTimedOutAbort(error, budget, signal);
    }
    budget.responseBytes += size;
    throwIfTimeExceeded(budget);
    return Buffer.concat(chunks);
}

async function requestApi(wikiConfig, params, label, budget) {
    if (!wikiConfig?.apiEndpoint) throw new Error("This wiki does not have a MediaWiki API endpoint.");
    const apiUrl = new URL(wikiConfig.apiEndpoint);
    for (const [key, value] of params) apiUrl.searchParams.set(key, value);
    const url = apiUrl.toString();
    throwIfTimeExceeded(budget);
    let response;
    const signal = AbortSignal.timeout(Math.max(1, remainingTime(budget)));
    try {
        response = await fetch(url, {
            headers: { "User-Agent": getBotUserAgent() },
            validateDestination: true,
            logLabel: label,
            signal
        });
    } catch (error) {
        if (remainingTime(budget) <= 0) throw new RetrievalBudgetExceeded("time");
        throw error;
    }
    const body = await readResponseBody(response, budget, signal);
    if (!response.ok) throw new Error(`The wiki API returned HTTP ${response.status}.`);
    const contentType = response.headers.get("content-type") || "";
    if (!/json/i.test(contentType)) {
        throw new Error(`The wiki API returned a non-JSON response (${contentType || "(no content type)"}).`);
    }
    let json;
    try {
        json = JSON.parse(body.toString("utf8"));
    } catch (error) {
        throw new Error(`The wiki returned invalid JSON: ${error.message}`);
    }
    if (json?.error) {
        const error = new Error(json.error.info || json.error.code || "The wiki API rejected the request.");
        error.code = String(json.error.code || "apierror");
        throw error;
    }
    return json;
}

async function resolveUsername(wikiConfig, username, budget = createRetrievalBudget()) {
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "users",
        ususers: username
    });
    const json = await requestApi(wikiConfig, params, "heatmapUsername", budget);
    const user = json.query?.users?.[0];
    if (!user || user.missing || !user.name) {
        const error = new Error("That wiki username was not found.");
        error.code = "USER_NOT_FOUND";
        throw error;
    }
    return user.name;
}

function getNamespaceMap(rawNamespaces) {
    const entries = Array.isArray(rawNamespaces) ? rawNamespaces : Object.values(rawNamespaces || {});
    return entries
        .filter(namespace => Number.isInteger(Number(namespace?.id)))
        .map(namespace => ({
            id: Number(namespace.id),
            name: String(namespace.name || namespace["*"] || namespace.canonical || (Number(namespace.id) === 0 ? "Main" : `Namespace ${namespace.id}`))
        }))
        .sort((left, right) => left.id - right.id)
        .filter(namespace => !isTalkNamespaceId(namespace.id) && !isExcludedNamespaceId(namespace.id));
}

async function fetchContributions(wikiConfig, username, {
    period = "30d",
    namespaceId = null,
    namespaceIds,
    maxHistory = 8000,
    now = new Date(),
    maxPages = MAX_CONTRIBUTION_PAGES,
    maxDurationMs = MAX_RETRIEVAL_TIME_MS,
    maxResponseBytes = MAX_RETRIEVAL_BYTES
} = {}) {
    const normalizedUsername = String(username || "").trim();
    if (!normalizedUsername) throw new Error("A wiki username is required.");
    if (!Number.isInteger(maxHistory) || maxHistory < 1) throw new RangeError("The contribution history limit is invalid.");
    if (!Number.isInteger(maxPages) || maxPages < 1 ||
        !Number.isInteger(maxDurationMs) || maxDurationMs < 1 ||
        !Number.isInteger(maxResponseBytes) || maxResponseBytes < 1) {
        throw new RangeError("The heatmap retrieval budget is invalid.");
    }

    const budget = createRetrievalBudget({ maxPages, maxDurationMs, maxResponseBytes });
    const canonicalUsername = await resolveUsername(wikiConfig, normalizedUsername, budget);
    const range = getPeriodRange(period, now);
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "usercontribs",
        ucuser: canonicalUsername,
        ucprop: "ids|title|timestamp",
        uclimit: "max",
        ucstart: range.end.toISOString(),
        meta: "siteinfo",
        siprop: "namespaces"
    });
    if (range.start) params.set("ucend", range.start.toISOString());
    const selectedNamespaceIds = normalizeNamespaceIds(namespaceIds, namespaceId);
    let namespaces = [];
    let truncated = false;
    let truncationReason = null;
    const contributions = [];
    const queryNamespaceIds = selectedNamespaceIds || [null];
    for (const selectedNamespaceId of queryNamespaceIds) {
        const queryParams = new URLSearchParams(params);
        if (selectedNamespaceId !== null) queryParams.set("ucnamespace", String(selectedNamespaceId));
        const namespaceContributions = [];
        const seenContinuations = new Set();
        let namespaceTruncated = false;
        let stopAllNamespaces = false;
        for (;;) {
            if (budget.pages >= budget.maxPages) {
                namespaceTruncated = true;
                truncated = true;
                truncationReason = "page_limit";
                stopAllNamespaces = true;
                break;
            }
            let json;
            try {
                json = await requestApi(wikiConfig, queryParams, "heatmapContributions", budget);
            } catch (error) {
                if (error.code !== "HEATMAP_RETRIEVAL_BUDGET") throw error;
                namespaceTruncated = true;
                truncated = true;
                truncationReason = error.limit === "time"
                    ? "time_limit"
                    : error.limit === "response data" ? "response_limit" : "page_limit";
                stopAllNamespaces = true;
                break;
            }
            budget.pages++;
            const batch = json.query?.usercontribs;
            if (!Array.isArray(batch)) throw new Error("The wiki returned an invalid contribution response.");
            if (namespaces.length === 0) namespaces = getNamespaceMap(json.query?.namespaces);
            for (const item of batch) {
                if (!item || typeof item.timestamp !== "string" || !Number.isInteger(Number(item.ns))) {
                    throw new Error("The wiki returned malformed contribution data.");
                }
                if (isTalkNamespaceId(item.ns) || isExcludedNamespaceId(item.ns)) continue;
                if (namespaceContributions.length >= maxHistory) {
                    namespaceTruncated = true;
                    break;
                }
                namespaceContributions.push({
                    revid: item.revid,
                    title: item.title,
                    timestamp: item.timestamp,
                    ns: Number(item.ns)
                });
            }
            if (namespaceTruncated || !json.continue || namespaceContributions.length >= maxHistory) {
                if (json.continue && namespaceContributions.length >= maxHistory) {
                    namespaceTruncated = true;
                    truncationReason = "history";
                }
                break;
            }

            const continuationKey = JSON.stringify(json.continue);
            if (seenContinuations.has(continuationKey)) {
                throw new Error("The wiki repeated a continuation token; the contribution history could not be completed.");
            }
            seenContinuations.add(continuationKey);
            for (const [key, value] of Object.entries(json.continue)) queryParams.set(key, String(value));
        }
        if (namespaceTruncated && !truncationReason) truncationReason = "history";
        truncated ||= namespaceTruncated;
        contributions.push(...namespaceContributions);
        if (stopAllNamespaces) break;
    }

    const uploadEvents = [];
    if (!selectedNamespaceIds || selectedNamespaceIds.includes(6)) {
        const uploadParams = new URLSearchParams({
            action: "query",
            format: "json",
            formatversion: "2",
            list: "logevents",
            letype: "upload",
            leuser: canonicalUsername,
            lenamespace: "6",
            leprop: "ids|title|type|user|timestamp",
            lelimit: "max",
            ledir: "older",
            lestart: range.end.toISOString()
        });
        if (range.start) uploadParams.set("leend", range.start.toISOString());
        const seenContinuations = new Set();
        let uploadPages = 0;
        for (;;) {
            if (uploadPages >= maxPages) {
                truncated = true;
                truncationReason ||= "page_limit";
                break;
            }
            let json;
            try {
                json = await requestApi(wikiConfig, uploadParams, "heatmapUploads", budget);
            } catch (error) {
                if (error.code !== "HEATMAP_RETRIEVAL_BUDGET") throw error;
                truncated = true;
                truncationReason = error.limit === "time"
                    ? "time_limit"
                    : error.limit === "response data" ? "response_limit" : "page_limit";
                break;
            }
            uploadPages++;
            const batch = json.query?.logevents;
            if (!Array.isArray(batch)) throw new Error("The wiki returned an invalid upload log response.");
            for (const item of batch) {
                const logid = Number(item?.logid);
                if (!item || !Number.isInteger(logid) || logid < 1 ||
                    typeof item.title !== "string" || typeof item.timestamp !== "string" ||
                    Number(item.ns) !== 6) {
                    throw new Error("The wiki returned malformed upload log data.");
                }
                if (uploadEvents.length >= maxHistory) {
                    truncated = true;
                    truncationReason ||= "history";
                    break;
                }
                uploadEvents.push({
                    logid,
                    title: item.title,
                    timestamp: item.timestamp,
                    ns: 6,
                    type: "upload"
                });
            }
            if (!json.continue || uploadEvents.length >= maxHistory) {
                if (json.continue && uploadEvents.length >= maxHistory) {
                    truncated = true;
                    truncationReason ||= "history";
                }
                break;
            }
            const continuationKey = JSON.stringify(json.continue);
            if (seenContinuations.has(continuationKey)) {
                throw new Error("The wiki repeated a continuation token; the upload history could not be completed.");
            }
            seenContinuations.add(continuationKey);
            for (const [key, value] of Object.entries(json.continue)) uploadParams.set(key, String(value));
        }
    }

    const uniqueContributions = [...new Map([...contributions, ...uploadEvents].map(item => [
        item.revid !== undefined
            ? `revision:${item.revid}`
            : item.logid !== undefined
                ? `upload:${item.logid}`
                : `${item.ns}:${item.timestamp}:${item.title}`,
        item
    ])).values()]
        .sort((left, right) => right.timestamp.localeCompare(left.timestamp));
    if (uniqueContributions.length > maxHistory) {
        truncated = true;
        truncationReason ||= "history";
    }

    return {
        username: canonicalUsername,
        contributions: uniqueContributions.slice(0, maxHistory),
        namespaces,
        truncated,
        truncationReason,
        maxHistory,
        period: range
    };
}

module.exports = {
    fetchContributions,
    resolveUsername,
    getNamespaceMap,
    MAX_CONTRIBUTION_PAGES,
    MAX_RETRIEVAL_TIME_MS,
    MAX_RETRIEVAL_BYTES
};
