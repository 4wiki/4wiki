const cheerio = require("cheerio");
const { fetch, assertJsonResponse } = require("./utils.js");
const { getPageData } = require("./page.js");
const { getBotName, getBotUserAgent } = require("../bot/name.js");

// socials are read from the wiki being used (Fischipedia exposes the
// queryuserprofilev2 list; other wikis simply return nothing useful).
async function getUserSocials(username, wikiConfig) {
    if (!wikiConfig?.apiEndpoint) return null;
    try {
        const params = new URLSearchParams({ action: "query", format: "json", list: "queryuserprofilev2", user_name: username });
        const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(5000),
            validateDestination: true
        });
        if (!response.ok) return null;

        const json = await response.json();
        if (json.error) return null;

        // this extension returns query as an array.
        const entry = Array.isArray(json.query) ? json.query[0] : json.query;
        if (!entry || typeof entry !== "object") return null;
        // only useful when a discord social exists.
        return entry["profile-discord"] ? entry : null;
    } catch (error) {
        console.warn("Failed to fetch user socials:", error.message);
        return null;
    }
}

// the User talk namespace is named differently on each wiki language (for
// example "Benutzer Diskussion" on de.wikipedia), so ask the wiki for it and
// match on the language-independent canonical name.
const userTalkNamespaceCache = new Map();
const USER_TALK_NAMESPACE_TTL_MS = 60 * 60 * 1000;

async function getUserTalkNamespace(wikiConfig) {
    if (!wikiConfig?.apiEndpoint) return "User talk";
    const cached = userTalkNamespaceCache.get(wikiConfig.apiEndpoint);
    if (cached && Date.now() < cached.expiresAt) return cached.name;

    let name = "User talk";
    try {
        const params = new URLSearchParams({ action: "query", format: "json", meta: "siteinfo", siprop: "namespaces" });
        const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(5000),
            validateDestination: true
        });
        if (response.ok) {
            const namespaces = Object.values((await response.json()).query?.namespaces || {});
            const userTalk = namespaces.find(namespace => namespace?.canonical === "User talk");
            if (userTalk?.["*"]) name = userTalk["*"];
        }
    } catch (error) {
        console.warn("Failed to fetch User talk namespace:", error.message);
    }
    userTalkNamespaceCache.set(wikiConfig.apiEndpoint, { name, expiresAt: Date.now() + USER_TALK_NAMESPACE_TTL_MS });
    return name;
}

// Special:Block is localised too (for example "Sperren" on de.wikipedia), so
// ask the wiki for its special page aliases and match on the canonical name.
const blockSpecialPageCache = new Map();
const BLOCK_SPECIAL_PAGE_TTL_MS = 60 * 60 * 1000;

async function getBlockSpecialPageName(wikiConfig) {
    if (!wikiConfig?.apiEndpoint) return "Block";
    const cached = blockSpecialPageCache.get(wikiConfig.apiEndpoint);
    if (cached && Date.now() < cached.expiresAt) return cached.name;

    let name = "Block";
    try {
        const params = new URLSearchParams({ action: "query", format: "json", meta: "siteinfo", siprop: "specialpagealiases" });
        const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(5000),
            validateDestination: true
        });
        if (response.ok) {
            const aliases = (await response.json()).query?.specialpagealiases || [];
            const block = aliases.find(entry => entry?.realname === "Block");
            if (block?.aliases?.length) name = block.aliases[0];
        }
    } catch (error) {
        console.warn("Failed to fetch Block special page name:", error.message);
    }
    blockSpecialPageCache.set(wikiConfig.apiEndpoint, { name, expiresAt: Date.now() + BLOCK_SPECIAL_PAGE_TTL_MS });
    return name;
}

// user groups the wiki defines (for the user lookup configuration modal).
const userGroupsCache = new Map();
const USER_GROUPS_TTL_MS = 60 * 60 * 1000;

async function getWikiUserGroups(wikiConfig) {
    if (!wikiConfig?.apiEndpoint) return [];
    const cached = userGroupsCache.get(wikiConfig.apiEndpoint);
    if (cached && Date.now() < cached.expiresAt) return cached.groups;

    try {
        const params = new URLSearchParams({ action: "query", format: "json", meta: "siteinfo", siprop: "usergroups" });
        const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(5000),
            validateDestination: true
        });
        if (!response.ok) return [];
        const json = await response.json();
        const groups = (json.query?.usergroups || [])
            .map(group => String(group.name || "").trim())
            // these are never displayed or offered as filter options.
            .filter(name => name && !["*", "user", "temp", "checkuser", "suppress", "no-ipinfo"].includes(name));
        userGroupsCache.set(wikiConfig.apiEndpoint, { groups, expiresAt: Date.now() + USER_GROUPS_TTL_MS });
        return groups;
    } catch (error) {
        console.warn("Failed to fetch wiki user groups:", error.message);
        return [];
    }
}

async function getUserProfile(username, wikiConfig, { excludeImplicitGroups = true, hiddenGroups = [] } = {}) {    const normalized = String(username).trim().replace(/^User\s*:\s*/i, "").replace(/^@/, "");
    if (!normalized) return null;
    const usernamePath = encodeURIComponent(normalized.replace(/\s+/g, "_"));
    const params = new URLSearchParams({ action: "query", format: "json", list: "users", ususers: normalized, usprop: "groups|implicitgroups|editcount" });
    try {
        const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, { headers: { "User-Agent": getBotUserAgent() }, validateDestination: true });
        if (!response.ok) return null;
        await assertJsonResponse(response);
        const user = (await response.json()).query?.users?.[0];
        if (!user || user.invalid !== undefined || user.userid === 0) return null;
        let avatarUrl = null;
        try {
            const profileUrl = `${wikiConfig.articlePath}User:${usernamePath}`;
        const profileResponse = await fetch(profileUrl, { headers: { "User-Agent": getBotUserAgent() }, validateDestination: true });
            if (profileResponse.ok) {
                const $profile = cheerio.load(await profileResponse.text());
                avatarUrl = $profile("img.profile-avatar-image").first().attr("src") || null;
                if (avatarUrl?.startsWith("//")) avatarUrl = `https:${avatarUrl}`;
                else if (avatarUrl?.startsWith("/")) avatarUrl = new URL(avatarUrl, wikiConfig.baseUrl).href;
            }
        } catch (err) { console.warn("Failed to fetch profile avatar:", err.message); }
        const page = await getPageData(`User:${normalized}`, wikiConfig);
        const socials = await getUserSocials(user.name || normalized, wikiConfig);
        const profileUrl = `${wikiConfig.articlePath}User:${usernamePath}`;
        const fallback = { bureaucrat: "Bureaucrat", "interface-admin": "Interface administrator", sysop: "Administrator", autoconfirmed: "Autoconfirmed", confirmed: "Confirmed", bot: "Bot" };
        const explicitGroups = Array.isArray(user.groups) ? user.groups : [];
        const implicitGroups = Array.isArray(user.implicitgroups) ? user.implicitgroups : [];
        const combinedGroups = excludeImplicitGroups
            // a group that's also implicit is still an implicit membership.
            ? explicitGroups.filter(group => !implicitGroups.includes(group))
            : [...new Set([...explicitGroups, ...implicitGroups])];
        const visibleGroups = combinedGroups.filter(group =>
            !["*", "user"].includes(group) && !hiddenGroups.includes(group)
        );
        const labels = {};
        if (visibleGroups.length) {
            try {
                const labelParams = new URLSearchParams({ action: "query", format: "json", meta: "allmessages", ammessages: visibleGroups.map(group => `group-${group}-member`).join("|"), amlang: "content" });
        const labelResponse = await fetch(`${wikiConfig.apiEndpoint}?${labelParams}`, { headers: { "User-Agent": getBotUserAgent() }, validateDestination: true });
        await assertJsonResponse(labelResponse);
        const messages = (await labelResponse.json()).query?.allmessages || [];
                Object.assign(labels, Object.fromEntries(messages.filter(message => message['*'] && !message['*'].includes("⧼")).map(message => [message.name, message['*']])));
            } catch (err) { console.warn("Failed to fetch on-wiki group labels:", err.message); }
        }
        const clean = label => String(label).replace(/\{\{\s*GENDER\s*:\s*[^|}]+\|([^{}]*)\}\}/gi, "$1").replace(/\{\{[^{}]*\}\}/g, "").trim().replace(/[-_]+/g, " ").toLowerCase();
        const groups = visibleGroups.map(group => clean(labels[`group-${group}-member`] || fallback[group] || group)).map((group, index) => index === 0 ? group.charAt(0).toUpperCase() + group.slice(1) : group);
        const contribsUsernamePath = encodeURIComponent(String(user.name || normalized).replace(/\s+/g, "_"));
        const userTalkNamespace = await getUserTalkNamespace(wikiConfig);
        const userTalkUrl = `${wikiConfig.articlePath}${encodeURIComponent(userTalkNamespace.replace(/\s+/g, "_"))}:${contribsUsernamePath}`;
        const blockSpecialPage = await getBlockSpecialPageName(wikiConfig);
        const blockUrl = `${wikiConfig.articlePath}Special:${encodeURIComponent(blockSpecialPage.replace(/\s+/g, "_"))}/${contribsUsernamePath}`;
        return { username: user.name || normalized, groups: [...new Set(groups)], editCount: Number.isFinite(Number(user.editcount)) ? Number(user.editcount) : null, avatarUrl, profileUrl, contribsUrl: `${wikiConfig.articlePath}Special:Contributions/${contribsUsernamePath}`, userTalkUrl, blockUrl, content: page?.extract || "", socials, discordUsername: socials?.["profile-discord"] || null };
    } catch (err) { console.warn("getUserProfile failed:", err.message); return null; }
}

module.exports = { getUserProfile, getUserSocials, getWikiUserGroups };
