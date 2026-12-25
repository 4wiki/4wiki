const { fetch, assertJsonResponse } = require("./utils/index.js");
const { getBotUserAgent } = require("../bot/name.js");

const CATEGORY_MEMBER_MAX_PAGES = 5;
const CATEGORY_OPERATION_TIMEOUT_MS = 15_000;

function categoryRequestOptions(deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("category lookup exceeded its time limit");
    return {
        headers: { "User-Agent": getBotUserAgent() },
        signal: AbortSignal.timeout(remaining)
    };
}

// redirect: true = only redirects, false = only non-redirects, null = both.
async function getRandomPage(wikiConfig, { redirect = null } = {}) {
    const params = new URLSearchParams({ action: "query", format: "json", list: "random", rnnamespace: "0", rnlimit: "1" });
    if (redirect === true) params.set("rnfilterredir", "redirects");
    else if (redirect === false) params.set("rnfilterredir", "nonredirects");

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, { headers: { "User-Agent": getBotUserAgent() } });
        if (!res.ok) return null;
        await assertJsonResponse(res);
        return (await res.json()).query?.random?.[0]?.title || null;
    } catch (err) {
        console.warn("getRandomPage failed:", err.message);
        return null;
    }
}

async function getRandomRootPage(wikiConfig) {
    const params = new URLSearchParams({ action: "query", format: "json", list: "random", rnnamespace: "0", rnlimit: "10" });

    try {
        for (let attempt = 0; attempt < 3; attempt++) {
            const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, { headers: { "User-Agent": getBotUserAgent() } });
            if (!res.ok) return null;
            await assertJsonResponse(res);

            const rootPage = (await res.json()).query?.random?.find(page => !page.title.includes("/"));
            if (rootPage) return rootPage.title;
        }
    } catch (err) {
        console.warn("getRandomRootPage failed:", err.message);
    }

    return null;
}

// a random page that belongs to a category (Special:RandomInCategory).
async function getRandomCategoryMember(categoryTitle, wikiConfig) {
    const name = String(categoryTitle || "").trim().replace(/_/g, " ").replace(/^Category:\s*/i, "");
    if (!name) return null;
    const deadline = Date.now() + CATEGORY_OPERATION_TIMEOUT_MS;

    // Sample a bounded prefix so a large or malformed category cannot keep a
    // random-page request running indefinitely.
    const pickMember = async categoryName => {
        // underscores keep titles with spaces exact.
        const title = `Category:${categoryName}`.replace(/ /g, "_");
        let cmcontinue = null;
        const seenContinuations = new Set();
        let chosen = null;
        let seen = 0;
        for (let page = 0; page < CATEGORY_MEMBER_MAX_PAGES; page++) {
            const params = new URLSearchParams({
                action: "query",
                format: "json",
                list: "categorymembers",
                cmtitle: title,
                cmlimit: "500",
                cmprop: "title|type"
            });
            if (cmcontinue) params.set("cmcontinue", cmcontinue);
            const res = await fetch(
                `${wikiConfig.apiEndpoint}?${params.toString()}`,
                categoryRequestOptions(deadline)
            );
            if (!res.ok) return null;
            await assertJsonResponse(res);
            const json = await res.json();
            for (const member of json.query?.categorymembers || []) {
                // a subcategory would just show another category page.
                if (member.type === "subcat" || /^Category:/i.test(member.title)) continue;
                seen++;
                if (Math.random() < 1 / seen) chosen = member.title;
            }
            const next = json.continue?.cmcontinue || null;
            if (next && seenContinuations.has(next)) return null;
            if (next) seenContinuations.add(next);
            cmcontinue = next;
            if (!cmcontinue) break;
        }
        return chosen;
    };

    try {
        const category = await resolveCategoryName(name, wikiConfig, deadline);
        // null means several categories differ only by capitalisation, so
        // there is no safe one to pick.
        if (!category) return null;

        return await pickMember(category);
    } catch (err) {
        console.warn("getRandomCategoryMember failed:", err.message);
        return null;
    }
}

async function findCanonicalCategory(name, wikiConfig, deadline) {
    const firstWord = name.split(/\s+/)[0];
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "allcategories",
        acprefix: firstWord,
        aclimit: "500"
    });
    const res = await fetch(
        `${wikiConfig.apiEndpoint}?${params.toString()}`,
        deadline === undefined
            ? { headers: { "User-Agent": getBotUserAgent() } }
            : categoryRequestOptions(deadline)
    );
    if (!res.ok) return null;
    const categories = (await res.json()).query?.allcategories || [];
    const names = categories.map(category => String(category.name ?? category.category ?? category["*"] ?? ""));
    return names.find(categoryName => categoryName.toLowerCase() === name.toLowerCase()) || null;
}

// every category name on a wiki, cached: one list answers any
// Special:RandomInCategory link for a while.
const CATEGORY_LIST_CACHE = new Map();
const CATEGORY_LIST_TTL_MS = 10 * 60 * 1000;
const CATEGORY_LIST_PAGE_SIZE = "500";
// stop after this many pages so a huge wiki is not read in full.
const CATEGORY_LIST_MAX_PAGES = 5;

async function getCategoryNames(wikiConfig, deadline) {
    const key = wikiConfig.apiEndpoint || wikiConfig.baseUrl;
    const cached = CATEGORY_LIST_CACHE.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.names;
    if (cached) CATEGORY_LIST_CACHE.delete(key);

    const names = [];
    let continueParams = {};
    let complete = false;

    try {
        for (let page = 0; page < CATEGORY_LIST_MAX_PAGES; page++) {
            const params = new URLSearchParams({
                action: "query",
                format: "json",
                list: "allcategories",
                aclimit: CATEGORY_LIST_PAGE_SIZE,
                ...continueParams
            });
            const res = await fetch(
                `${wikiConfig.apiEndpoint}?${params.toString()}`,
                deadline === undefined
                    ? { headers: { "User-Agent": getBotUserAgent() } }
                    : categoryRequestOptions(deadline)
            );
            if (!res.ok) return null;
            await assertJsonResponse(res);
            const json = await res.json();
            for (const category of json.query?.allcategories || []) {
                names.push(String(category.name ?? category.category ?? category["*"] ?? ""));
            }
            continueParams = json.continue;
            if (!continueParams) {
                complete = true;
                break;
            }
        }
    } catch (err) {
        console.warn("getCategoryNames failed:", err.message);
        return null;
    }

    // a partial list can't tell whether a name exists in several spellings.
    const value = complete ? names : null;
    CATEGORY_LIST_CACHE.set(key, { names: value, expiresAt: Date.now() + CATEGORY_LIST_TTL_MS });
    return value;
}

// MediaWiki ignores the case of a title's first letter, so that much of a
// match is always exact.
function sameCategoryTitle(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    return a.slice(1) === b.slice(1) && a[0].toLowerCase() === b[0].toLowerCase();
}

// the category a typed name means: an exact title first, then the permitted
// first-letter case difference, then any unique case-insensitive match. an
// ambiguous result is rejected instead of returning the first match.
async function resolveCategoryName(name, wikiConfig, deadline) {
    const names = await getCategoryNames(wikiConfig, deadline);
    if (names === null) {
        // no full list: fall back to fixing up the capitalisation from the
        // category index, then to the exact title.
        return await findCanonicalCategory(name, wikiConfig, deadline) || name;
    }

    if (names.includes(name)) return name;

    const sameTitle = names.filter(categoryName => sameCategoryTitle(categoryName, name));
    if (sameTitle.length === 1) return sameTitle[0];
    if (sameTitle.length > 1) return null;

    const matches = names.filter(categoryName => categoryName.toLowerCase() === name.toLowerCase());
    if (matches.length === 1) return matches[0];
    // several categories share this name up to capitalisation: ambiguous.
    if (matches.length > 1) return null;
    return name;
}

module.exports = { getRandomPage, getRandomRootPage, getRandomCategoryMember };
