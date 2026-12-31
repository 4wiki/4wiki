const { fetch, assertJsonResponse, encodeWikiTitle, safeEmoji } = require("./utils/index.js");
const { createCache } = require("./utils/cache.js");
const { PAGE_CACHE_MS } = require("../config.js");
const { getBotName, getBotUserAgent } = require("../bot/name.js");
const { newContainer } = require("./container.js");
const { isVideoUrl } = require("./videoThumbnail.js");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MediaGalleryBuilder, MediaGalleryItemBuilder, SectionBuilder, TextDisplayBuilder } = require("discord.js");
const cheerio = require('cheerio');

// mediawiki serves Special:Badtitle when a requested title is invalid. it is
// never a real page the bot should embed, even though the API reports it as
// an existing page (often as the target of a redirect).
function isBadTitle(title) {
    return String(title ?? '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ') === 'special:badtitle';
}

// --- caching ---
const CANONICAL_CACHE = createCache({ ttlMs: PAGE_CACHE_MS });
const PAGE_DATA_CACHE = createCache({ ttlMs: PAGE_CACHE_MS });
const REDIRECT_FRAGMENT_CACHE = createCache({ ttlMs: PAGE_CACHE_MS });
const INTERWIKI_CACHE = createCache({ ttlMs: PAGE_CACHE_MS });
const INTERWIKI_REDIRECT_CACHE = createCache({ ttlMs: PAGE_CACHE_MS });
const INTERWIKI_API_CACHE = createCache({ ttlMs: PAGE_CACHE_MS });

// --- utilities ---
function getRedirectFragment(json) {
    const redirects = json?.query?.redirects || [];
    return redirects.reduce((fragment, redirect) => redirect.tofragment || fragment, null);
}

function getFullSizeImageUrl(url) {
    if (!url || !url.includes('/thumb/')) return url;
    try {
        const urlObj = new URL(url);
        if (urlObj.pathname.includes('/thumb/')) {
            // remove /thumb/ from pathname
            urlObj.pathname = urlObj.pathname.replace(/\/thumb\//, '/');
            // remove the last segment (thumbnail size part)
            const pathParts = urlObj.pathname.split('/');
            pathParts.pop();
            urlObj.pathname = pathParts.join('/');
            return urlObj.href;
        }
    } catch (e) {
        // fallback for weird URLs
        let newUrl = url.replace(/\/thumb\//, '/');
        const lastSlash = newUrl.lastIndexOf('/');
        if (lastSlash !== -1) {
            newUrl = newUrl.substring(0, lastSlash);
        }
        return newUrl;
    }
    return url;
}

// discord media galleries can't render SVGs. mediawiki rasterizes them on
// request, so an SVG URL is swapped for a PNG thumbnail of the same file.
function getGalleryImageUrl(url, width = 800) {
    if (!url) return url;

    let urlObj;
    try {
        urlObj = new URL(url);
    } catch {
        return url;
    }

    // expected shape: <base>/<x>/<xy>/<file>.svg
    const parts = urlObj.pathname.split('/');
    const filename = parts.pop();
    if (!/\.svg$/i.test(filename || '') || parts.length < 2) return url;

    const hash2 = parts.pop();
    const hash1 = parts.pop();
    // unhashed upload paths (e.g. /images/Logo.svg) have no hash directories.
    if (hash1.length !== 1 || hash2.length !== 2 || !hash2.startsWith(hash1)) return url;
    urlObj.pathname = [...parts, 'thumb', hash1, hash2, filename, `${width}px-${filename}.png`].join('/');
    return urlObj.href;
}

function getPageImageData(thumbnailUrl, preferredUrl = null) {
    const fullImageUrl = preferredUrl || getFullSizeImageUrl(thumbnailUrl);
    const convertedImageUrl = getGalleryImageUrl(fullImageUrl);
    const couldConvert = convertedImageUrl !== fullImageUrl;
    const isSvg = /\.svg($|[?/])/i.test(String(fullImageUrl || ""));
    const isVideo = isVideoUrl(fullImageUrl);
    const hasStaticThumbnail = thumbnailUrl && !isVideoUrl(thumbnailUrl);

    return {
        imageUrl: couldConvert
            ? convertedImageUrl
            : (isVideo ? null : (isSvg && hasStaticThumbnail ? thumbnailUrl : fullImageUrl)),
        imageSvgUrl: couldConvert ? fullImageUrl : null,
        videoUrl: isVideo ? fullImageUrl : null
    };
}

function linkIntroductionPageName(content, pageTitle, wikiConfig) {
    if (!content || !pageTitle || !wikiConfig) return content;

    const firstParagraphEnd = content.search(/\n\s*\n/);
    const firstParagraph = firstParagraphEnd === -1 ? content : content.slice(0, firstParagraphEnd);
    const boldMatch = firstParagraph.match(/(?<!\[)\*\*([^*\n]+)\*\*/);
    if (!boldMatch) return content;

    const pageName = String(pageTitle).split("#")[0].replace(/_/g, " ").trim();
    if (!pageName || !boldMatch[1].toLowerCase().includes(pageName.toLowerCase())) return content;

    const pageOnly = String(pageTitle).split("#")[0];
    const url = `<${wikiConfig.articlePath}${encodeWikiTitle(pageOnly)}>`;
    const linked = `[**${boldMatch[1]}**](${url})`;
    const start = boldMatch.index;
    const end = start + boldMatch[0].length;
    return firstParagraph.slice(0, start) + linked + firstParagraph.slice(end) + content.slice(firstParagraph.length);
}

function cleanSectionName(sectionName) {
    return cheerio.load(`<span>${sectionName || ""}</span>`).text()
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeSectionName(sectionName) {
    return cleanSectionName(sectionName).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function levenshteinDistance(left, right) {
    const previous = Array.from({ length: right.length + 1 }, (_, index) => index);

    for (let row = 1; row <= left.length; row++) {
        let diagonal = previous[0];
        previous[0] = row;

        for (let column = 1; column <= right.length; column++) {
            const above = previous[column];
            previous[column] = left[row - 1] === right[column - 1]
                ? diagonal
                : Math.min(diagonal, previous[column - 1], above) + 1;
            diagonal = above;
        }
    }

    return previous[right.length];
}

function htmlToMarkdown(html, baseUrl, $existing = null) {
    if (!html && !$existing) return "";
    const $ = $existing || cheerio.load(html);

    // remove unwanted elements
    $('.toc, #toc, .mw-table-of-contents').remove();
    $('.tabber').each((_, tabber) => {
        const $tabber = $(tabber);
        const title = cleanSectionName($tabber.find('.tabber__header--title').first().text());
        if (title) $tabber.prepend(`<h2>${title}</h2>`);
    });
    $('.tabbernav, .tabber__header, .tabber__tabs, .tabber__indicator').remove();
    $('.tabbertab[title]').each((_, tab) => {
        const $tab = $(tab);
        const title = cleanSectionName($tab.attr('title'));
        if (title) $tab.prepend(`<h2>${title}</h2>`);
    });
    $('style, script, .thumb, figure, table, .mw-editsection, sup.reference, .noprint, .nomobile, .error, input, .ext-floatingui-content, .infobox, .portable-infobox, table[class*="infobox"], ol.references, .mw-collapsed, .template-navplate').remove();

    function convertNode(node) {
        if (node.type === 'text') {
            return node.data;
        }

        const $node = $(node);
        let childrenContent = '';
        if (node.children) {
            node.children.forEach((child) => {
                childrenContent += convertNode(child);
            });
        }

        switch (node.name) {
            case 'b':
            case 'strong':
                return childrenContent.trim() ? `**${childrenContent.trim()}**` : '';
            case 'i':
            case 'em':
                return childrenContent.trim() ? `*${childrenContent.trim()}*` : '';
            case 'a':
                let href = $node.attr('href');
                if (href) {
                    if (href.startsWith('/')) {
                        href = new URL(href, baseUrl).href;
                    } else if (!href.startsWith('http')) {
                        try { href = new URL(href, baseUrl).href; } catch (e) {}
                    }
                    const text = childrenContent.trim().replace(/\[/g, '\\[').replace(/\]/g, '\\]');
                    return text ? `[${text}](<${href}>)` : '';
                }
                return childrenContent;
            case 'br':
                return '\n';
            case 'p':
            case 'div':
                return `${childrenContent}\n\n`;
            case 'ul':
            case 'ol':
                return `${childrenContent}\n`;
            case 'li': {
                const isOrdered = node.parent && node.parent.name === 'ol';
                const prefix = isOrdered
                    ? `${Array.from(node.parent.children).filter(c => c.name === 'li').indexOf(node) + 1}. `
                    : '* ';
                return `${prefix}${childrenContent.trim()}\n`;
            }
            case 'h1':
            case 'h2':
                return childrenContent.trim() ? `## ${childrenContent.trim()}\n` : '';
            case 'h3':
            case 'h4':
            case 'h5':
            case 'h6':
                return childrenContent.trim() ? `### ${childrenContent.trim()}\n` : '';
            default:
                return childrenContent;
        }
    }

    let text = '';
    const root = $('.mw-parser-output').length ? $('.mw-parser-output') : $.root();
    root.contents().each((i, node) => {
        text += convertNode(node);
    });

    // fix formatting: collapse multiple spaces and handle newlines
    text = text.replace(/[ \t]+/g, ' '); // collapse spaces/tabs
    text = text.replace(/\n\s*\n/g, '\n\n'); // max two newlines

    return text.trim();
}

// --- wiki api functions ---

async function findCanonicalTitle(input, wikiConfig) {
    if (!input) return null;
    const raw = String(input).trim();
    // scope caches to the actual source, not a guild-editable alias/prefix.
    const wikiKey = wikiConfig.apiEndpoint || wikiConfig.baseUrl;
    const cacheKey = `${wikiKey}:${raw.toLowerCase()}`;

    const cachedCanonical = CANONICAL_CACHE.get(cacheKey);
    if (cachedCanonical !== undefined) return cachedCanonical;

    try {
        // direct lookup
        const directParams = new URLSearchParams({
            action: "query",
            format: "json",
            titles: raw,
            redirects: "1",
            indexpageids: "1"
        });

        const res = await fetch(`${wikiConfig.apiEndpoint}?${directParams.toString()}`, { 
            headers: { "User-Agent": getBotUserAgent() }
        });
        await assertJsonResponse(res);
        const json = await res.json();
        const pageId = json.query?.pageids?.[0];
        const page = json.query?.pages?.[pageId];

        // if found directly or through redirect return the canonical title
        if (page && page.missing === undefined) {
            const canonical = page.title;
            if (isBadTitle(canonical)) return null;
            CANONICAL_CACHE.set(cacheKey, canonical);
            REDIRECT_FRAGMENT_CACHE.set(cacheKey, getRedirectFragment(json));
            return canonical;
        }

        // use case insensitive search
        const searchParams = new URLSearchParams({
            action: "query",
            list: "search",
            srsearch: `intitle:${raw}`,
            srlimit: "1",
            format: "json"
        });

        const searchRes = await fetch(`${wikiConfig.apiEndpoint}?${searchParams.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        await assertJsonResponse(searchRes);
        const searchJson = await searchRes.json();
        const topResult = searchJson.query?.search?.[0];

        // return the title of the top search result if it exists
        if (topResult) {
            const canonical = topResult.title;
            if (isBadTitle(canonical)) return null;
            CANONICAL_CACHE.set(cacheKey, canonical);
            REDIRECT_FRAGMENT_CACHE.set(cacheKey, null);
            return canonical;
        }
    } catch (err) {
        console.warn("findCanonicalTitle lookup failed:", err?.message || err);
    }

    return null;
}

// direct URL for a File: page (used for the WikiSEO page image).
async function getFileUrl(fileTitle, wikiConfig) {
    try {
        const params = new URLSearchParams({
            action: "query",
            format: "json",
            titles: fileTitle,
            prop: "imageinfo",
            iiprop: "url"
        });
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        if (!res.ok) return null;
        const page = Object.values((await res.json()).query?.pages || {})[0];
        let url = page?.imageinfo?.[0]?.url || null;
        if (url && url.startsWith("//")) url = `https:${url}`;
        return url;
    } catch (error) {
        console.warn("getFileUrl failed:", error.message);
        return null;
    }
}

async function getPageData(input, wikiConfig, { allowSearch = true } = {}) {
    if (!input) return null;
    const raw = String(input).trim();
    // scope caches to the actual source, not a guild-editable alias/prefix.
    const wikiKey = wikiConfig.apiEndpoint || wikiConfig.baseUrl;
    const cacheKey = `${wikiKey}:${raw.toLowerCase()}`;

    const cachedInterwikiTarget = INTERWIKI_REDIRECT_CACHE.get(cacheKey);
    if (cachedInterwikiTarget !== undefined) {
        return { canonical: null, interwikiTarget: cachedInterwikiTarget };
    }

    // 1. check cache
    const cachedCanonical = CANONICAL_CACHE.get(cacheKey);
    if (cachedCanonical !== undefined) {
        if (isBadTitle(cachedCanonical)) return null;
        const canonical = cachedCanonical;
        const pageCacheKey = `${wikiKey}:${canonical}`;
        const cachedPageData = PAGE_DATA_CACHE.get(pageCacheKey);
        if (cachedPageData !== undefined) {
            return { canonical, ...cachedPageData, redirectFragment: REDIRECT_FRAGMENT_CACHE.get(cacheKey) || null };
        }
    }

    try {
        // 2. try combined query
        const params = new URLSearchParams({
            action: "query",
            format: "json",
            titles: raw,
            prop: "extracts|pageimages|pageprops",
            exintro: "1",
            pithumbsize: "512",
            redirects: "1",
            iwurl: "1",
            indexpageids: "1"
        });

        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        await assertJsonResponse(res);
        const json = await res.json();

        const interwikiTarget = json.query?.interwiki?.[0]?.title;
        if (interwikiTarget) {
            INTERWIKI_REDIRECT_CACHE.set(cacheKey, interwikiTarget);
            return { canonical: null, interwikiTarget };
        }

        let pageId = json.query?.pageids?.[0];
        let page = json.query?.pages?.[pageId];
        const redirectFragment = getRedirectFragment(json);

        // 3. if missing, try intitle search
        if (!page || page.missing !== undefined) {
            if (!allowSearch) return null;
            const canonical = await findCanonicalTitle(raw, wikiConfig);
            if (canonical && canonical !== raw) {
                return await getPageData(canonical, wikiConfig);
            }
            return null;
        }

        // 4. extract data
        const canonical = page.title;
        if (isBadTitle(canonical)) return null;

        // WikiSEO description / image take precedence over the normal extract.
        const pageProps = page.pageprops || {};
        const seoDescription = typeof pageProps.description === "string" ? pageProps.description.trim() : "";
        // A lone "." is a placeholder, not a real description.
        const usableSeoDescription = seoDescription && seoDescription !== "." ? seoDescription : "";
        // page_image_free first, then the generic page image.
        const seoImageName = String(pageProps.page_image_free || pageProps.image || "").trim();

        const extract = usableSeoDescription || (page.extract ? htmlToMarkdown(page.extract, wikiConfig.baseUrl) : null);

        const thumbnailUrl = page.thumbnail?.source || null;
        let preferredImageUrl = null;
        if (seoImageName) {
            const seoImageUrl = /^https?:\/\//i.test(seoImageName)
                ? seoImageName
                : await getFileUrl(/^File:/i.test(seoImageName) ? seoImageName : `File:${seoImageName}`, wikiConfig);
            if (seoImageUrl) preferredImageUrl = seoImageUrl;
        }
        // Keep MediaWiki's generated poster for video images; the full-size URL
        // is the video stream and Discord can't show its first frame as a thumbnail.
        const imageData = getPageImageData(thumbnailUrl, preferredImageUrl);
        const data = { extract, ...imageData };

        // 5. update cache
        CANONICAL_CACHE.set(cacheKey, canonical);
        REDIRECT_FRAGMENT_CACHE.set(cacheKey, redirectFragment);

        PAGE_DATA_CACHE.set(`${wikiKey}:${canonical}`, data);

        return { canonical, ...data, redirectFragment };

    } catch (err) {
        console.warn("getPageData failed:", err.message);
        return null;
    }
}

function getInterwikiPrefix(input) {
    const match = String(input || '').trim().match(/^([A-Za-z][A-Za-z0-9_-]*):(.+)$/s);
    if (!match) return null;
    return { prefix: match[1], pageName: match[2].trim() };
}

async function getInterwikiEntries(sourceWikiConfig, prefix) {
    // scope the cache to the actual source, not a guild-editable alias/prefix.
    const sourceKey = sourceWikiConfig.apiEndpoint || sourceWikiConfig.baseUrl;
    const cacheKey = `${sourceKey}:${prefix.toLowerCase()}`;
    const cached = INTERWIKI_CACHE.get(cacheKey);
    if (cached !== undefined) return cached;

    const entries = [];
    let lookedUp = false;
    const addEntry = entry => {
        if (!entry?.url || !String(entry.url).includes('$1')) return;
        if (!entries.some(existing => existing.url === entry.url)) entries.push(entry);
    };

    try {
        const params = new URLSearchParams({
            action: 'query',
            meta: 'siteinfo',
            siprop: 'interwikimap',
            format: 'json'
        });
        const apiUrl = `${sourceWikiConfig.apiEndpoint}?${params.toString()}`;
        const res = await fetch(apiUrl, {
            headers: { 'User-Agent': getBotUserAgent() }
        });
        await assertJsonResponse(res);
        const json = await res.json();
        lookedUp = true;
        for (const entry of json.query?.interwikemap || []) {
            if (String(entry.prefix || '').toLowerCase() === prefix.toLowerCase()) addEntry(entry);
        }
    } catch (err) {
        console.warn(
            `interwiki API lookup failed for prefix "${prefix}" on ${sourceWikiConfig.name || sourceKey}:`,
            err?.message || err
        );
    }

    try {
        const specialUrl = `${sourceWikiConfig.baseUrl}/Special:Interwiki`;
        const res = await fetch(specialUrl, {
            headers: { 'User-Agent': getBotUserAgent() }
        });
        if (!res.ok) {
            const statusText = res.statusText ? ` ${res.statusText}` : "";
            throw new Error(`HTTP ${res.status}${statusText}`);
        }
        const $ = cheerio.load(await res.text());
        lookedUp = true;
        $('.mw-interwikitable-row').each((_, row) => {
            const cells = $(row).find('td');
            const rowPrefix = cells.eq(0).text().trim();
            const rowUrl = cells.filter('.mw-interwikitable-url').first().text().trim();
            if (rowPrefix.toLowerCase() === prefix.toLowerCase()) {
                addEntry({ prefix: rowPrefix, url: rowUrl });
            }
        });
    } catch (err) {
        console.warn(
            `Special:Interwiki lookup failed for prefix "${prefix}" on ${sourceWikiConfig.name || sourceKey} (${sourceWikiConfig.baseUrl}/Special:Interwiki): ${err?.message || err}`
        );
    }

    // never cache a failed lookup: a transient outage would hide the prefix
    // until the cache expires.
    if (lookedUp) INTERWIKI_CACHE.set(cacheKey, entries);
    return entries;
}

function selectInterwikiEntry(entries, pageName) {
    if (entries.length <= 1) return entries[0] || null;

    const pagePartCount = pageName.split(':').length;
    const matchingEntries = entries.filter(entry => {
        const placeholders = new Set(String(entry.url).match(/\$(\d+)/g) || []);
        return placeholders.size === pagePartCount;
    });
    return matchingEntries[0] || entries[0];
}

function expandInterwikiTemplate(template, pageName) {
    const pageParts = pageName.split(':');
    const placeholders = [...String(template).matchAll(/\$(\d+)/g)].map(match => Number(match[1]));
    const maxPlaceholder = Math.max(...placeholders, 1);
    const values = new Map();

    for (let index = 1; index <= maxPlaceholder; index++) {
        const value = pageParts[pageParts.length - index] || '';
        values.set(index, value.replace(/ /g, '_'));
    }

    return String(template).replace(/\$(\d+)/g, (_, index) => {
        const value = values.get(Number(index)) || '';
        return Number(index) === 1 ? '$1' : encodeURIComponent(value);
    });
}

async function discoverInterwikiApiEndpoint(pageUrl, cacheKey, fallbackUrl) {
    const cachedEndpoint = INTERWIKI_API_CACHE.get(cacheKey);
    if (cachedEndpoint !== undefined) return cachedEndpoint;

    let apiEndpoint = null;
    try {
        const res = await fetch(pageUrl, {
            headers: { 'User-Agent': getBotUserAgent() }
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`);

        const $ = cheerio.load(await res.text());
        const editUri = $("link").toArray().find(link =>
            String($(link).attr("rel") || "").split(/\s+/).some(rel => rel.toLowerCase() === "edituri")
        );
        const href = editUri && $(editUri).attr("href");
        if (href) {
            const endpoint = new URL(href, pageUrl);
            if (endpoint.protocol === "http:" || endpoint.protocol === "https:") {
                endpoint.search = "";
                endpoint.hash = "";
                apiEndpoint = endpoint.href;
            }
        }
    } catch (error) {
        console.warn(`Could not discover the MediaWiki API for ${pageUrl}:`, error.message);
    }

    if (!apiEndpoint) apiEndpoint = fallbackUrl;
    INTERWIKI_API_CACHE.set(cacheKey, apiEndpoint);
    return apiEndpoint;
}

async function resolveInterwikiPage(input, sourceWikiConfig, depth = 0) {
    const parsed = getInterwikiPrefix(input);
    if (!parsed || !sourceWikiConfig) return null;
    if (depth > 3) return null;

    const hashIndex = parsed.pageName.indexOf('#');
    const targetPageName = hashIndex === -1 ? parsed.pageName : parsed.pageName.slice(0, hashIndex).trim();
    const fragment = hashIndex === -1 ? '' : parsed.pageName.slice(hashIndex + 1).trim();
    if (!targetPageName) return null;

    const entries = await getInterwikiEntries(sourceWikiConfig, parsed.prefix);
    const interwiki = selectInterwikiEntry(entries, targetPageName);

    if (!interwiki) return null;

    const articleTemplate = interwiki.url || interwiki.iw_url;
    if (!articleTemplate) return null;

    const expandedTemplate = expandInterwikiTemplate(articleTemplate, targetPageName);
    const articlePath = expandedTemplate.slice(0, expandedTemplate.indexOf('$1'));
    const templateParts = targetPageName.split(':');
    const placeholderCount = new Set(articleTemplate.match(/\$(\d+)/g) || []).size;
    const resolvedPageName = placeholderCount > 1 ? templateParts.at(-1) : targetPageName;
    if (isBadTitle(resolvedPageName)) return null;
    let targetBaseUrl;
    try {
        targetBaseUrl = new URL(articlePath).origin;
    } catch {
        return null;
    }

    const suppliedApiEndpoint = interwiki.api || interwiki.iw_api;
    const targetPageUrl = expandedTemplate.replace('$1', encodeWikiTitle(resolvedPageName));
    const apiEndpoint = suppliedApiEndpoint || await discoverInterwikiApiEndpoint(
        targetPageUrl,
        `${sourceWikiConfig.apiEndpoint || sourceWikiConfig.baseUrl}:${articleTemplate}`,
        `${targetBaseUrl}/w/api.php`
    );
    const targetWikiConfig = {
        name: interwiki.name || interwiki.sitename || interwiki.prefix || parsed.prefix,
        baseUrl: targetBaseUrl,
        apiEndpoint,
        articlePath,
        prefix: interwiki.prefix || parsed.prefix,
        emoji: null
    };

    // resolve nested interwiki links
    // the first prefix can point at a wiki whose own interwiki map contains the next prefix.
    const nestedPage = getInterwikiPrefix(resolvedPageName);
    if (nestedPage && placeholderCount === 1) {
        const resolvedNestedPage = await resolveInterwikiPage(resolvedPageName, targetWikiConfig, depth + 1);
        if (resolvedNestedPage) {
            return {
                wikiConfig: resolvedNestedPage.wikiConfig,
                pageName: `${resolvedNestedPage.pageName}${fragment ? `#${fragment}` : ''}`
            };
        }
    }

    // special pages do not appear in the regular page query.
    if (/^Special:/i.test(resolvedPageName)) {
        return {
            wikiConfig: targetWikiConfig,
            pageName: `${resolvedPageName}${fragment ? `#${fragment}` : ''}`
        };
    }

    // the interwiki map only describes a destination. confirm the actual page
    // exists there before treating the link as embeddable.
    const pageData = await getPageData(resolvedPageName, targetWikiConfig, { allowSearch: false });
    if (!pageData) return null;

    return {
        wikiConfig: targetWikiConfig,
        pageName: `${pageData.canonical}${fragment ? `#${fragment}` : ''}`
    };
}

async function fetchPageSections(pageTitle, wikiConfig) {
    const canonical = await findCanonicalTitle(pageTitle, wikiConfig) || pageTitle;
    const params = new URLSearchParams({ action: "parse", format: "json", prop: "sections", page: canonical });
    const res = await fetch(`${wikiConfig.apiEndpoint}?${params}`, { headers: { "User-Agent": getBotUserAgent() } });
    await assertJsonResponse(res);
    return (await res.json()).parse?.sections || [];
}

async function getSectionChoices(pageTitle, prefix, wikiConfig) {
    if (!pageTitle || !wikiConfig) return [];
    try {
        const sections = await fetchPageSections(pageTitle, wikiConfig);
        const search = String(prefix || "").toLowerCase();
        return sections
            .map(section => {
                const name = cleanSectionName(section.line);
                return { name, value: name };
            })
            .filter(choice => choice.name.toLowerCase().includes(search))
            .slice(0, 25);
    } catch (err) {
        console.warn("getSectionChoices failed:", err.message);
        return [];
    }
}

async function getSectionIndex(pageTitle, sectionName, wikiConfig) {
    try {
        const sections = await fetchPageSections(pageTitle, wikiConfig);
        if (!sections.length) return null;

        const requested = normalizeSectionName(sectionName);
        if (!requested) return null;

        const sectionData = sections.map(section => ({
            section,
            name: cleanSectionName(section.line),
            normalized: normalizeSectionName(section.line)
        }));

        const exactMatch = sectionData.find(item => item.normalized === requested);
        let match = exactMatch;

        if (!match) {
            const closest = sectionData
                .map(item => {
                    const distance = levenshteinDistance(requested, item.normalized);
                    const similarity = 1 - distance / Math.max(requested.length, item.normalized.length, 1);
                    const related = item.normalized.includes(requested) || requested.includes(item.normalized);
                    return { ...item, score: related ? Math.max(similarity, 0.75) : similarity };
                })
                .sort((left, right) => right.score - left.score)[0];

            // avoid returning an unrelated section for a completely invalid fragment.
            if (closest && closest.score >= 0.45) match = closest;
        }

        if (!match) return null;

        return {
            index: match.section.index,
            line: match.name
        };
    } catch (err) {
        console.error(`Failed to fetch section index for "${sectionName}" in "${pageTitle}":`, err.message);
        return null;
    }
}

async function getSectionContent(pageTitle, sectionName, wikiConfig) {
    const sectionInfo = await getSectionIndex(pageTitle, sectionName, wikiConfig);
    if (!sectionInfo) {
        console.warn(`Section "${sectionName}" not found in "${pageTitle}"`);
        return null;
    }

    const params = new URLSearchParams({
        action: "parse",
        format: "json",
        prop: "text",
        page: pageTitle,
        section: sectionInfo.index
    });

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        await assertJsonResponse(res);
        const json = await res.json();

        const html = json.parse?.text?.["*"];
        if (!html) return null;

        const $ = cheerio.load(html);
        const galleryItems = [];

        // the section parse includes subsections. keep only this section's own
        // content: cut at the first heading after the section's own heading.
        const root = $('.mw-parser-output').length ? $('.mw-parser-output') : $.root();
        const children = root.children().toArray();
        // newer mediawiki wraps headings in <div class="mw-heading mw-headingN">.
        const isHeading = element =>
            /^h[1-6]$/i.test(element.tagName || "") ||
            /(^|\s)mw-heading(\s|$)/.test(element.attribs?.class || "");
        let headings = 0;
        for (let i = 0; i < children.length; i++) {
            if (!isHeading(children[i])) continue;
            headings++;
            if (headings === 2) {
                for (const element of children.slice(i)) $(element).remove();
                break;
            }
        }
        // the section name is already shown elsewhere (links/title).
        const ownHeading = $("h1, h2, h3, h4, h5, h6").first();
        const headingWrapper = ownHeading.closest(".mw-heading");
        if (headingWrapper.length) headingWrapper.remove();
        else ownHeading.remove();

        $('ul.gallery .gallerybox').each((i, el) => {
            const $el = $(el);
            const img = $el.find('img').first();
            const video = $el.find('video').first();
            let src = img.attr('src') || video.attr('src') || video.find('source').first().attr('src');

            if (src) {
                if (src.startsWith('//')) src = 'https:' + src;
                else if (src.startsWith('/')) src = new URL(src, wikiConfig.baseUrl).href;

                // transform to full-size URL
                src = getFullSizeImageUrl(src);
                // SVGs can't be shown in a discord media gallery; use a PNG.
                src = getGalleryImageUrl(src);

                const caption = $el.find('.gallerytext').text().trim();
                galleryItems.push({ url: src, caption });
            }
        });

        // remove gallery from html to avoid duplicating captions in content
        if (galleryItems.length > 0) {
            $('ul.gallery').remove();
        }
        
        return {
            content: htmlToMarkdown(null, wikiConfig.baseUrl, $),
            displayTitle: sectionInfo.line,
            sectionName: sectionInfo.line,
            gallery: galleryItems.length > 0 ? galleryItems : null
        };
    } catch (err) {
        console.error(`Failed to fetch section content for "${pageTitle}#${sectionName}":`, err.message);
        return null;
    }
}

// --- discord embeds ---

function getPageUrl(title, wikiConfig) {
    const utmJoin = wikiConfig.articlePath.includes("?") ? "&" : "?";
    if (title === "Special:ContributionScores") {
        return `${wikiConfig.articlePath}Special:ContributionScores${utmJoin}utm_source=${encodeURIComponent(getBotName())}`;
    }

    const titleStr = String(title);
    const separator = titleStr.includes(" § ") ? " § " : "#";
    const index = titleStr.indexOf(separator);
    const pageOnly = index === -1 ? titleStr : titleStr.slice(0, index);
    const fragment = index === -1 ? undefined : titleStr.slice(index + separator.length);
    const anchor = fragment ? `#${encodeURIComponent(fragment.replace(/ /g, '_'))}` : '';
    return `${wikiConfig.articlePath}${encodeWikiTitle(pageOnly)}${utmJoin}utm_source=${encodeURIComponent(getBotName())}${anchor}`;
}

function getPageEditUrl(title, wikiConfig) {
    const pageTitle = String(title || "").split("#", 1)[0].trim();
    if (!pageTitle || /^special\s*:/i.test(pageTitle)) return null;

    const url = new URL(getPageUrl(pageTitle, wikiConfig));
    url.searchParams.delete("utm_source");
    url.searchParams.set("action", "edit");
    url.searchParams.set("utm_source", "4wiki");
    return url.href;
}

function buildPageEmbed(title, content, imageUrl, wikiConfig, gallery = null, buttonEmoji = null, guildId = null) {
    const container = newContainer(guildId);

    const hasContent = content && content !== "No content available.";
    const hasGallery = gallery && gallery.length > 0;
    // embed every item up to nine; anything beyond that goes behind the
    // overflow button. this is used by both the media gallery and the button.
    const galleryLimit = hasGallery ? Math.min(gallery.length, 9) : 0;

    const isOnlyGalleryHeader = hasContent && content.trim() === "## Gallery";
    const shouldShowTextSection = hasContent && !(isOnlyGalleryHeader && hasGallery);

    const showEmbed = shouldShowTextSection || hasGallery;
    let hasBody = false;

    if (showEmbed) {
        const mainSection = new SectionBuilder();

        if (shouldShowTextSection) {
            const hasImage = !hasGallery && typeof imageUrl === "string" && imageUrl.trim() !== "";
            if (hasImage) {
                mainSection.addTextDisplayComponents([new TextDisplayBuilder().setContent(content)]);
                mainSection.setThumbnailAccessory(thumbnail => thumbnail.setURL(imageUrl));
                container.addSectionComponents(mainSection);
            } else {
                container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
            }
            hasBody = true;
        }

        if (hasGallery) {
            const mediaGallery = new MediaGalleryBuilder();
            gallery.slice(0, galleryLimit).forEach(item => {
                const galleryItem = new MediaGalleryItemBuilder().setURL(item.url);
                if (item.caption) {
                    galleryItem.setDescription(item.caption.slice(0, 1000));
                }
                mediaGallery.addItems(galleryItem);
            });
            container.addMediaGalleryComponents(mediaGallery);
            hasBody = true;
        }
    }

    let actionRow = null;
    if (title) {
        try {
            const pageUrl = getPageUrl(title, wikiConfig);
            const titleString = String(title);
            const sectionSeparator = titleString.indexOf(" § ");
            const pageTitle = sectionSeparator === -1 ? titleString : titleString.slice(0, sectionSeparator);
            const sectionTitle = sectionSeparator === -1 ? null : titleString.slice(sectionSeparator + 3);

            const row = new ActionRowBuilder();
            const btn = new ButtonBuilder()
                .setLabel((title === "Special:ContributionScores" ? "View list" : pageTitle).slice(0, 80))
                .setStyle(ButtonStyle.Link)
                .setURL(getPageUrl(pageTitle, wikiConfig));

            const hasBucketMarker = /Bucket:/i.test(`${titleString}\n${content || ""}`);
            const emoji = safeEmoji(hasBucketMarker
                ? "1586318493509484627"
                : buttonEmoji || wikiConfig.emoji);
            if (emoji) {
                btn.setEmoji(emoji);
            }

            row.addComponents(btn);
            if (sectionTitle) {
                row.addComponents(new ButtonBuilder()
                    .setLabel(`§ ${sectionTitle}`.slice(0, 80))
                    .setStyle(ButtonStyle.Link)
                    .setURL(pageUrl));
            }
            if (hasGallery && gallery.length > galleryLimit) {
                row.addComponents(new ButtonBuilder()
                    .setLabel(`View ${gallery.length - galleryLimit} more`.slice(0, 80))
                    .setStyle(ButtonStyle.Link)
                    .setURL(pageUrl));
            }
            if (row.components.length > 0) actionRow = row;
        } catch (err) {
            console.warn("Failed to build link button:", err.message);
        }
    }

    // nothing but a button: send the button on its own, without a container.
    if (!hasBody && actionRow) return actionRow;
    if (actionRow) container.addActionRowComponents(actionRow);
    return container;
}

module.exports = {
    findCanonicalTitle,
    getPageData,
    getRedirectFragment,
    getSectionContent,
    getSectionChoices,
    getFullSizeImageUrl,
    getPageImageData,
    linkIntroductionPageName,
    resolveInterwikiPage,
    buildPageEmbed,
    getPageUrl,
    getPageEditUrl
};


