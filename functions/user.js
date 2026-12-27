const cheerio = require("cheerio");
const { fetch, assertJsonResponse, truncateToParagraphs } = require("./utils/index.js");
const { getPageData } = require("./page.js");
const { getUserLookupConfig } = require("./serverConfig.js");
const { getBotName, getBotUserAgent } = require("../bot/name.js");
const { newContainer } = require("./container.js");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, CheckboxBuilder, LabelBuilder, SectionBuilder, TextDisplayBuilder } = require("discord.js");
const { registerPanelModal } = require("../bot/panel/registry.js");
const { checkboxGroup, MAX_CHECKBOX_OPTIONS } = require("../bot/panel/fields.js");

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
        // keep the profile whenever any supported social account is present.
        const hasSocial = ["profile-discord", "profile-twitter", "profile-roblox", "profile-youtube", "profile-github"]
            .some(key => typeof entry[key] === "string" && entry[key].trim());
        return hasSocial ? entry : null;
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

async function getUserProfile(username, wikiConfig, { excludeImplicitGroups = true, hiddenGroups = [] } = {}) {
    const normalized = String(username).trim().replace(/^User\s*:\s*/i, "").replace(/^@/, "");
    if (!normalized) return null;
    const usernamePath = encodeURIComponent(normalized.replace(/\s+/g, "_"));
    const profileUrl = `${wikiConfig.articlePath}User:${usernamePath}`;
    const params = new URLSearchParams({ action: "query", format: "json", list: "users", ususers: normalized, usprop: "groups|implicitgroups|editcount|registration" });
    try {
        const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, { headers: { "User-Agent": getBotUserAgent() }, validateDestination: true });
        if (!response.ok) return null;
        await assertJsonResponse(response);
        const user = (await response.json()).query?.users?.[0];
        if (!user || user.invalid !== undefined || user.userid === 0) return null;
        const registrationDate = Date.parse(user.registration || "");
        const registrationTimestamp = Number.isFinite(registrationDate)
            ? Math.floor(registrationDate / 1000)
            : null;

        let avatarUrl = null;
        try {
            const profileResponse = await fetch(profileUrl, { headers: { "User-Agent": getBotUserAgent() }, validateDestination: true });
            if (profileResponse.ok) {
                const $profile = cheerio.load(await profileResponse.text());
                avatarUrl = $profile("img.profile-avatar-image").first().attr("src") || null;
                if (avatarUrl?.startsWith("//")) avatarUrl = `https:${avatarUrl}`;
                else if (avatarUrl?.startsWith("/")) avatarUrl = new URL(avatarUrl, wikiConfig.baseUrl).href;
            }
        } catch (err) {
            console.warn("Failed to fetch profile avatar:", err.message);
        }

        const page = await getPageData(`User:${normalized}`, wikiConfig);
        const socials = await getUserSocials(user.name || normalized, wikiConfig);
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
            } catch (err) {
                console.warn("Failed to fetch on-wiki group labels:", err.message);
            }
        }

        const clean = label => String(label)
            .replace(/\{\{\s*GENDER\s*:\s*[^|}]+\|([^{}]*)\}\}/gi, "$1")
            .replace(/\{\{[^{}]*\}\}/g, "")
            .trim()
            .replace(/[-_]+/g, " ")
            .toLowerCase();
        const groups = visibleGroups
            .map(group => clean(labels[`group-${group}-member`] || fallback[group] || group))
            .map((group, index) => index === 0 ? group.charAt(0).toUpperCase() + group.slice(1) : group);

        const contribsUsernamePath = encodeURIComponent(String(user.name || normalized).replace(/\s+/g, "_"));
        const userTalkNamespace = await getUserTalkNamespace(wikiConfig);
        const userTalkUrl = `${wikiConfig.articlePath}${encodeURIComponent(userTalkNamespace.replace(/\s+/g, "_"))}:${contribsUsernamePath}`;
        const blockSpecialPage = await getBlockSpecialPageName(wikiConfig);
        const blockUrl = `${wikiConfig.articlePath}Special:${encodeURIComponent(blockSpecialPage.replace(/\s+/g, "_"))}/${contribsUsernamePath}`;

        return {
            username: user.name || normalized,
            groups: [...new Set(groups)],
            editCount: Number.isFinite(Number(user.editcount)) ? Number(user.editcount) : null,
            registrationTimestamp,
            avatarUrl,
            profileUrl,
            contribsUrl: `${wikiConfig.articlePath}Special:Contributions/${contribsUsernamePath}`,
            userTalkUrl,
            blockUrl,
            content: page?.extract || "",
            socials,
            discordUsername: socials?.["profile-discord"] || null
        };
    } catch (err) {
        console.warn("getUserProfile failed:", err.message);
        return null;
    }
}

function buildUserEmbed(profile, wikiConfig, discordId = null, guildId = null) {
    const container = newContainer(guildId);
    const groupText = profile.groups.length > 1
        ? `${profile.groups.slice(0, -1).join(", ")} & ${profile.groups.at(-1)}`
        : profile.groups[0] || "";
    const groupLine = groupText ? `-# ${groupText}` : "";
    const registrationLine = Number.isFinite(profile.registrationTimestamp)
        ? `-# Registered <t:${profile.registrationTimestamp}:D> · account age <t:${profile.registrationTimestamp}:R>`
        : "";
    const heading = discordId
        ? `## <@${discordId}>`
        : `## [@${profile.username}](${profile.profileUrl})`;
    const content = [
        heading,
        groupLine,
        registrationLine,
        profile.content ? truncateToParagraphs(profile.content, 2, 500) : ""
    ].filter(Boolean).join("\n");

    const section = new SectionBuilder();
    section.addTextDisplayComponents([new TextDisplayBuilder().setContent(content)]);
    if (profile.avatarUrl) {
        section.setThumbnailAccessory(thumbnail => thumbnail.setURL(profile.avatarUrl));
        container.addSectionComponents(section);
    } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
    }

    // Socials from the wiki's user profile extension, in an overflow menu.
    const socials = profile.socials || {};
    const socialValue = key => {
        const value = socials[key];
        return typeof value === "string" && value.trim() ? value.trim() : null;
    };
    const socialItems = [];

    const twitter = socialValue("profile-twitter");
    if (twitter) {
        socialItems.push({
            type: 26, // ComponentType.MenuActionItem
            label: "Twitter",
            style: 3, // MenuActionItemStyle.Link
            url: `https://x.com/${twitter.replace(/^@/, "")}`,
            emoji: { id: "1583581037743833088", name: "twitter" }
        });
    }
    const roblox = socialValue("profile-roblox");
    if (roblox) {
        socialItems.push({
            type: 26, // ComponentType.MenuActionItem
            label: "Roblox",
            style: 3, // MenuActionItemStyle.Link
            url: `https://www.roblox.com/users/profile?username=${encodeURIComponent(roblox)}`,
            emoji: { id: "1583581040499232901", name: "roblox" }
        });
    }
    const youtube = socialValue("profile-youtube");
    if (youtube) {
        socialItems.push({
            type: 26, // ComponentType.MenuActionItem
            label: "YouTube",
            style: 3, // MenuActionItemStyle.Link
            url: youtube.startsWith("@") ? `https://www.youtube.com/${youtube}` : `https://www.youtube.com/@${youtube}`,
            emoji: { id: "1583581380535787620", name: "youtube" }
        });
    }
    const github = socialValue("profile-github");
    if (github) {
        socialItems.push({
            type: 26, // ComponentType.MenuActionItem
            label: "GitHub",
            style: 3, // MenuActionItemStyle.Link
            url: `https://github.com/${github.replace(/^@/, "")}`,
            emoji: { id: "1583942291041550437", name: "github" }
        });
    }
    const appendUtm = rawUrl => {
        const sep = rawUrl.includes("?") ? "&" : "?";
        return `${rawUrl}${sep}utm_source=${encodeURIComponent(getBotName())}`;
    };
    const row = new ActionRowBuilder();
    const button = new ButtonBuilder()
        .setLabel(`User:${profile.username}`.slice(0, 80))
        .setStyle(ButtonStyle.Link)
        .setURL(appendUtm(profile.profileUrl));
    if (wikiConfig.emoji) button.setEmoji(wikiConfig.emoji);
    row.addComponents(button);
    if (Number.isFinite(profile.editCount)) {
        row.addComponents(new ButtonBuilder()
            .setLabel(`${profile.editCount.toLocaleString('en-US')} edits`.slice(0, 80))
            .setStyle(ButtonStyle.Link)
            .setURL(appendUtm(profile.contribsUrl)));
    }
    // User talk always comes first, in its own group ahead of the socials.
    const overflowGroups = [{
        components: [{
            type: 26, // ComponentType.MenuActionItem
            label: "User talk",
            style: 3, // MenuActionItemStyle.Link
            url: profile.userTalkUrl
        }, {
            type: 26, // ComponentType.MenuActionItem
            label: "Block",
            style: 3, // MenuActionItemStyle.Link
            url: profile.blockUrl,
            emoji: { name: "🚫" }
        }]
    }];
    if (socialItems.length > 0) {
        overflowGroups.push({
            label: "Socials",
            // the menu allows 8 items across all groups, and User talk and Block take two.
            components: socialItems.slice(0, 6)
        });
    }
    // discord.js has no builders for overflow menus yet, so pass the raw json.
    row.addComponents({
        toJSON: () => ({ type: 25, groups: overflowGroups }) // ComponentType.OverflowMenu
    });
    container.addActionRowComponents(row);
    return container;
}

// the user lookup editor belongs to the user profile feature.
registerPanelModal("userlookup", (guild, { modal, modalId, getUserGroupOptions, userGroupSnapshots }) => {
    const lookup = getUserLookupConfig(guild.id);
    const options = getUserGroupOptions(guild.id);
    // discord allows 10 options per checkbox group and 5 components per
    // modal, so the list continues in extra groups (4 groups max).
    const chunks = [];
    for (let index = 0; index < options.length && chunks.length < 4; index += MAX_CHECKBOX_OPTIONS) {
        chunks.push(options.slice(index, index + MAX_CHECKBOX_OPTIONS));
    }

    const labels = [
        new LabelBuilder().setLabel("Exclude implicit groups").setCheckboxComponent(
            new CheckboxBuilder().setCustomId("excludeImplicit").setDefault(lookup.excludeImplicitGroups)
        )
    ];
    chunks.forEach((chunk, index) => {
        labels.push(
            new LabelBuilder()
                .setLabel(index === 0 ? "Groups to show" : `Groups to show (${index + 1})`)
                .setDescription(`From the wiki (${index === 0 ? "max 10 each" : "continued"})`)
                .setCheckboxGroupComponent(
                    checkboxGroup({
                        id: `groups${index}`,
                        options: chunk.map(group => ({
                            label: group.label,
                            value: group.value,
                            default: !lookup.hiddenGroups.includes(group.value)
                        }))
                    })
                )
        );
    });
    // remember exactly what was shown for this modal instance.
    const nonce = String(modalId || "").split(":").pop();
    if (nonce) {
        const now = Date.now();
        for (const [key, value] of userGroupSnapshots) {
            if (now - value.createdAt > 15 * 60 * 1000) userGroupSnapshots.delete(key);
        }
        while (userGroupSnapshots.size >= 500) {
            userGroupSnapshots.delete(userGroupSnapshots.keys().next().value);
        }
        userGroupSnapshots.set(nonce, {
            groups: chunks.flat().map(group => group.value),
            createdAt: now
        });
    }
    modal.setTitle("User lookup").addLabelComponents(labels);
    return modal;
});

module.exports = { getUserProfile, getUserSocials, getWikiUserGroups, buildUserEmbed };
