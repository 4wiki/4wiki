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
const MAX_CONCURRENT_QUERIES = 4;
const ALL_TIME_WINDOW_COUNT = 4;
const EARLIEST_MEDIAWIKI_TIMESTAMP = new Date("0001-01-01T00:00:00.000Z");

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
        pagesInFlight: 0,
        uploadPages: 0,
        uploadPagesInFlight: 0,
        responseBytes: 0,
        stopReason: null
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
        if (size > budget.maxResponseBytes - budget.responseBytes) {
            throw new RetrievalBudgetExceeded("response data");
        }
        budget.responseBytes += size;
        throwIfTimeExceeded(budget);
        return body;
    }

    const chunks = [];
    try {
        for await (const chunk of response.body) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (buffer.length > budget.maxResponseBytes - budget.responseBytes) {
                response.body.destroy?.();
                throw new RetrievalBudgetExceeded("response data");
            }
            budget.responseBytes += buffer.length;
            chunks.push(buffer);
        }
    } catch (error) {
        throw convertTimedOutAbort(error, budget, signal);
    }
    throwIfTimeExceeded(budget);
    return Buffer.concat(chunks);
}

function reservePage(budget, pageType = "pages") {
    const inFlightType = `${pageType}InFlight`;
    if (budget[pageType] + budget[inFlightType] >= budget.maxPages) return false;
    budget[inFlightType]++;
    return true;
}

function finishPage(budget, succeeded, pageType = "pages") {
    const inFlightType = `${pageType}InFlight`;
    budget[inFlightType]--;
    if (succeeded) budget[pageType]++;
}

function getTimeWindows(range, earliestTimestamp = null) {
    if (range.start) return [{ start: range.start, end: range.end }];
    if (!earliestTimestamp) return [];

    const earliest = new Date(earliestTimestamp);
    if (!Number.isFinite(earliest.getTime())) throw new Error("The wiki returned an invalid activity timestamp.");
    if (earliest > range.end) throw new Error("The wiki returned activity after the requested end date.");
    const duration = range.end.getTime() - earliest.getTime();
    if (duration <= 1000) return [{ start: earliest, end: range.end }];

    return Array.from({ length: ALL_TIME_WINDOW_COUNT }, (_, index) => {
        const end = new Date(range.end.getTime() - Math.floor(duration * index / ALL_TIME_WINDOW_COUNT));
        const start = new Date(range.end.getTime() - Math.floor(duration * (index + 1) / ALL_TIME_WINDOW_COUNT));
        if (index < ALL_TIME_WINDOW_COUNT - 1) start.setTime(start.getTime() - 1000);
        if (index > 0) end.setTime(end.getTime() + 1000);
        return { start, end };
    });
}

async function runConcurrent(items, callback) {
    let nextIndex = 0;
    let firstError = null;
    const results = new Array(items.length);
    const workerCount = Math.min(MAX_CONCURRENT_QUERIES, items.length);
    const workers = Array.from({ length: workerCount }, async () => {
        while (!firstError && nextIndex < items.length) {
            const index = nextIndex++;
            try {
                results[index] = await callback(items[index], () => Boolean(firstError));
            } catch (error) {
                firstError ||= error;
            }
        }
    });
    await Promise.all(workers);
    if (firstError) throw firstError;
    return results;
}

async function probeContributionHistory(wikiConfig, username, end, budget) {
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "usercontribs",
        ucuser: username,
        ucprop: "ids|title|timestamp",
        uclimit: "100",
        ucdir: "older",
        ucstart: end.toISOString(),
        meta: "siteinfo",
        siprop: "namespaces"
    });
    const json = await requestApi(wikiConfig, params, "heatmapHistoryBounds", budget);
    if (!Array.isArray(json.query?.usercontribs)) {
        throw new Error("The wiki returned an invalid contribution response.");
    }
    const rawContributions = json.query.usercontribs;
    return {
        hasMore: Boolean(json.continue),
        contributions: rawContributions.map(item => {
            if (!item || typeof item.timestamp !== "string" || !Number.isInteger(Number(item.ns))) {
                throw new Error("The wiki returned malformed contribution data.");
            }
            if (isTalkNamespaceId(item.ns) || isExcludedNamespaceId(item.ns)) return null;
            return {
                revid: item.revid,
                title: item.title,
                timestamp: item.timestamp,
                ns: Number(item.ns)
            };
        }).filter(Boolean),
        namespaces: getNamespaceMap(json.query?.namespaces)
    };
}

async function probeUploadHistory(wikiConfig, username, end, budget) {
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "logevents",
        letype: "upload",
        leuser: username,
        lenamespace: "6",
        leprop: "ids|title|type|user|timestamp",
        lelimit: "100",
        ledir: "older",
        lestart: end.toISOString()
    });
    const json = await requestApi(wikiConfig, params, "heatmapUploadHistoryBounds", budget);
    if (!Array.isArray(json.query?.logevents)) {
        throw new Error("The wiki returned an invalid upload log response.");
    }
    const rawEvents = json.query.logevents;
    return {
        hasMore: Boolean(json.continue),
        events: rawEvents.map(item => {
            const logid = Number(item?.logid);
            if (!item || !Number.isInteger(logid) || logid < 1 ||
                typeof item.title !== "string" || typeof item.timestamp !== "string" ||
                Number(item.ns) !== 6) {
                throw new Error("The wiki returned malformed upload log data.");
            }
            return {
                logid,
                title: item.title,
                timestamp: item.timestamp,
                ns: 6,
                type: "upload"
            };
        })
    };
}

async function findOldestContributionTimestamp(wikiConfig, username, end, budget) {
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "usercontribs",
        ucuser: username,
        ucprop: "timestamp",
        uclimit: "1",
        ucdir: "newer",
        ucstart: EARLIEST_MEDIAWIKI_TIMESTAMP.toISOString(),
        ucend: end.toISOString()
    });
    const json = await requestApi(wikiConfig, params, "heatmapHistoryBounds", budget);
    if (!Array.isArray(json.query?.usercontribs)) {
        throw new Error("The wiki returned an invalid contribution response.");
    }
    const timestamp = json.query.usercontribs[0]?.timestamp || null;
    if (timestamp !== null && (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp)))) {
        throw new Error("The wiki returned malformed contribution data.");
    }
    return timestamp;
}

async function findOldestUploadTimestamp(wikiConfig, username, end, budget) {
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "logevents",
        letype: "upload",
        leuser: username,
        lenamespace: "6",
        leprop: "timestamp",
        lelimit: "1",
        ledir: "newer",
        lestart: EARLIEST_MEDIAWIKI_TIMESTAMP.toISOString(),
        leend: end.toISOString()
    });
    const json = await requestApi(wikiConfig, params, "heatmapUploadHistoryBounds", budget);
    if (!Array.isArray(json.query?.logevents)) {
        throw new Error("The wiki returned an invalid upload log response.");
    }
    const timestamp = json.query.logevents[0]?.timestamp || null;
    if (timestamp !== null && (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp)))) {
        throw new Error("The wiki returned malformed upload log data.");
    }
    return timestamp;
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
        if (signal.aborted || remainingTime(budget) <= 0) throw new RetrievalBudgetExceeded("time");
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
    const markTruncated = reason => {
        truncated = true;
        if (reason === "time_limit") truncationReason = reason;
        else truncationReason ||= reason;
        if (reason === "time_limit" || reason === "response_limit") budget.stopReason = reason;
    };
    const contributions = [];
    const uploadEvents = [];
    let contributionWindows = getTimeWindows(range);
    let uploadWindows = getTimeWindows(range);
    if (!range.start) {
        const discoveryTasks = [
            probeContributionHistory(wikiConfig, canonicalUsername, range.end, budget)
        ];
        if (!selectedNamespaceIds || selectedNamespaceIds.includes(6)) {
            discoveryTasks.push(probeUploadHistory(wikiConfig, canonicalUsername, range.end, budget));
        }
        const discoveryResults = await Promise.allSettled(discoveryTasks);
        const probeResults = discoveryResults.map(result => {
            if (result.status === "fulfilled") return result.value;
            const error = result.reason;
            if (error.code !== "HEATMAP_RETRIEVAL_BUDGET") throw error;
            markTruncated(error.limit === "time"
                ? "time_limit"
                : error.limit === "response data" ? "response_limit" : "page_limit");
            return null;
        });
        const contributionProbe = probeResults[0];
        const uploadProbe = discoveryTasks.length > 1 ? probeResults[1] : null;
        const oldestTasks = [];
        const oldestTaskKinds = [];
        if (!budget.stopReason && contributionProbe?.hasMore) {
            oldestTasks.push(findOldestContributionTimestamp(wikiConfig, canonicalUsername, range.end, budget));
            oldestTaskKinds.push("contributions");
        }
        if (!budget.stopReason && uploadProbe?.hasMore) {
            oldestTasks.push(findOldestUploadTimestamp(wikiConfig, canonicalUsername, range.end, budget));
            oldestTaskKinds.push("uploads");
        }
        const oldestResults = await Promise.allSettled(oldestTasks);
        const oldestTimestamps = {};
        oldestResults.forEach((result, index) => {
            if (result.status === "fulfilled") {
                oldestTimestamps[oldestTaskKinds[index]] = result.value;
                return;
            }
            const error = result.reason;
            if (error.code !== "HEATMAP_RETRIEVAL_BUDGET") throw error;
            markTruncated(error.limit === "time"
                ? "time_limit"
                : error.limit === "response data" ? "response_limit" : "page_limit");
        });
        if (contributionProbe) {
            namespaces = contributionProbe.namespaces;
            contributions.push(...contributionProbe.contributions.filter(contribution =>
                !selectedNamespaceIds || selectedNamespaceIds.includes(contribution.ns)
            ));
            if (contributionProbe.hasMore) {
                contributionWindows = !budget.stopReason && oldestTimestamps.contributions
                    ? getTimeWindows(range, oldestTimestamps.contributions)
                    : [];
                if (!contributionWindows.length) markTruncated(budget.stopReason || "page_limit");
            }
        } else {
            contributionWindows = [];
        }
        if (uploadProbe) {
            uploadEvents.push(...uploadProbe.events);
            if (uploadProbe.hasMore) {
                uploadWindows = !budget.stopReason && oldestTimestamps.uploads
                    ? getTimeWindows(range, oldestTimestamps.uploads)
                    : [];
                if (!uploadWindows.length) markTruncated(budget.stopReason || "page_limit");
            }
        } else {
            uploadWindows = [];
        }
    }
    const queryNamespaceIds = selectedNamespaceIds || [null];
    const contributionJobs = contributionWindows.flatMap(window =>
        queryNamespaceIds.map(selectedNamespaceId => ({ window, selectedNamespaceId })));
    const contributionResults = await runConcurrent(contributionJobs, async ({ window, selectedNamespaceId }, shouldStop) => {
        const queryParams = new URLSearchParams(params);
        queryParams.set("ucdir", "older");
        queryParams.set("ucstart", window.end.toISOString());
        queryParams.set("ucend", window.start.toISOString());
        if (selectedNamespaceId !== null) queryParams.set("ucnamespace", String(selectedNamespaceId));
        const namespaceContributions = [];
        const seenContinuations = new Set();
        for (;;) {
            if (budget.stopReason || shouldStop()) break;
            if (!reservePage(budget)) {
                markTruncated("page_limit");
                break;
            }
            let json;
            try {
                json = await requestApi(wikiConfig, queryParams, "heatmapContributions", budget);
            } catch (error) {
                finishPage(budget, false);
                if (error.code !== "HEATMAP_RETRIEVAL_BUDGET") throw error;
                markTruncated(error.limit === "time"
                    ? "time_limit"
                    : error.limit === "response data" ? "response_limit" : "page_limit");
                break;
            }
            finishPage(budget, true);
            const batch = json.query?.usercontribs;
            if (!Array.isArray(batch)) throw new Error("The wiki returned an invalid contribution response.");
            if (namespaces.length === 0) namespaces = getNamespaceMap(json.query?.namespaces);
            for (const item of batch) {
                if (!item || typeof item.timestamp !== "string" || !Number.isInteger(Number(item.ns))) {
                    throw new Error("The wiki returned malformed contribution data.");
                }
                if (isTalkNamespaceId(item.ns) || isExcludedNamespaceId(item.ns)) continue;
                if (namespaceContributions.length >= maxHistory) {
                    markTruncated("history");
                    break;
                }
                namespaceContributions.push({
                    revid: item.revid,
                    title: item.title,
                    timestamp: item.timestamp,
                    ns: Number(item.ns)
                });
            }
            if (!json.continue || namespaceContributions.length >= maxHistory) {
                if (json.continue && namespaceContributions.length >= maxHistory) {
                    markTruncated("history");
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
        return namespaceContributions;
    });
    contributions.push(...contributionResults.flat());

    if (!selectedNamespaceIds || selectedNamespaceIds.includes(6)) {
        const uploadResults = await runConcurrent(uploadWindows, async (window, shouldStop) => {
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
                lestart: window.end.toISOString(),
                leend: window.start.toISOString()
            });
            const windowUploads = [];
            const seenContinuations = new Set();
            for (;;) {
                if (budget.stopReason || shouldStop()) break;
                if (!reservePage(budget, "uploadPages")) {
                    markTruncated("page_limit");
                    break;
                }
                let json;
                try {
                    json = await requestApi(wikiConfig, uploadParams, "heatmapUploads", budget);
                } catch (error) {
                    finishPage(budget, false, "uploadPages");
                    if (error.code !== "HEATMAP_RETRIEVAL_BUDGET") throw error;
                    markTruncated(error.limit === "time"
                        ? "time_limit"
                        : error.limit === "response data" ? "response_limit" : "page_limit");
                    break;
                }
                finishPage(budget, true, "uploadPages");
                const batch = json.query?.logevents;
                if (!Array.isArray(batch)) throw new Error("The wiki returned an invalid upload log response.");
                for (const item of batch) {
                    const logid = Number(item?.logid);
                    if (!item || !Number.isInteger(logid) || logid < 1 ||
                        typeof item.title !== "string" || typeof item.timestamp !== "string" ||
                        Number(item.ns) !== 6) {
                        throw new Error("The wiki returned malformed upload log data.");
                    }
                    if (windowUploads.length >= maxHistory) {
                        markTruncated("history");
                        break;
                    }
                    windowUploads.push({
                        logid,
                        title: item.title,
                        timestamp: item.timestamp,
                        ns: 6,
                        type: "upload"
                    });
                }
                if (!json.continue || windowUploads.length >= maxHistory) {
                    if (json.continue && windowUploads.length >= maxHistory) markTruncated("history");
                    break;
                }
                const continuationKey = JSON.stringify(json.continue);
                if (seenContinuations.has(continuationKey)) {
                    throw new Error("The wiki repeated a continuation token; the upload history could not be completed.");
                }
                seenContinuations.add(continuationKey);
                for (const [key, value] of Object.entries(json.continue)) uploadParams.set(key, String(value));
            }
            return windowUploads;
        });
        uploadEvents.push(...uploadResults.flat());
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
