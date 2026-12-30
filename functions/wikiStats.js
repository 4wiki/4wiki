const { SectionBuilder, TextDisplayBuilder } = require("discord.js");
const { fetch } = require("./utils/index.js");
const { getBotUserAgent } = require("../bot/name.js");
const { newContainer } = require("./container.js");
const sharp = require("sharp");

const LOGO_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_LOGO_CACHE_ENTRIES = 100;
const MAX_LOGO_IMAGE_CACHE_ENTRIES = 12;
const MAX_LOGO_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_WIKI_API_RESPONSE_BYTES = 4 * 1024 * 1024;
const logoUrlCache = new Map();
const logoImageCache = new Map();

async function readBoundedApiResponse(response) {
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_WIKI_API_RESPONSE_BYTES) {
        response.body?.destroy?.();
        response.body?.cancel?.()?.catch?.(() => {});
        throw new Error("Wiki API response exceeded its size limit.");
    }

    if (response.body && typeof response.body[Symbol.asyncIterator] === "function") {
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += buffer.length;
            if (size > MAX_WIKI_API_RESPONSE_BYTES) {
                response.body.destroy?.();
                throw new Error("Wiki API response exceeded its size limit.");
            }
            chunks.push(buffer);
        }
        return Buffer.concat(chunks, size);
    }

    const body = typeof response.json === "function"
        ? Buffer.from(JSON.stringify(await response.json()))
        : Buffer.from(await response.arrayBuffer());
    if (body.length > MAX_WIKI_API_RESPONSE_BYTES) {
        throw new Error("Wiki API response exceeded its size limit.");
    }
    return body;
}

async function requestWikiApi(wikiConfig, params, label) {
    const apiUrl = new URL(wikiConfig.apiEndpoint);
    for (const [key, value] of params) apiUrl.searchParams.set(key, value);
    const response = await fetch(apiUrl.toString(), {
        headers: { "User-Agent": getBotUserAgent() },
        signal: AbortSignal.timeout(5000),
        validateDestination: true,
        logLabel: label
    });
    if (!response.ok) {
        response.body?.destroy?.();
        response.body?.cancel?.()?.catch?.(() => {});
        throw new Error(`Wiki API returned HTTP ${response.status}.`);
    }
    const contentType = response.headers.get("content-type") || "";
    const body = await readBoundedApiResponse(response);
    if (!/json/i.test(contentType)) {
        throw new Error(`Wiki API returned a non-JSON response (${contentType || "(no content type)"}).`);
    }
    let json;
    try {
        json = JSON.parse(body.toString("utf8"));
    } catch (error) {
        throw new Error(`Wiki API returned invalid JSON: ${error.message}`);
    }
    if (json.error) {
        throw new Error(json.error.info || json.error.code || "The wiki API rejected the request.");
    }
    return json;
}

function normalizeLogoUrl(rawLogo, wikiConfig) {
    if (!rawLogo) return null;
    try {
        const baseUrl = wikiConfig.baseUrl || wikiConfig.apiEndpoint;
        const url = new URL(String(rawLogo).replace(/^\/\//, "https://"), baseUrl);
        if (url.protocol !== "https:" || url.username || url.password) return null;
        return url.href;
    } catch {
        return null;
    }
}

function cacheLogo(cache, key, value, maxEntries = MAX_LOGO_CACHE_ENTRIES, now = Date.now()) {
    cache.set(key, { value, expiresAt: now + LOGO_CACHE_TTL_MS });
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
}

async function getWikiLogoUrl(wikiConfig) {
    const key = String(wikiConfig.apiEndpoint || "");
    const cached = logoUrlCache.get(key);
    if (cached && Date.now() < cached.expiresAt) return cached.value;

    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        meta: "siteinfo",
        siprop: "general"
    });
    const json = await requestWikiApi(wikiConfig, params, "getWikiLogo");
    const logoUrl = normalizeLogoUrl(json.query?.general?.logo, wikiConfig);
    cacheLogo(logoUrlCache, key, logoUrl);
    return logoUrl;
}

async function getWikiLogoImage(wikiConfig) {
    const logoUrl = await getWikiLogoUrl(wikiConfig);
    if (!logoUrl) return null;
    const cached = logoImageCache.get(logoUrl);
    if (cached && Date.now() < cached.expiresAt) return cached.value;

    const response = await fetch(logoUrl, {
        headers: { "User-Agent": getBotUserAgent() },
        signal: AbortSignal.timeout(5000),
        validateDestination: true,
        logLabel: "getWikiLogoImage"
    });
    if (!response.ok) {
        response.body?.destroy?.();
        throw new Error(`Wiki logo returned HTTP ${response.status}.`);
    }
    const contentType = response.headers.get("content-type") || "";
    const isSvg = /^image\/svg\+xml(?:\s*;|$)/i.test(contentType) || /\.svg(?:$|[?#])/i.test(logoUrl);
    if (!isSvg && !/^image\/(?:png|jpeg|webp|gif)(?:\s*;|$)/i.test(contentType)) {
        response.body?.destroy?.();
        return null;
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_LOGO_IMAGE_BYTES) {
        response.body?.destroy?.();
        cacheLogo(logoImageCache, logoUrl, null, MAX_LOGO_IMAGE_CACHE_ENTRIES);
        throw new Error("Wiki logo exceeded its size limit.");
    }

    const chunks = [];
    let size = 0;
    if (response.body && typeof response.body[Symbol.asyncIterator] === "function") {
        for await (const chunk of response.body) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += buffer.length;
            if (size > MAX_LOGO_IMAGE_BYTES) {
                response.body.destroy?.();
                cacheLogo(logoImageCache, logoUrl, null, MAX_LOGO_IMAGE_CACHE_ENTRIES);
                throw new Error("Wiki logo exceeded its size limit.");
            }
            chunks.push(buffer);
        }
    } else {
        const buffer = Buffer.from(await response.arrayBuffer());
        size = buffer.length;
        if (size > MAX_LOGO_IMAGE_BYTES) {
            cacheLogo(logoImageCache, logoUrl, null, MAX_LOGO_IMAGE_CACHE_ENTRIES);
            throw new Error("Wiki logo exceeded its size limit.");
        }
        chunks.push(buffer);
    }

    let image = Buffer.concat(chunks, size);
    if (isSvg) {
        const { data, info } = await sharp(image, { limitInputPixels: 16_000_000 })
            .toColourspace("srgb")
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
        for (let index = 0; index < data.length; index += info.channels) {
            data[index] = 255;
            data[index + 1] = 255;
            data[index + 2] = 255;
        }
        image = await sharp(data, { raw: info }).png().toBuffer();
    }
    cacheLogo(logoImageCache, logoUrl, image, MAX_LOGO_IMAGE_CACHE_ENTRIES);
    return image;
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
        logoUrl: normalizeLogoUrl(general.logo, wikiConfig),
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
    const content = [
        `## ${stats.siteName} statistics`,
        `**MediaWiki:** ${stats.version}`,
        `**Language:** ${stats.language}`,
        `**Creation date:** ${created}`,
        `**Articles:** ${format(stats.articles)}`,
        `**Total edits:** ${format(stats.edits)}`,
        `**Active users:** ${format(stats.activeUsers)}`
    ].join("\n");
    if (stats.logoUrl) {
        const section = new SectionBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(content))
            .setThumbnailAccessory(thumbnail => thumbnail.setURL(stats.logoUrl));
        container.addSectionComponents(section);
    } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
    }
    return container;
}

module.exports = { getWikiStats, getWikiLogoUrl, getWikiLogoImage, buildWikiStatsContainer };
