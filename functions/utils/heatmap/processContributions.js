const PERIODS = Object.freeze({
    "30d": { label: "30 days", days: 30 },
    "90d": { label: "90 days", days: 90 },
    "6m": { label: "6 months", months: 6 },
    "1y": { label: "1 year", days: 365 },
    all: { label: "All time" }
});

function utcDateKey(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return null;
    return date.toISOString().slice(0, 10);
}

function addUtcDays(date, days) {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

function subtractUtcMonths(date, months) {
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() - months;
    const targetYear = year + Math.floor(month / 12);
    const targetMonth = (month % 12 + 12) % 12;
    const day = Math.min(date.getUTCDate(), new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate());
    return new Date(Date.UTC(targetYear, targetMonth, day));
}

function getPeriodRange(period, now = new Date()) {
    const definition = PERIODS[period];
    if (!definition) throw new RangeError(`Unsupported heatmap period: ${period}`);
    const end = new Date(now);
    if (!Number.isFinite(end.getTime())) throw new TypeError("Heatmap period time must be a valid date.");

    const endDate = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
    let start;
    if (definition.months) {
        start = subtractUtcMonths(endDate, definition.months);
    } else if (definition.days) {
        start = addUtcDays(endDate, -(definition.days - 1));
    } else {
        start = null;
    }

    return {
        start: start ? new Date(start.getTime()) : null,
        end,
        startDate: start ? utcDateKey(start) : null,
        endDate: utcDateKey(endDate),
        label: definition.label,
        period
    };
}

function isTalkNamespaceId(namespaceId) {
    const id = Number(namespaceId);
    return Number.isInteger(id) && id > 0 && id % 2 !== 0;
}

function isExcludedNamespaceId(namespaceId) {
    const id = Number(namespaceId);
    return id === -1 || id === -2;
}

function normalizeNamespaceIds(namespaceIds, namespaceId = null) {
    const source = namespaceIds === undefined
        ? (namespaceId === null ? null : [namespaceId])
        : namespaceIds;
    if (source === null) return null;
    const values = Array.isArray(source) ? source : [source];
    const ids = [...new Set(values.map(value => {
        const id = Number(value);
        if (!Number.isInteger(id) || isExcludedNamespaceId(id)) {
            throw new RangeError(`Unsupported heatmap namespace: ${value}`);
        }
        return id;
    }))].sort((left, right) => left - right);
    return ids.length ? ids : null;
}

function processContributions(contributions, {
    startDate = null,
    endDate = utcDateKey(new Date()),
    namespaceId = null,
    namespaceIds
} = {}) {
    const selectedNamespaceIds = normalizeNamespaceIds(namespaceIds, namespaceId);
    const daily = Object.create(null);
    for (const contribution of contributions || []) {
        if (isTalkNamespaceId(contribution.ns) || isExcludedNamespaceId(contribution.ns)) continue;
        if (selectedNamespaceIds && !selectedNamespaceIds.includes(Number(contribution.ns))) continue;
        const date = utcDateKey(contribution.timestamp);
        if (!date || (startDate && date < startDate) || (endDate && date > endDate)) continue;
        daily[date] = (daily[date] || 0) + 1;
    }

    let total = 0;
    let highestDay = 0;
    const activeDays = Object.keys(daily).length;
    for (const count of Object.values(daily)) {
        total += count;
        if (count > highestDay) highestDay = count;
    }
    return {
        daily,
        total,
        activeDays,
        averagePerActiveDay: activeDays ? total / activeDays : 0,
        highestDay,
        startDate,
        endDate
    };
}

function getGridRange(stats, period, now = new Date()) {
    const range = getPeriodRange(period, now);
    if (range.startDate) return { startDate: range.startDate, endDate: range.endDate };
    const firstContribution = Object.keys(stats.daily).sort()[0];
    const startDate = firstContribution || utcDateKey(addUtcDays(new Date(now), -29));
    return { startDate, endDate: range.endDate };
}

module.exports = {
    PERIODS,
    utcDateKey,
    addUtcDays,
    getPeriodRange,
    isTalkNamespaceId,
    isExcludedNamespaceId,
    normalizeNamespaceIds,
    processContributions,
    getGridRange
};
