const { fetchContributions } = require("./fetchContributions.js");
const {
    getPeriodRange,
    processContributions,
    utcDateKey,
    addUtcDays,
    normalizeNamespaceIds
} = require("./processContributions.js");

const cache = new Map();
const inFlight = new Map();
const MAX_CACHE_ENTRIES = 20;

function cacheTtl(period) {
    if (period === "all") return 6 * 60 * 60 * 1000;
    if (period === "6m" || period === "1y") return 60 * 60 * 1000;
    return 5 * 60 * 1000;
}

function pruneCache(now = Date.now()) {
    for (const [key, entry] of cache) {
        if (now >= entry.expiresAt) cache.delete(key);
    }
}

function makeCacheKey(wikiConfig, username, period, namespaceIds, maxHistory, now, guildId = "") {
    const range = getPeriodRange(period, now);
    const selectedNamespaceIds = normalizeNamespaceIds(namespaceIds);
    return [
        String(guildId),
        String(wikiConfig?.apiEndpoint || "").toLowerCase(),
        String(username || "").trim().toLowerCase(),
        period,
        range.startDate || "all",
        range.endDate,
        selectedNamespaceIds ? selectedNamespaceIds.join(",") : "all-namespaces",
        String(maxHistory)
    ].join("\u001f");
}

async function getHeatmapData(wikiConfig, username, {
    period = "30d",
    namespaceId = null,
    namespaceIds,
    maxHistory = 5000,
    guildId = "",
    now = new Date()
} = {}) {
    const selectedNamespaceIds = normalizeNamespaceIds(namespaceIds, namespaceId);
    const key = makeCacheKey(wikiConfig, username, period, selectedNamespaceIds, maxHistory, now, guildId);
    pruneCache();
    const cached = cache.get(key);
    if (cached) {
        cache.delete(key);
        cache.set(key, cached);
        return cached.value;
    }
    if (inFlight.has(key)) return inFlight.get(key);

    const operation = (async () => {
        const fetched = await fetchContributions(wikiConfig, username, {
            period,
            namespaceIds: selectedNamespaceIds,
            maxHistory,
            now
        });
        const periodRange = getPeriodRange(period, now);
        const oldestContribution = fetched.contributions
            .map(contribution => utcDateKey(contribution.timestamp))
            .filter(Boolean)
            .sort()[0];
        const startDate = periodRange.startDate || oldestContribution || utcDateKey(addUtcDays(now, -29));
        const stats = processContributions(fetched.contributions, {
            startDate,
            endDate: periodRange.endDate,
            namespaceIds: selectedNamespaceIds
        });
        const value = {
            ...fetched,
            stats,
            startDate,
            endDate: periodRange.endDate,
            period: periodRange
        };
        cache.set(key, { value, expiresAt: Date.now() + cacheTtl(period) });
        while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
        return value;
    })();

    inFlight.set(key, operation);
    try {
        return await operation;
    } finally {
        inFlight.delete(key);
    }
}

function clearHeatmapCache() {
    cache.clear();
    inFlight.clear();
}

module.exports = { getHeatmapData, clearHeatmapCache, makeCacheKey, MAX_CACHE_ENTRIES };
