const { fetch, assertJsonResponse } = require("../utils/index.js");
const { getBotUserAgent } = require("../../bot/name.js");
const { getPeriodRange, isTalkNamespaceId } = require("./processContributions.js");

async function requestApi(wikiConfig, params, label) {
    if (!wikiConfig?.apiEndpoint) throw new Error("This wiki does not have a MediaWiki API endpoint.");
    const url = `${wikiConfig.apiEndpoint}?${params.toString()}`;
    const response = await fetch(url, {
        headers: { "User-Agent": getBotUserAgent() },
        validateDestination: true,
        logLabel: label
    });
    if (!response.ok) throw new Error(`The wiki API returned HTTP ${response.status}.`);
    await assertJsonResponse(response);
    const json = await response.json();
    if (json?.error) {
        const error = new Error(json.error.info || json.error.code || "The wiki API rejected the request.");
        error.code = String(json.error.code || "apierror");
        throw error;
    }
    return json;
}

async function resolveUsername(wikiConfig, username) {
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "users",
        ususers: username
    });
    const json = await requestApi(wikiConfig, params, "heatmapUsername");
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
        .filter(namespace => !isTalkNamespaceId(namespace.id));
}

async function fetchContributions(wikiConfig, username, {
    period = "30d",
    namespaceId = null,
    maxHistory = 5000,
    now = new Date()
} = {}) {
    const normalizedUsername = String(username || "").trim();
    if (!normalizedUsername) throw new Error("A wiki username is required.");
    if (!Number.isInteger(maxHistory) || maxHistory < 1) throw new RangeError("The contribution history limit is invalid.");

    const canonicalUsername = await resolveUsername(wikiConfig, normalizedUsername);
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
    if (namespaceId !== null) params.set("ucnamespace", String(namespaceId));

    const contributions = [];
    const seenContinuations = new Set();
    let namespaces = [];
    let truncated = false;
    for (;;) {
        const json = await requestApi(wikiConfig, params, "heatmapContributions");
        const batch = json.query?.usercontribs;
        if (!Array.isArray(batch)) throw new Error("The wiki returned an invalid contribution response.");
        if (namespaces.length === 0) namespaces = getNamespaceMap(json.query?.namespaces);
        for (const item of batch) {
            if (!item || typeof item.timestamp !== "string" || !Number.isInteger(Number(item.ns))) {
                throw new Error("The wiki returned malformed contribution data.");
            }
            if (isTalkNamespaceId(item.ns)) continue;
            if (contributions.length >= maxHistory) {
                truncated = true;
                break;
            }
            contributions.push({
                revid: item.revid,
                title: item.title,
                timestamp: item.timestamp,
                ns: Number(item.ns)
            });
        }
        if (truncated || !json.continue || contributions.length >= maxHistory) {
            if (json.continue && contributions.length >= maxHistory) truncated = true;
            break;
        }

        const continuationKey = JSON.stringify(json.continue);
        if (seenContinuations.has(continuationKey)) {
            throw new Error("The wiki repeated a continuation token; the contribution history could not be completed.");
        }
        seenContinuations.add(continuationKey);
        for (const [key, value] of Object.entries(json.continue)) params.set(key, String(value));
    }

    return {
        username: canonicalUsername,
        contributions,
        namespaces,
        truncated,
        maxHistory,
        period: range
    };
}

module.exports = { fetchContributions, resolveUsername, getNamespaceMap };
