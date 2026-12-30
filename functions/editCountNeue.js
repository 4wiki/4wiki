const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    TextDisplayBuilder
} = require("discord.js");
const { fetch, assertJsonResponse } = require("./utils/index.js");
const { getBotUserAgent } = require("../bot/name.js");
const { newContainer } = require("./container.js");

const extensionStatusCache = new Map();
const EXTENSION_STATUS_TTL_MS = 5 * 60 * 1000;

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

async function getEditCountExtensionStatus(wikiConfig, { refresh = false } = {}) {
    const apiEndpoint = wikiConfig?.apiEndpoint;
    if (!apiEndpoint) return false;

    const cached = extensionStatusCache.get(apiEndpoint);
    if (!refresh && cached && Date.now() < cached.expiresAt) return cached.enabled;

    try {
        const params = new URLSearchParams({
            action: "query",
            format: "json",
            meta: "siteinfo",
            siprop: "extensions"
        });
        const json = await requestWikiApi(wikiConfig, params, "getEditCountExtensionStatus");
        const enabled = (json.query?.extensions || []).some(extension =>
            String(extension.name || "").toLowerCase() === "editcount"
        );
        extensionStatusCache.set(apiEndpoint, {
            enabled,
            expiresAt: Date.now() + EXTENSION_STATUS_TTL_MS
        });
        return enabled;
    } catch (error) {
        console.warn("Failed to check EditCountNeue support:", error.message);
        extensionStatusCache.set(apiEndpoint, {
            enabled: null,
            expiresAt: Date.now() + 30_000
        });
        return null;
    }
}

function decodeHtmlText(value) {
    const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    return String(value || "")
        .replace(/<[^>]*>/g, "")
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
        .replace(/&([a-z]+);/gi, (match, name) => entities[name.toLowerCase()] ?? match)
        .trim();
}

function parseCount(value) {
    const digits = decodeHtmlText(value).replace(/[^\d]/g, "");
    return digits ? Math.max(0, Number(digits)) : null;
}

function parseLegacyEditCountHtml(html, username) {
    // the Editcount extension only builds this table for registered users.
    const table = String(html || "").match(
        /<table\b[^>]*\bclass=["'][^"']*\bwikitable\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/i
    );
    if (!table) return null;

    const edits = [];
    let total = null;
    for (const row of table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const cells = [...row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)];
        if (cells.length < 2) continue;
        const label = decodeHtmlText(cells[0][1]);
        const count = parseCount(cells[1][1]);
        if (count === null) continue;
        if (/^<th\b/i.test(cells[0][0])) {
            total = count;
        } else {
            edits.push({
                namespaceId: null,
                namespace: label.replace(/^\(Main\)$/i, "Main"),
                count
            });
        }
    }
    if (total === null && edits.length === 0) return null;
    return {
        username,
        total: total ?? edits.reduce((sum, item) => sum + item.count, 0),
        edits
    };
}

async function getUserEditCountsFromSpecialPage(wikiConfig, username) {
    const userParams = new URLSearchParams({
        action: "query",
        format: "json",
        list: "users",
        ususers: username
    });
    const userJson = await requestWikiApi(wikiConfig, userParams, "getEditCountUsername");
    const canonicalUsername = userJson.query?.users?.[0]?.name || username;

    const basePath = String(wikiConfig?.articlePath || `${wikiConfig?.baseUrl || ""}/wiki/`);
    const separator = /[/=?]$/.test(basePath) ? "" : "/";
    const usernamePath = encodeURIComponent(canonicalUsername.replace(/\s+/g, "_"));
    const url = `${basePath}${separator}Special:Editcount/${usernamePath}`;
    const response = await fetch(url, {
        headers: { "User-Agent": getBotUserAgent() },
        signal: AbortSignal.timeout(5000),
        validateDestination: true,
        logLabel: "getUserEditCountsFromSpecialPage"
    });
    if (!response.ok) throw new Error(`Wiki returned HTTP ${response.status}.`);
    const html = await response.text();
    return parseLegacyEditCountHtml(html, canonicalUsername);
}

async function getUserEditCounts(wikiConfig, username) {
    const normalized = String(username || "").trim();
    if (!normalized) throw new Error("A wiki username is required.");

    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "editcount",
        ecuser: normalized,
        meta: "siteinfo",
        siprop: "namespaces"
    });
    const json = await requestWikiApi(wikiConfig, params, "getUserEditCounts");
    if (!Array.isArray(json.query?.editcount)) {
        // wikis running the older Editcount extension don't register list=editcount.
        return await getUserEditCountsFromSpecialPage(wikiConfig, normalized);
    }
    const entry = json.query.editcount.find(item => item.user);
    if (!entry) return null;

    const namespaces = new Map(
        Object.values(json.query?.namespaces || {}).map(namespace => {
            const id = Number(namespace.id);
            return [
                id,
                namespace.name || namespace["*"] || namespace.canonical || (id === 0 ? "Main" : String(id))
            ];
        })
    );
    const edits = (entry.stat || []).map(item => ({
        namespaceId: Number(item.ns),
        namespace: namespaces.get(Number(item.ns)) || (Number(item.ns) === 0 ? "Main" : `Namespace ${item.ns}`),
        count: Math.max(0, Number(item.count) || 0)
    }));
    const total = Math.max(0, Number(entry.sum) || edits.reduce((sum, item) => sum + item.count, 0));
    return { username: entry.user || normalized, total, edits };
}

function formatEditCountTable(result, maxRows = 45) {
    const nameWidth = 30;
    const header = `${"Namespace".padEnd(nameWidth)} ${"Edits".padStart(12)} ${"Percent".padStart(8)}`;
    const separator = `${"-".repeat(nameWidth)} ${"-".repeat(12)} ${"-".repeat(8)}`;
    const rows = [...result.edits]
        .sort((left, right) => right.count - left.count || left.namespace.localeCompare(right.namespace))
        .slice(0, maxRows)
        .map(item => {
            const name = String(item.namespace).replace(/[\r\n\t`]/g, " ").slice(0, nameWidth);
            const percent = result.total > 0 ? (item.count / result.total) * 100 : 0;
            return `${name.padEnd(nameWidth)} ${item.count.toLocaleString("en-US").padStart(12)} ${`${percent.toFixed(1)}%`.padStart(8)}`;
        });
    const omitted = Math.max(0, result.edits.length - rows.length);
    if (omitted) rows.push(`... ${omitted} more namespace${omitted === 1 ? "" : "s"}`);
    rows.push(`${"Total".padEnd(nameWidth)} ${result.total.toLocaleString("en-US").padStart(12)} ${`${result.total > 0 ? "100.0" : "0.0"}%`.padStart(8)}`);
    if (result.edits.length === 0) rows.unshift(`${"No recorded edits".padEnd(nameWidth)} ${"0".padStart(12)} ${"0.0%".padStart(8)}`);
    return [header, separator, ...rows].join("\n");
}

function buildEditCountContainer(result, wikiConfig, guildId = null, { heatmapCustomId = null } = {}) {
    const container = newContainer(guildId);
    const username = String(result.username);
    const displayUsername = username
        ? `${username[0].toUpperCase()}${username.slice(1)}`
        : username;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `## Edit count: ${displayUsername}\n\`\`\`text\n${formatEditCountTable(result)}\n\`\`\``
    ));

    const usernamePath = encodeURIComponent(username.replace(/\s+/g, "_"));
    const pageUrl = `${wikiConfig.articlePath}Special:EditCount/${usernamePath}`;
    const button = new ButtonBuilder()
        .setLabel("View page")
        .setStyle(ButtonStyle.Link)
        .setURL(pageUrl);
    if (wikiConfig.emoji) button.setEmoji(wikiConfig.emoji);
    const buttons = [button];
    if (heatmapCustomId) {
        buttons.push(new ButtonBuilder()
            .setCustomId(heatmapCustomId)
            .setLabel("User's heatmap")
            .setStyle(ButtonStyle.Secondary));
    }
    container.addActionRowComponents(new ActionRowBuilder().addComponents(buttons));
    return container;
}

module.exports = {
    getEditCountExtensionStatus,
    getUserEditCounts,
    formatEditCountTable,
    buildEditCountContainer
};
