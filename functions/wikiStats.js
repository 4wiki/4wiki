const { TextDisplayBuilder } = require("discord.js");
const { fetch, assertJsonResponse } = require("./utils/index.js");
const { getBotUserAgent } = require("../bot/name.js");
const { newContainer } = require("./container.js");

async function requestWikiApi(wikiConfig, params, label) {
    const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
        headers: { "User-Agent": getBotUserAgent() },
        signal: AbortSignal.timeout(5000),
        validateDestination: true,
        logLabel: label
    });
    if (!response.ok) throw new Error(`Wiki API returned HTTP ${response.status}.`);
    await assertJsonResponse(response);
    const json = await response.json();
    if (json.error) {
        throw new Error(json.error.info || json.error.code || "The wiki API rejected the request.");
    }
    return json;
}

async function getWikiStats(wikiConfig) {
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        meta: "siteinfo",
        siprop: "general|statistics"
    });
    const json = await requestWikiApi(wikiConfig, params, "getWikiStats");
    const general = json.query?.general;
    const statistics = json.query?.statistics;
    if (!general || !statistics) throw new Error("The wiki did not provide site statistics.");

    let createdAt = null;
    if (general.mainpage) {
        const revisionParams = new URLSearchParams({
            action: "query",
            format: "json",
            formatversion: "2",
            prop: "revisions",
            titles: general.mainpage,
            rvprop: "timestamp",
            rvdir: "newer",
            rvlimit: "1"
        });
        try {
            const revisions = await requestWikiApi(wikiConfig, revisionParams, "getWikiCreationDate");
            const timestamp = revisions.query?.pages?.[0]?.revisions?.[0]?.timestamp;
            const parsed = Date.parse(timestamp);
            if (Number.isFinite(parsed)) createdAt = Math.floor(parsed / 1000);
        } catch (error) {
            console.warn("Failed to find the earliest main-page revision:", error.message);
        }
    }

    return {
        siteName: general.sitename || wikiConfig.name || wikiConfig.baseUrl,
        version: String(general.generator || "").replace(/^MediaWiki\s*/i, "") || "Unknown",
        language: general.lang || "Unknown",
        createdAt,
        mainPage: general.mainpage || null,
        articles: Number(statistics.articles) || 0,
        edits: Number(statistics.edits) || 0,
        activeUsers: Number(statistics.activeusers) || 0
    };
}

function buildWikiStatsContainer(stats, guildId = null) {
    const format = value => Number(value).toLocaleString("en-US");
    const created = stats.createdAt
        ? `<t:${stats.createdAt}:D> (first recorded revision of ${stats.mainPage || "the main page"})`
        : "Unavailable";
    const container = newContainer(guildId);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent([
        `## ${stats.siteName} statistics`,
        `**MediaWiki:** ${stats.version}`,
        `**Language:** ${stats.language}`,
        `**Creation date:** ${created}`,
        `**Articles:** ${format(stats.articles)}`,
        `**Total edits:** ${format(stats.edits)}`,
        `**Active users:** ${format(stats.activeUsers)}`
    ].join("\n")));
    return container;
}

module.exports = { getWikiStats, buildWikiStatsContainer };
