const { findCanonicalTitle, getPageData, getSectionContent, getSectionChoices, linkIntroductionPageName, resolveInterwikiPage, buildPageEmbed, getPageUrl, getPageEditUrl } = require("../functions/page.js");
const { getRandomPage, getRandomRootPage, getRandomCategoryMember } = require("../functions/random.js");
const { getUserProfile, buildUserEmbed } = require("../functions/user.js");
const { getEditCountExtensionStatus, getUserEditCounts, buildEditCountContainer } = require("../functions/editCountNeue.js");
const {
    getHeatmapConfig,
    createEditCountHeatmapButton,
    attachEditCountBackView,
    setHeatmapMessageId,
    showHeatmapDirect,
    handleHeatmapInteraction,
    canUseHeatmapOnWiki,
    makeErrorMessage: heatmapErrorMessage
} = require("../functions/heatmap.js");
const { getWikiStats, buildWikiStatsContainer } = require("../functions/wikiStats.js");
const { handleFileRequest } = require("../functions/file.js");
const { handleContribScoresRequest } = require("../functions/contribs.js");
const { handleSpeedrunRequest, SB64_VARIABLES, SB64_DEFAULTS, SR_CATEGORY_IDS, SR_VARIABLES, SR_DEFAULTS, UTG_VARIABLES } = require("../integrations/speedrun/speedrun.js");
const { findOutfit, getOutfitChoices, buildOutfitResponse } = require("../exclusive/utgwiki/cosmetic.js");
const { resolveGameInput, searchRobloxGames, fetchRobloxGame, buildGameMessage, fetchUniversePlaces, fetchPlaceIcon, buildPlaceDetailsMessage } = require("../functions/robloxGame.js");
const { handleAdminInteraction, buildModal } = require("./adminPanel.js");
const { handleUploadInteraction } = require("../exclusive/doorswiki/uploadfile.js");
const { getWikiChoicesFor } = require("./commands.js");
const { getServerCommandEnabled, isSpeedrunGameEnabled, getEnabledWikiKeys, getDefaultWikiKey, getServerWiki, getServerWikis, getServerWikiMap, getServerConfig, getSavedConfig, getContribsEmoji, getGameShortcuts, getUserLookupConfig, getInterwikiRoles, getServerFeature, isWikiEnabled } = require("../functions/serverConfig.js");
const { WIKIS, NOT_FOUND_DELETE_MS, COSMETIC } = require("../config.js");
const { getBotUserAgent } = require("./name.js");
const { fetch, truncateToParagraphs: truncateContentToParagraphs, markEmojiInvalid } = require("../functions/utils/index.js");
const { isPrivateAddress, assertPublicDestination } = require("../functions/utils/net.js");
const {
    editInlineCard,
    deleteInlineCard,
    getInlineCardPublication
} = require("../functions/inlineCardPublication.js");
const { prepareVideoThumbnail, convertVideoBufferToAnimatedWebp, convertVideoToAnimatedWebp } = require("../functions/videoThumbnail.js");

const { ButtonBuilder, ButtonStyle, ActionRowBuilder, AttachmentBuilder, MessageFlags } = require("discord.js");

const MAX_WIKI_DISCOVERY_BYTES = 64 * 1024;
const MAX_AUTOCOMPLETE_RESPONSE_BYTES = 128 * 1024;
const NOT_FOUND_DELETE_ATTEMPTS = 3;

const responseMap = new Map();
const botToAuthorMap = new Map();
const SINGLE_WIKI_KEY = Object.keys(WIKIS).length === 1 ? Object.keys(WIKIS)[0] : null;

function isContribScoreEnabled(guildId) {
    // dms have no server configuration, and /contribs is registered there.
    if (!guildId) return true;
    return getServerCommandEnabled(guildId, 'contribs') && getServerFeature(guildId, 'contributionScores');
}

function getStringOption(interaction, name) {
    try {
        return interaction.options.getString(name);
    } catch {
        return null;
    }
}

function getInteractionWikiKey(interaction, allowRandom = false) {
    const requested = getStringOption(interaction, 'wiki');
    if (requested && String(requested).trim()) return String(requested).trim();

    const wikiMap = getServerWikiMap(interaction.guildId);
    for (const channelId of [interaction.channelId, interaction.channel?.parentId]) {
        const mappedWikiKey = channelId && wikiMap[channelId];
        if (mappedWikiKey && isWikiEnabled(interaction.guildId, mappedWikiKey)) return mappedWikiKey;
    }
    const serverDefault = getDefaultWikiKey(interaction.guildId);
    if (serverDefault) return serverDefault;
    return SINGLE_WIKI_KEY || (allowRandom ? nextRandomWikiKey(interaction.guildId) : null);
}

function getHeatmapWikiKey(guildId, wikiConfig) {
    const defaultKey = getDefaultWikiKey(guildId);
    if (getServerWiki(guildId, defaultKey)?.apiEndpoint === wikiConfig?.apiEndpoint) return defaultKey;
    return getEnabledWikiKeys(guildId).find(key =>
        getServerWiki(guildId, key)?.apiEndpoint === wikiConfig?.apiEndpoint
    ) || null;
}

function getEphemeralReplyOptions(interaction) {
    return interaction.options.getBoolean('ephemeral') ? { flags: MessageFlags.Ephemeral } : {};
}

function getWikiDisplayName(wikiConfig) {
    return String(wikiConfig.name || '').replace(/\s+Wiki$/i, '');
}

function getCreatePageLink(pageName, wikiConfig) {
    const url = getPageEditUrl(pageName, wikiConfig);
    return url ? `[**Create one?**](<${url}>)` : null;
}

function nextRandomWikiKey(guildId) {
    const enabled = getEnabledWikiKeys(guildId);
    const keys = enabled.length ? enabled : Object.keys(WIKIS);
    return keys[Math.floor(Math.random() * keys.length)];
}

// suggested wiki hosts for the url option (autocomplete only; any URL works).
const WIKI_URL_SUGGESTIONS = [
    "tagging.wiki", "farm.miraheze.org", "fischipedia.org", "sb64.conecorp.cc", "sr.conecorp.cc",
    "abj.conecorp.cc", "doorsgame.wiki", "zh.doorsgame.wiki", "pt-br.doorsgame.wiki",
    "fr.doorsgame.wiki", "pl.doorsgame.wiki", "de.doorsgame.wiki", "ru.doorsgame.wiki",
    "wiki.blockate.com", "housing.miraheze.org", "sewh.miraheze.org", "cafe.miraheze.org"
];

function isPublicHostname(host) {
    const lower = String(host || "").toLowerCase();
    if (!lower || lower === "localhost" || lower.endsWith(".localhost") ||
        lower.endsWith(".local") || lower.endsWith(".internal")) return false;
    // ip literals (v4, v6 or v4-mapped) are classified like any other destination.
    return !isPrivateAddress(lower);
}

async function readBoundedJsonResponse(response, maxBytes, requireJsonContentType = false) {
    const contentType = response.headers.get("content-type") || "";
    if (requireJsonContentType && !/json/i.test(contentType)) {
        throw new Error("The wiki returned a non-JSON response.");
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        response.body?.cancel?.()?.catch?.(() => {});
        response.body?.destroy?.();
        throw new Error("The wiki response exceeded its size limit.");
    }

    let body;
    if (response.body && typeof response.body[Symbol.asyncIterator] === "function") {
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += buffer.length;
            if (size > maxBytes) {
                response.body.destroy?.();
                throw new Error("The wiki response exceeded its size limit.");
            }
            chunks.push(buffer);
        }
        body = Buffer.concat(chunks);
    } else if (typeof response.json === "function") {
        body = Buffer.from(JSON.stringify(await response.json()));
    } else {
        body = Buffer.from(await response.arrayBuffer());
    }
    if (body.length > maxBytes) throw new Error("The wiki response exceeded its size limit.");
    return JSON.parse(body.toString("utf8"));
}

const articlePathCache = new Map();
const ARTICLE_PATH_CACHE_MS = 6 * 60 * 60 * 1000;

// dms (and private channels) take a wiki URL instead of a preset key.
function wikiFromUrl(rawUrl) {
    const cleaned = String(rawUrl || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    const host = cleaned.split("/")[0].toLowerCase();
    if (!host) return null;
    // validate the hostname without its port (or IPv6 brackets) so
    // "127.0.0.1:8080" is still recognised as a private destination.
    const hostname = host
        .replace(/^(\[[^\]]+\])(?::\d+)?$/, "$1")
        .replace(/:\d+$/, "");
    // only public destinations are allowed for URL-derived wikis.
    if (!isPublicHostname(hostname)) return null;

    const match = Object.values(WIKIS).find(wiki => {
        try {
            return new URL(wiki.baseUrl).host.toLowerCase() === host;
        } catch {
            return false;
        }
    });
    if (match) return match;

    const cached = articlePathCache.get(host);
    const cachedArticlePath = cached && Date.now() < cached.expiresAt ? cached.articlePath : null;
    const cachedApiEndpoint = cached && Date.now() < cached.expiresAt ? cached.apiEndpoint : null;

    return {
        name: host,
        baseUrl: `https://${host}`,
        apiEndpoint: cachedApiEndpoint || `https://${host}/w/api.php`,
        articlePath: cachedArticlePath || `https://${host}/`,
        prefix: host.split(".")[0].slice(0, 16),
        _fromUrlHost: cachedArticlePath ? null : host
    };
}

async function resolveWikiArticlePath(wikiConfig) {
    if (!wikiConfig?._fromUrlHost) return wikiConfig;
    const host = wikiConfig._fromUrlHost;
    const cached = articlePathCache.get(host);
    if (cached && Date.now() < cached.expiresAt) {
        return { ...wikiConfig, articlePath: cached.articlePath, apiEndpoint: cached.apiEndpoint };
    }

    for (const apiPath of ["/w/api.php", "/api.php"]) {
        const apiEndpoint = `https://${host}${apiPath}`;
        try {
            const res = await fetch(`${apiEndpoint}?action=query&meta=siteinfo&siprop=general&format=json&formatversion=2`, {
                headers: { "User-Agent": getBotUserAgent() },
                signal: AbortSignal.timeout(3000),
                validateDestination: true,
                logLabel: "resolveWikiArticlePath"
            });
            if (!res.ok) continue;
            const general = (await readBoundedJsonResponse(res, MAX_WIKI_DISCOVERY_BYTES)).query?.general;
            if (!general) continue;
            let server = String(general.server || `https://${host}`).replace(/\/+$/, "");
            if (server.startsWith("//")) server = `https:${server}`;
            await assertPublicDestination(server);
            let articlePath = String(general.articlepath || "/").replace(/\$1$/, "");
            if (!articlePath.startsWith("/")) articlePath = `/${articlePath}`;
            if (!articlePath.endsWith("/") && !articlePath.includes("?") && !articlePath.endsWith("=")) {
                articlePath += "/";
            }
            const resolved = `${server}${articlePath}`;
            articlePathCache.set(host, { articlePath: resolved, apiEndpoint, expiresAt: Date.now() + ARTICLE_PATH_CACHE_MS });
            pruneMap(articlePathCache, 500);
            return { ...wikiConfig, articlePath: resolved, apiEndpoint };
        } catch {
            // try next path
        }
    }
    return wikiConfig;
}

function resolveWikiConfig(interaction, allowRandom = false) {
    const url = getStringOption(interaction, 'url');
    if (url) return wikiFromUrl(url);
    const key = getInteractionWikiKey(interaction, allowRandom);
    return getServerWiki(interaction.guildId, key);
}

async function resolveWikiConfigAsync(interaction, allowRandom = false) {
    return resolveWikiArticlePath(resolveWikiConfig(interaction, allowRandom));
}

// /cosmetic reads the wiki configured for this server (defaults to the UTG wiki).
function getCosmeticWikiConfig(guildId) {
    const key = getServerConfig(guildId)?.cosmeticWiki || 'untitled-tag-game';
    return getServerWiki(guildId, key) || getServerWiki(guildId, 'untitled-tag-game');
}

function pruneMap(map, maxSize = 1000) {
    while (map.size > maxSize) {
        const firstKey = map.keys().next().value;
        map.delete(firstKey);
    }
}

// remembers who a card belongs to, so its buttons can check the owner later.
function trackCardOwner(response, userId) {
    if (!response?.id || !userId) return response;
    botToAuthorMap.set(response.id, userId);
    pruneMap(botToAuthorMap);
    return response;
}

function getMessageOwnerId(message) {
    return message?.interactionMetadata?.user?.id
        || message?.interaction?.user?.id
        || null;
}

function getPageReplyAllowedMentions(isEdit = false) {
    return { parse: [], repliedUser: Boolean(isEdit) };
}

async function sendMessageReply(message, payload) {
    try {
        return await message.reply(payload);
    } catch (error) {
        if (error?.code !== 50013 || typeof message.channel?.send !== "function") throw error;
        console.warn("Could not reply to the source message due to missing permissions; sending the response to the channel instead.");
        return message.channel.send(payload);
    }
}

function replyWithError(target, payload) {
    const reportReplyFailure = error => {
        console.error(`Failed to send interaction error reply ("${payload.content}"):`, error);
    };
    if (target.replied) return target.followUp(payload).catch(reportReplyFailure);
    if (target.deferred) {
        if (target.isMessageComponent?.()) return target.followUp(payload).catch(reportReplyFailure);
        return target.editReply({ content: payload.content }).catch(reportReplyFailure);
    }
    return target.reply(payload).catch(reportReplyFailure);
}

function getInteractionErrorContext(interaction, additionalContext = {}) {
    const context = {};
    if (interaction?.commandName) context.command = `/${interaction.commandName}`;
    if (interaction?.customId) context.component = interaction.customId;

    try {
        const subcommand = interaction?.options?.getSubcommand();
        if (subcommand) context.subcommand = subcommand;
    } catch {
        // Commands without a subcommand are expected.
    }

    for (const option of ["wiki", "url", "page", "section", "file", "username", "category", "game", "place", "query"]) {
        const value = getStringOption(interaction, option);
        if (value) context[option] = value;
    }

    return { ...context, ...additionalContext };
}

function logInteractionError(interaction, error, tag, additionalContext) {
    const context = getInteractionErrorContext(interaction, additionalContext);
    console.error(`Error handling ${tag} interaction. Context: ${JSON.stringify(context)}`, error);
}

function sendInteractionError(interaction, error, tag, context) {
    logInteractionError(interaction, error, tag, context);
    if (error?.code === 10062) {
        console.error(`Failed to respond to ${tag}: interaction expired or was already acknowledged.`);
        return;
    }

    return replyWithError(interaction, { content: 'An error occurred while processing your request.', flags: MessageFlags.Ephemeral });
}

async function fetchWikiChoices(wikiConfig, params, listKey, isFileSearch) {
    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(3000),
            validateDestination: true,
            logLabel: "fetchWikiChoices"
        });
        if (!res.ok) {
            console.warn(`Wiki API returned ${res.status} for ${listKey} (${wikiConfig.apiEndpoint})`);
            return [];
        }
        const json = await readBoundedJsonResponse(res, MAX_AUTOCOMPLETE_RESPONSE_BYTES, true);
        const items = json.query?.[listKey] || [];
        const results = [];

        for (const item of items) {
            let title = item.title ?? item.name ?? item.userid;
            let value = title;

            if (isFileSearch && title.toLowerCase().startsWith('file:')) {
                title = title.slice(5);
                value = value.slice(5);
            }

            if (title.length > 100) continue;
            results.push({ name: title, value: value });
        }
        return results;
    } catch (err) {
        console.error(`Fetch error for ${listKey}:`, err);
        return [];
    }
}

async function getCategoryChoices(wikiConfig, prefix) {
    try {
        const request = async acprop => {
            const params = new URLSearchParams({
                action: 'query',
                format: 'json',
                formatversion: '2',
                list: 'allcategories',
                acprefix: String(prefix || '').trim(),
                aclimit: '25',
                acprop
            });
            const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
                headers: { "User-Agent": getBotUserAgent() },
                signal: AbortSignal.timeout(3000),
                validateDestination: true,
                logLabel: "getCategoryChoices"
            });
            if (!res.ok) return null;
            const json = await res.json();
            if (json.error) return null;
            return json.query?.allcategories || [];
        };

        // page/file counts distinguish a category with only subcategories from
        // one with members. older wikis only know the aggregate size.
        const categories = await request('size|pages|files') ?? await request('size') ?? [];
        // older wikis return the name as `*`, some as `category`, newer as `name`.
        return categories
            .map(category => ({
                name: String(category.name ?? category.category ?? category["*"] ?? ""),
                size: category.size,
                pages: category.pages,
                files: category.files
            }))
            .filter(category => {
                if (!category.name || category.name.length > 100) return false;
                // when the API reports page/file counts, a category holding
                // only subcategories has none of them and is skipped.
                if (category.pages !== undefined || category.files !== undefined) {
                    return (Number(category.pages) || 0) + (Number(category.files) || 0) > 0;
                }
                // fallback for wikis that only provide the aggregate size.
                return category.size === undefined || Number(category.size) > 0;
            })
            .map(category => ({ name: category.name, value: category.name }));
    } catch (err) {
        console.warn("Failed to fetch categories:", err.message);
        return [];
    }
}

async function getAutocompleteChoices(wikiConfig, listType, prefix) {
    if (listType === 'allusers') {
        const params = new URLSearchParams({ action: 'query', format: 'json', list: 'allusers', auprefix: prefix.trim(), aulimit: '25' });
        return await fetchWikiChoices(wikiConfig, params, 'allusers', false);
    }
    const isFileSearch = listType === 'allimages';
    const namespace = isFileSearch ? '6' : '0';
    let searchPrefix = prefix.trim();

    if (isFileSearch && searchPrefix.toLowerCase().startsWith('file:')) {
        searchPrefix = searchPrefix.slice(5).trim();
    }

    if (searchPrefix === '') {
        const params = new URLSearchParams({
            action: 'query',
            format: 'json',
            list: listType,
            [isFileSearch ? 'aiprefix' : 'apprefix']: '',
            [isFileSearch ? 'ailimit' : 'aplimit']: '25'
        });
        return await fetchWikiChoices(wikiConfig, params, listType, isFileSearch);
    }

    const psParams = new URLSearchParams({
        action: 'query',
        format: 'json',
        list: 'prefixsearch',
        pssearch: searchPrefix,
        psnamespace: namespace,
        pslimit: '25'
    });

    const srParams = new URLSearchParams({
        action: 'query',
        format: 'json',
        list: 'search',
        srsearch: `intitle:"${searchPrefix.replace(/"/g, '')}"`,
        srnamespace: namespace,
        srlimit: '25'
    });

    const [psResults, srResults] = await Promise.all([
        fetchWikiChoices(wikiConfig, psParams, 'prefixsearch', isFileSearch),
        fetchWikiChoices(wikiConfig, srParams, 'search', isFileSearch)
    ]);

    const seen = new Set();
    const finalChoices = [];

    for (const choice of [...psResults, ...srResults]) {
        const key = choice.value.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            finalChoices.push(choice);
            if (finalChoices.length >= 25) break;
        }
    }

    return finalChoices;
}

const sharp = (() => {
    try {
        return require("sharp");
    } catch {
        return null;
    }
})();

// interwiki links can be restricted to specific roles per server.
function canUseInterwiki(source) {
    const guildId = source?.guildId;
    if (!guildId) return true;

    const roles = getInterwikiRoles(guildId);
    // empty (or @everyone) means everyone.
    if (roles.length === 0 || roles.includes(String(guildId))) return true;

    const member = source.member;
    if (!member) return false;
    return Boolean(member.roles?.cache?.some(role => roles.includes(role.id)));
}

function getInterwikiResolutionInput(pageData, rawPageName) {
    if (!pageData?.interwikiTarget) return pageData ? null : rawPageName;

    const raw = String(rawPageName || "");
    const fragmentIndex = raw.indexOf("#");
    if (fragmentIndex === -1) return pageData.interwikiTarget;

    const fragment = raw.slice(fragmentIndex + 1);
    return `${pageData.interwikiTarget.split("#", 1)[0]}#${fragment}`;
}

// resolves a discord username (from wiki socials) to a user id. cached users
// first, then a member search when the GuildMembers intent allows it; with no
// match the caller keeps the normal wiki link.
async function resolveDiscordUserId(source, discordUsername) {
    const name = String(discordUsername || "").trim().toLowerCase();
    if (!name) return null;

    // exact username only: display names are not unique, so matching a global
    // name could mention the wrong user.
    const matchesName = user =>
        String(user?.username || "").toLowerCase() === name;

    const cached = source.client?.users?.cache?.find(matchesName);
    if (cached) return cached.id;

    const guild = source.guild;
    if (guild?.members) {
        try {
            const members = await guild.members.search({ query: discordUsername, limit: 10 });
            const member = members?.find?.(item => matchesName(item.user));
            if (member) return member.id;
        } catch (error) {
            // missing intent or permissions: fall back to the wiki link.
            console.warn(`Member search for "${discordUsername}" failed (${error.code || "error"}):`, error.message);
        }
    }
    return null;
}

function isSvgUrl(value) {
    return /\.svg($|[?/])/i.test(String(value || ""));
}

function isPublicHttpUrl(value) {
    try {
        const url = new URL(String(value));
        if (url.protocol !== "http:" && url.protocol !== "https:") return false;
        return isPublicHostname(url.hostname);
    } catch {
        return false;
    }
}

async function resolvePageImage(imageUrl, imageSvgUrl) {
    // only rasterize when there really is an SVG to convert.
    if (!imageSvgUrl || !isSvgUrl(imageSvgUrl) || !sharp || !isPublicHttpUrl(imageSvgUrl)) {
        return { url: imageUrl, files: [] };
    }
    try {
        const res = await fetch(imageSvgUrl, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(8000),
            validateDestination: true
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = Buffer.from(await res.arrayBuffer());
        if (!/svg/i.test(res.headers.get("content-type") || "") && !/<svg[\s>]/i.test(body.subarray(0, 512).toString("utf8"))) {
            throw new Error("response is not an SVG");
        }
        const buffer = await sharp(body, { density: 192 }).png().toBuffer();
        const name = `page-image-${Date.now()}.png`;
        return { url: `attachment://${name}`, files: [new AttachmentBuilder(buffer, { name })] };
    } catch (error) {
        console.warn("Could not rasterize the page image, using the wiki thumbnail:", error.message);
        return { url: imageUrl, files: [] };
    }
}

function isInvalidEmojiError(error) {
    const text = JSON.stringify(error?.rawError || error?.message || "");
    return error?.code === 50035 && text.includes("COMPONENT_INVALID_EMOJI");
}

// converts builders to raw component json with every emoji removed.
function withoutEmojis(components) {
    const walk = node => {
        if (!node || typeof node !== "object") return node;
        if (Array.isArray(node)) return node.map(walk);
        const copy = { ...node };
        delete copy.emoji;
        for (const [key, value] of Object.entries(copy)) copy[key] = walk(value);
        return copy;
    };
    return (components || []).map(component =>
        walk(typeof component?.toJSON === "function" ? component.toJSON() : component)
    );
}

function buildPageButtons(pageRequests) {
    const rows = [];

    for (let index = 0; index < pageRequests.length && index < 25; index += 5) {
        const row = new ActionRowBuilder();
        for (const request of pageRequests.slice(index, index + 5)) {
            const button = new ButtonBuilder()
                .setLabel(String(request.label || request.rawPageName).slice(0, 80))
                .setStyle(ButtonStyle.Link)
                .setURL(getPageUrl(request.rawPageName, request.wikiConfig));
            if (request.wikiConfig.emoji) button.setEmoji(request.wikiConfig.emoji);
            row.addComponents(button);
        }
        rows.push(row);
    }

    return rows;
}

function isInteractionTarget(target) {
    return Boolean(target && (target.editReply || target.followUp));
}

// /game cards are owned by the user who ran the command. when that record is
// gone (restart, pruning) nobody may operate the card: ask for a fresh /game.
function checkCardOwner(interaction) {
    const authorId = botToAuthorMap.get(interaction.message?.id);
    if (!authorId) {
        interaction.reply({ content: "I lost track of who ran this command. Run /game again.", flags: MessageFlags.Ephemeral }).catch(() => {});
        return false;
    }
    if (interaction.user.id !== authorId) {
        interaction.reply({ content: "You don't have permission to do this action", flags: MessageFlags.Ephemeral }).catch(() => {});
        return false;
    }
    return true;
}

async function updateOwnedCard(interaction, publication, payload) {
    const result = await editInlineCard(
        interaction.message.id,
        publication,
        () => interaction.editReply(payload)
    );
    if (!result.published) {
        return interaction.followUp({
            content: "This card has been replaced. Use the controls on the current card.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }
    return result.value;
}

function scheduleNotFoundDeletion(response, target, publication = null) {
    // single-link "not found" replies are temporary, and only regular
    // messages (not interactions) can be deleted by the bot.
    if (isInteractionTarget(target) || !response?.delete) return;
    let attempts = 0;
    const schedule = () => {
        const deleteTimeout = setTimeout(() => {
            attempts++;
            deleteInlineCard(response.id, publication, () => response.delete())
                .then(result => {
                    if (!result.published) {
                        const cardPublication = getInlineCardPublication(response.id);
                        if (!publication || !cardPublication ||
                            (cardPublication.sourceMessageId === publication.sourceMessageId &&
                            cardPublication.revision === publication.revision)) {
                            if (attempts < NOT_FOUND_DELETE_ATTEMPTS) schedule();
                        }
                    }
                })
                .catch(error => {
                    if (!isUnknownMessageError(error) && attempts < NOT_FOUND_DELETE_ATTEMPTS) {
                        schedule();
                    }
                });
        }, NOT_FOUND_DELETE_MS);
        deleteTimeout.unref?.();
    };
    schedule();
}

function isUnknownMessageError(error) {
    return Number(error?.code) === 10008 || String(error?.message || "").trim() === "Unknown Message";
}

function watchMessageDeletion(client, message) {
    const controller = new AbortController();
    const abort = () => {
        const error = new Error("Page message was deleted.");
        error.name = "AbortError";
        controller.abort(error);
    };
    const onDelete = deleted => {
        if (deleted?.id === message?.id) abort();
    };
    const onBulkDelete = deleted => {
        if (deleted?.has?.(message?.id)) abort();
    };

    if (message?.deleted) abort();
    if (!controller.signal.aborted && message?.id && client?.on) {
        client.on("messageDelete", onDelete);
        client.on("messageDeleteBulk", onBulkDelete);
    }

    return {
        signal: controller.signal,
        dispose() {
            const removeListener = client?.off || client?.removeListener;
            removeListener?.call(client, "messageDelete", onDelete);
            removeListener?.call(client, "messageDeleteBulk", onBulkDelete);
        }
    };
}

async function handleMultiplePageRequests(pageRequests, messageOrInteraction, botMessageToEdit = null, publication = null, onDeleted = null) {
    // confirm each page exists and keep its canonical title so button labels
    // use the page's real capitalisation instead of the text the user typed.
    const resolved = await Promise.all(pageRequests.map(async request => {
        const rawName = String(request.rawPageName);
        const hashIndex = rawName.indexOf('#');
        const pageNameOnly = (hashIndex === -1 ? rawName : rawName.slice(0, hashIndex)).trim();
        const fragment = hashIndex === -1 ? '' : rawName.slice(hashIndex + 1).trim();

        const localPage = await getPageData(pageNameOnly, request.wikiConfig);
        if (localPage && !localPage.interwikiTarget) {
            return {
                request,
                label: `${localPage.canonical}${fragment ? `#${fragment}` : ''}`
            };
        }

        const interwikiInput = getInterwikiResolutionInput(localPage, request.rawPageName);
        const interwikiPage = canUseInterwiki(messageOrInteraction) && interwikiInput
            ? await resolveInterwikiPage(interwikiInput, request.wikiConfig)
            : null;
        if (!interwikiPage) return { request, label: null };

        return {
            request: {
                ...request,
                wikiConfig: interwikiPage.wikiConfig,
                rawPageName: interwikiPage.pageName
            },
            label: interwikiPage.pageName
        };
    }));

    const validRequests = [];
    const missingByWiki = new Map();

    for (const { request, label } of resolved) {
        if (label) {
            validRequests.push({ ...request, label });
            continue;
        }

        const wikiConfig = request.wikiConfig;
        const wikiKey = wikiConfig.baseUrl || wikiConfig.name;
        if (!missingByWiki.has(wikiKey)) {
            missingByWiki.set(wikiKey, { wikiConfig, pageNames: [] });
        }
        missingByWiki.get(wikiKey).pageNames.push(request.rawPageName);
    }

    let buttonsResponse = null;
    if (validRequests.length > 0) {
        const payload = {
            content: "",
            components: buildPageButtons(validRequests),
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: getPageReplyAllowedMentions(Boolean(botMessageToEdit))
        };

        if (botMessageToEdit) {
            const result = await editInlineCard(botMessageToEdit.id, publication, () => botMessageToEdit.edit(payload));
            if (result.published) buttonsResponse = result.value;
        } else if (isInteractionTarget(messageOrInteraction)) {
            if (messageOrInteraction.replied) buttonsResponse = await messageOrInteraction.followUp(payload);
            else if (messageOrInteraction.deferred) buttonsResponse = await messageOrInteraction.editReply(payload);
            else buttonsResponse = await messageOrInteraction.reply(payload);
        } else if (typeof messageOrInteraction.reply === "function") {
            buttonsResponse = await sendMessageReply(messageOrInteraction, payload);
        } else {
            buttonsResponse = await messageOrInteraction.channel?.send(payload);
        }
    } else if (botMessageToEdit) {
        // nothing valid remains after an edit, so remove the stale button message.
        const result = await deleteInlineCard(botMessageToEdit.id, publication, () => botMessageToEdit.delete());
        if (result.published) onDeleted?.();
    }

    // missing pages are reported in a separate, temporary message. when several
    // are missing from the same wiki they're joined with commas in one notice.
    for (const { wikiConfig, pageNames } of missingByWiki.values()) {
        const subject = pageNames.length === 1
            ? `Page "${pageNames[0]}"`
            : `Pages "${pageNames.join(', ')}"`;
        const createLinks = pageNames
            .map(pageName => getCreatePageLink(pageName, wikiConfig))
            .filter(Boolean);
        const notice = {
            content: `${subject} not found on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).${createLinks.length ? ` ${createLinks.join(" ")}` : ""}`,
            components: [],
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] }
        };

        let noticeResponse;
        if (isInteractionTarget(messageOrInteraction)) {
            if (messageOrInteraction.replied || messageOrInteraction.deferred) {
                noticeResponse = await messageOrInteraction.followUp(notice);
            } else {
                noticeResponse = await messageOrInteraction.reply(notice);
            }
        } else if (typeof messageOrInteraction.reply === "function") {
            noticeResponse = await sendMessageReply(messageOrInteraction, notice);
        } else {
            noticeResponse = await messageOrInteraction.channel?.send(notice);
        }
        scheduleNotFoundDeletion(noticeResponse, messageOrInteraction);
    }

    return buttonsResponse;
}

async function handleUserRequest(wikiConfig, rawPageName, messageOrInteraction, botMessageToEdit = null, buttonEmoji = null, publication = null) {
    const requestedPageName = String(rawPageName || "");
    // only intercept the special page while contribution scores are enabled;
    // otherwise it's handled like any other page.
    const contribScoreEnabled = isContribScoreEnabled(messageOrInteraction.guildId);
    if (String(rawPageName).trim().toLowerCase() === "special:contributionscores" && contribScoreEnabled) {
        return await handleContribScoresRequest(messageOrInteraction, {
            toggleContribScore: contribScoreEnabled,
            emoji: getContribsEmoji(messageOrInteraction.guildId),
            WIKIS: getServerWikis(messageOrInteraction.guildId),
            buildPageEmbed,
            botToAuthorMap,
            pruneMap,
            wikiConfig
        });
    }

    const heatmapConfig = getHeatmapConfig(messageOrInteraction.guildId);
    const heatmapMatch = heatmapConfig.enabled
        ? String(rawPageName).trim().match(/^heatmap:(.*)$/i)
        : null;
    const editCountMatch = (getServerFeature(messageOrInteraction.guildId, "editCountNeue") || heatmapConfig.enabled)
        ? String(rawPageName).trim().match(/^special:editcount(?:\/(.*))?$/i)
        : null;
    if (!editCountMatch && !heatmapMatch) {
        const explicitPrefix = String(rawPageName).match(/^([A-Za-z][A-Za-z0-9_-]*):(.+)$/s);
        const explicitWiki = explicitPrefix && Object.values(WIKIS).find(wiki =>
            wiki.prefix?.toLowerCase() === explicitPrefix[1].toLowerCase()
        );

        if (explicitWiki) {
            // keep config.js prefixes ahead of the interwiki map, including for
            // callers such as slash commands that bypass initialise.js.
            wikiConfig = explicitWiki;
            rawPageName = explicitPrefix[2].trim();
        } else {
            // namespace links are also valid page names. check the configured wiki
            // first so [[File:...]] and [[User:...]] don't trigger a slow
            // interwiki lookup when the local page exists.
            const localPageName = String(rawPageName).split('#', 1)[0].trim();
            const localPage = await getPageData(localPageName, wikiConfig, { allowSearch: false });

            const interwikiInput = getInterwikiResolutionInput(localPage, rawPageName);
            if (interwikiInput) {
                const interwikiPage = canUseInterwiki(messageOrInteraction)
                    ? await resolveInterwikiPage(interwikiInput, wikiConfig)
                    : null;
                if (interwikiPage) {
                    wikiConfig = interwikiPage.wikiConfig;
                    rawPageName = interwikiPage.pageName;
                }
            }
        }
    }

    if (rawPageName.toLowerCase().startsWith("file:")) {
        return await handleFileRequest(wikiConfig, rawPageName.slice(5).trim(), messageOrInteraction);
    }

    const send = async (payload) => {
        if (botMessageToEdit) {
            try {
                const result = await editInlineCard(botMessageToEdit.id, publication, () => botMessageToEdit.edit(payload));
                return result.published ? result.value : null;
            } catch (err) {
                console.warn("Failed to edit message, sending new one instead:", err.message);
            }
        }
        if (isInteractionTarget(messageOrInteraction)) {
            if (messageOrInteraction.replied) {
                return messageOrInteraction.followUp(payload);
            }
            if (messageOrInteraction.deferred) {
                if (payload.ephemeral) {
                    return messageOrInteraction.followUp(payload);
                }
                return messageOrInteraction.editReply(payload);
            }
            return messageOrInteraction.reply(payload);
        } else if (typeof messageOrInteraction.reply === 'function') {
            return sendMessageReply(messageOrInteraction, payload);
        } else if (messageOrInteraction.channel && typeof messageOrInteraction.channel.send === 'function') {
            return messageOrInteraction.channel.send(payload);
        }
    };

    const smartReply = async (payload, onAccepted = null) => {
        try {
            const response = await send(payload);
            if (response && onAccepted) onAccepted(payload);
            return response;
        } catch (error) {
            if (!isInvalidEmojiError(error) || !payload?.components) throw error;
            // remember the rejected emoji and retry without any emoji.
            if (wikiConfig.emoji) markEmojiInvalid(wikiConfig.emoji);
            if (buttonEmoji) markEmojiInvalid(buttonEmoji);
            console.warn("Discord rejected an emoji in the components, retrying without emojis.");
            const acceptedPayload = { ...payload, components: withoutEmojis(payload.components) };
            const response = await send(acceptedPayload);
            if (response && onAccepted) onAccepted(acceptedPayload);
            return response;
        }
    };

    let typingInterval;
    let typingTimeout;
    if (!isInteractionTarget(messageOrInteraction) && !botMessageToEdit && messageOrInteraction.channel?.sendTyping) {
        messageOrInteraction.channel.sendTyping().catch(() => {});
        typingInterval = setInterval(() => messageOrInteraction.channel.sendTyping().catch(() => {}), 8000);
        typingTimeout = setTimeout(() => {
            if (typingInterval) {
                clearInterval(typingInterval);
                typingInterval = null;
            }
        }, 30000);
    }

    try {
        if (heatmapMatch) {
            const username = String(heatmapMatch[1] || "").trim().replace(/_/g, " ");
            if (!username) {
                return await smartReply({
                    content: "To view a user's heatmap, use `[[heatmap:USERNAME]]` or `/heatmap` with a username.",
                    flags: MessageFlags.Ephemeral,
                    allowedMentions: { parse: [] }
                });
            }
            const wikiKey = getHeatmapWikiKey(messageOrInteraction.guildId, wikiConfig);
            if (!canUseHeatmapOnWiki(messageOrInteraction.guildId, wikiKey, heatmapConfig)) {
                return await smartReply({
                    content: "Heatmaps are disabled for this server or wiki.",
                    flags: MessageFlags.Ephemeral,
                    allowedMentions: { parse: [] }
                });
            }
            const payload = await showHeatmapDirect(messageOrInteraction, {
                wikiConfig,
                wikiKey,
                username,
                config: heatmapConfig,
                publication
            });
            const response = await smartReply({
                content: "",
                components: payload.components,
                files: payload.files,
                flags: payload.flags,
                allowedMentions: { parse: [] }
            });
            const responseId = response?.id || response?.resource?.message?.id;
            if (responseId) setHeatmapMessageId(payload.token, responseId);
            return response;
        }

        if (editCountMatch) {
            const username = String(editCountMatch[1] || "").trim().replace(/_/g, " ");
            if (!username) {
                return await smartReply({
                    content: "To view a user's edits, use `[[Special:EditCount/USERNAME]]` or `/editcount` with a username.",
                    flags: MessageFlags.Ephemeral,
                    allowedMentions: { parse: [] }
                });
            }

            const editCountEnabled = getServerFeature(messageOrInteraction.guildId, "editCountNeue");
            const extensionEnabled = editCountEnabled
                ? await getEditCountExtensionStatus(wikiConfig, { refresh: true })
                : false;
            const wikiKey = getHeatmapWikiKey(messageOrInteraction.guildId, wikiConfig);
            const showHeatmap = canUseHeatmapOnWiki(
                messageOrInteraction.guildId,
                wikiKey,
                heatmapConfig
            );
            if (showHeatmap) {
                if (extensionEnabled === true) {
                    const result = await getUserEditCounts(wikiConfig, username);
                    if (!result) {
                        return await smartReply({
                            content: `User "${username}" was not found on this wiki.`,
                            flags: MessageFlags.Ephemeral,
                            allowedMentions: { parse: [] }
                        });
                    }
                    const heatmapButton = createEditCountHeatmapButton(
                        messageOrInteraction.guildId,
                        wikiKey,
                        result.username || username,
                        heatmapConfig,
                        null,
                        wikiConfig,
                        publication
                    );
                    const editCountContainer = buildEditCountContainer(result, wikiConfig, messageOrInteraction.guildId, {
                        heatmapCustomId: heatmapButton?.customId || null
                    });
                    let acceptedContainer = editCountContainer;
                    const response = await smartReply({
                        content: "",
                        components: [editCountContainer],
                        flags: MessageFlags.IsComponentsV2,
                        allowedMentions: { parse: [] }
                    }, acceptedPayload => {
                        acceptedContainer = acceptedPayload.components?.[0] || editCountContainer;
                    });
                    if (heatmapButton) {
                        attachEditCountBackView(heatmapButton.token, acceptedContainer);
                        const responseId = response?.id || response?.resource?.message?.id;
                        if (responseId) setHeatmapMessageId(heatmapButton.token, responseId);
                    }
                    return response;
                }
                const payload = await showHeatmapDirect(messageOrInteraction, {
                    wikiConfig,
                    wikiKey,
                    username,
                    config: heatmapConfig,
                    publication
                });
                const response = await smartReply({
                    content: "",
                    components: payload.components,
                    files: payload.files,
                    flags: payload.flags,
                    allowedMentions: { parse: [] }
                });
                const responseId = response?.id || response?.resource?.message?.id;
                if (responseId) setHeatmapMessageId(payload.token, responseId);
                return response;
            }

            if (extensionEnabled !== true) {
                const message = extensionEnabled === false
                    ? "The EditCount extension is not enabled on this wiki."
                    : "I could not verify whether the EditCount extension is enabled on this wiki. Please try again later.";
                return await smartReply({ content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }

            const result = await getUserEditCounts(wikiConfig, username);
            if (!result) {
                return await smartReply({ content: `User "${username}" was not found on this wiki.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }
            return await smartReply({
                content: "",
                components: [buildEditCountContainer(result, wikiConfig, messageOrInteraction.guildId)],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [] }
            });
        }

        const userMatch = String(rawPageName).match(/^(?:User\s*:\s*|@)(.+)$/i);
        // [[User:Name]] shows the user profile, but [[User:Name/subpage]] is a
        // page in the user namespace and must go through the page lookup.
        if (userMatch && !userMatch[1].includes("/")) {
            const username = userMatch[1].trim();
            const profile = await getUserProfile(username, wikiConfig, getUserLookupConfig(messageOrInteraction.guildId));
            if (!profile) {
                return await smartReply({ content: `User "${username}" not found on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`, components: [], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }
            const discordId = await resolveDiscordUserId(messageOrInteraction, profile.discordUsername);
            const container = buildUserEmbed(profile, wikiConfig, discordId, messageOrInteraction.guildId);
            // the heading may mention the user, so never allow pings.
            return await smartReply({ content: "", components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
        }

        const requestedPageName = String(rawPageName).trim().toLowerCase();
        // a random redirect previews its target's content, but the link should
        // stay on the redirect page that was picked.
        let linkTitleOverride = null;
        // match the prefix case-insensitively but keep the category's case.
        const randomInCategory = String(rawPageName).trim().match(/^special:randomincategory\/(.+)$/i);
        if (randomInCategory) {
            const category = randomInCategory[1].trim().replace(/_/g, " ");
            const member = await getRandomCategoryMember(category, wikiConfig);
            if (!member) {
                return await smartReply({ content: `No pages found in that category on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`, components: [], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }
            rawPageName = member;
        } else if (requestedPageName === "special:randomredirect") {
            const redirectTitle = await getRandomPage(wikiConfig, { redirect: true });
            if (!redirectTitle) {
                return await smartReply({ content: `Unable to find a random redirect on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`, components: [], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }
            rawPageName = redirectTitle;
            linkTitleOverride = redirectTitle;
        } else if (requestedPageName === "special:random" || requestedPageName === "special:randomrootpage") {
            const randomTitle = requestedPageName === "special:randomrootpage"
                ? await getRandomRootPage(wikiConfig)
                : await getRandomPage(wikiConfig);
            if (!randomTitle) {
                const pageType = requestedPageName === "special:randomrootpage" ? "random root page" : "random page";
                return await smartReply({ content: `Unable to find a ${pageType} on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`, components: [], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }
            rawPageName = randomTitle;
        }

        let sectionName = null;

        if (rawPageName.includes("#")) {
            const [page, section] = rawPageName.split("#");
            rawPageName = page.trim();
            sectionName = section.trim();
        }

        let content = null;
        let displayTitle = null;
        let gallery = null;
        let imageUrl = null;
        let imageSvgUrl = null;
        let videoUrl = null;
        let canonical = null;

        if (sectionName) {
            canonical = await findCanonicalTitle(rawPageName, wikiConfig);
            if (canonical) {
                const sectionData = await getSectionContent(canonical, sectionName, wikiConfig);
                if (sectionData) {
                    content = sectionData.content;
                    displayTitle = `${canonical} § ${sectionData.displayTitle}`;
                    gallery = sectionData.gallery;
                } else {
                    content = "No content available.";
                    displayTitle = `${canonical} § ${sectionName}`;
                }

                const pageData = await getPageData(canonical, wikiConfig);
                imageUrl = pageData?.imageUrl;
                imageSvgUrl = pageData?.imageSvgUrl;
                videoUrl = pageData?.videoUrl;
            }
        } else {
            const pageData = await getPageData(rawPageName, wikiConfig);
            if (pageData) {
                canonical = pageData.canonical;
                content = linkIntroductionPageName(pageData.extract, pageData.canonical, wikiConfig);
                imageUrl = pageData.imageUrl;
                imageSvgUrl = pageData.imageSvgUrl;
                videoUrl = pageData.videoUrl;
                displayTitle = linkTitleOverride || canonical;

                if (pageData.redirectFragment) {
                    sectionName = pageData.redirectFragment;
                    const sectionData = await getSectionContent(canonical, sectionName, wikiConfig);
                    const sectionPageTitle = linkTitleOverride || canonical;
                    if (sectionData) {
                        content = sectionData.content;
                        displayTitle = `${sectionPageTitle} § ${sectionData.displayTitle}`;
                        gallery = sectionData.gallery;
                    } else {
                        content = "No content available.";
                        displayTitle = `${sectionPageTitle} § ${sectionName}`;
                    }
                }
            }
        }

        if (canonical) {
            if (!content) {
                content = "No content available.";
            }

            let preparedVideo = null;
            if (videoUrl) {
                try {
                    preparedVideo = await prepareVideoThumbnail(videoUrl);
                } catch (error) {
                    console.warn("Could not extract the first frame of the page video:", error.message);
                }
            }

            const image = await resolvePageImage(imageUrl, imageSvgUrl);
            const embedContent = truncateContentToParagraphs(content).replace(/\\n/g, "\n");
            const posterFilename = preparedVideo ? `page-video-poster-${Date.now()}.png` : null;
            const posterUrl = posterFilename ? `attachment://${posterFilename}` : image.url;
            const container = buildPageEmbed(displayTitle, embedContent, posterUrl, wikiConfig, gallery, buttonEmoji, messageOrInteraction.guildId);

            const response = await smartReply({
                content: "",
                components: [container],
                ...(image.files.length > 0 || preparedVideo ? {
                    files: [
                        ...image.files,
                        ...(preparedVideo ? [new AttachmentBuilder(preparedVideo.posterPng, { name: posterFilename })] : [])
                    ]
                } : {}),
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: getPageReplyAllowedMentions(Boolean(botMessageToEdit)),
            });
            if (videoUrl) {
                void (async () => {
                    let sentMessage = botMessageToEdit || response?.resource?.message || response;
                    if (!sentMessage?.id && isInteractionTarget(messageOrInteraction) && messageOrInteraction.fetchReply) {
                        try {
                            sentMessage = await messageOrInteraction.fetchReply();
                        } catch (error) {
                            if (isUnknownMessageError(error)) return;
                            throw error;
                        }
                    }

                    const deletionWatch = watchMessageDeletion(messageOrInteraction.client || sentMessage?.client, sentMessage);
                    try {
                        let animatedWebp;
                        try {
                            animatedWebp = preparedVideo
                                ? await convertVideoBufferToAnimatedWebp(preparedVideo.video, { signal: deletionWatch.signal })
                                : await convertVideoToAnimatedWebp(videoUrl, { signal: deletionWatch.signal });
                        } catch (error) {
                            if (deletionWatch.signal.aborted || isUnknownMessageError(error)) return;
                            console.warn("Could not convert the page video thumbnail:", error.message);
                            return;
                        }
                        if (!animatedWebp || deletionWatch.signal.aborted) return;

                        const filename = `page-video-${Date.now()}.webp`;
                        const animatedContainer = buildPageEmbed(
                            displayTitle,
                            embedContent,
                            `attachment://${filename}`,
                            wikiConfig,
                            gallery,
                            buttonEmoji,
                            messageOrInteraction.guildId
                        );
                        const editPayload = {
                            components: [animatedContainer],
                            files: [new AttachmentBuilder(animatedWebp, { name: filename })],
                            attachments: [],
                            allowedMentions: getPageReplyAllowedMentions(true)
                        };

                        try {
                            if (botMessageToEdit?.edit) {
                                await editInlineCard(botMessageToEdit.id, publication, () => botMessageToEdit.edit(editPayload));
                            } else if (sentMessage?.edit) {
                                await editInlineCard(sentMessage.id, publication, () => sentMessage.edit(editPayload));
                            } else if (isInteractionTarget(messageOrInteraction) && messageOrInteraction.editReply) {
                                await editInlineCard(
                                    messageOrInteraction.message?.id || sentMessage?.id || "",
                                    publication,
                                    () => messageOrInteraction.editReply(editPayload)
                                );
                            } else {
                                console.warn("Could not update the page message with its animated video thumbnail.");
                            }
                        } catch (error) {
                            if (deletionWatch.signal.aborted || isUnknownMessageError(error)) return;
                            console.warn("Could not attach the animated page video thumbnail:", error.message);
                        }
                    } finally {
                        deletionWatch.dispose();
                    }
                })().catch(error => {
                    if (!isUnknownMessageError(error)) {
                        console.warn("Could not prepare the page video thumbnail update:", error.message);
                    }
                });
            }
            return response;
        } else {
            const createLink = getCreatePageLink(rawPageName, wikiConfig);
            const response = await smartReply({
                content: `Page "${rawPageName}" not found on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).${createLink ? ` ${createLink}` : ""}`,
                components: [],
                flags: MessageFlags.Ephemeral,
                allowedMentions: { parse: [] }
            });
            scheduleNotFoundDeletion(response, messageOrInteraction, publication);
            return response;
        }

    } catch (err) {
        return sendInteractionError(messageOrInteraction, err, "request", {
            operation: "fetching wiki page",
            wiki: wikiConfig.name,
            apiEndpoint: wikiConfig.apiEndpoint,
            requestedPage: requestedPageName,
            attemptedPage: String(rawPageName || "")
        });
    } finally {
        if (typingInterval) clearInterval(typingInterval);
        if (typingTimeout) clearTimeout(typingTimeout);
    }
}

async function handleInteraction(interaction) {
    if (await handleAdminInteraction(interaction)) return;
    if (await handleUploadInteraction(interaction)) return;
    if ((interaction.isButton?.() || interaction.isStringSelectMenu?.()) &&
        interaction.customId.startsWith("heatmap:")) {
        return handleHeatmapInteraction(interaction);
    }

    if (interaction.isCommand() && !getServerCommandEnabled(interaction.guildId, interaction.commandName)) {
        return interaction.reply({ content: 'This command is currently disabled in this server.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    if (interaction.isCommand()) {
        const requestedWiki = getStringOption(interaction, 'wiki');
        if (requestedWiki && !isWikiEnabled(interaction.guildId, requestedWiki)) {
            return interaction.reply({
                content: `The **${getServerWiki(interaction.guildId, requestedWiki)?.name || requestedWiki}** wiki is not enabled in this server.`,
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }
    }

    // /game select: game:place:<universeId>:<placeId>; picking a place shows it.
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('game:place:')) {
        const [, , universeId, placeId] = interaction.customId.split(':');
        const selectedPlaceId = interaction.values[0];
        if (!/^\d+$/.test(universeId || '') || !/^\d+$/.test(placeId || '') || !/^\d+$/.test(selectedPlaceId || '')) return;
        // only the user who ran /game may change the card.
        if (!checkCardOwner(interaction)) return;
        const publication = getInlineCardPublication(interaction.message.id);
        try {
            await interaction.deferUpdate();
            const [places, iconUrl] = await Promise.all([
                fetchUniversePlaces(universeId),
                fetchPlaceIcon(selectedPlaceId)
            ]);
            const place = places.find(candidate => String(candidate.id) === selectedPlaceId);
            if (!place) {
                return await interaction.followUp({ content: 'That place is no longer available.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            return await updateOwnedCard(
                interaction,
                publication,
                buildPlaceDetailsMessage({ universeId, placeId, place, places, iconUrl, guildId: interaction.guildId })
            );
        } catch (err) {
            return sendInteractionError(interaction, err, 'game select', {
                operation: "fetching Roblox place details",
                universeId,
                placeId: selectedPlaceId
            });
        }
    }

    // /game back button: game:back:<placeId>
    if (interaction.isButton() && interaction.customId.startsWith('game:back:')) {
        const placeId = interaction.customId.split(':')[2];
        if (!/^\d+$/.test(placeId || '')) return;
        // only the user who ran /game may change the card.
        if (!checkCardOwner(interaction)) return;
        const publication = getInlineCardPublication(interaction.message.id);
        try {
            await interaction.deferUpdate();
            const game = await fetchRobloxGame(placeId);
            if (game.error) {
                return await interaction.followUp({ content: 'That game is no longer available.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            return await updateOwnedCard(interaction, publication, buildGameMessage(game, interaction.guildId));
        } catch (err) {
            return sendInteractionError(interaction, err, 'game button', {
                operation: "fetching Roblox game details",
                placeId
            });
        }
    }

    if (interaction.isButton() && interaction.customId === 'contribs:help') {
        const emojiId = getContribsEmoji(interaction.guildId);
        return interaction.reply({
            content: `In contribution score lists, ${emojiId ? `<:playerpoint:${emojiId}> ` : ""}is the score: \`unique pages edited + 2 × √(total edits − unique pages edited)\`. ✏️ is the number of edits (revisions) counted for the selected period.`,
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (interaction.isAutocomplete()) {
        const focused = interaction.options.getFocused(true);

        // every command with a wiki option autocompletes the enabled wiki names.
        if (focused.name === 'wiki') {
            const prefix = String(focused.value || '').toLowerCase();
            // /contribs applies the same ContributionScores filter as its
            // command registration; other commands see every enabled wiki.
            const wikiChoices = ['contribs', 'editcount', 'heatmap'].includes(interaction.commandName)
                ? getWikiChoicesFor(interaction.guildId, interaction.commandName)
                : getEnabledWikiKeys(interaction.guildId)
                    .map(key => ({ name: getServerWiki(interaction.guildId, key)?.name || key, value: key }));
            const choices = wikiChoices
                .filter(choice => choice.name.toLowerCase().includes(prefix) || choice.value.includes(prefix))
                .slice(0, 25);
            return interaction.respond(choices).catch(() => {});
        }

        // in dms the wiki is a URL option; suggest known hosts (any URL works).
        if (focused.name === 'url') {
            const prefix = String(focused.value || '').toLowerCase().replace(/^https?:\/\//, '');
            const choices = WIKI_URL_SUGGESTIONS
                .filter(host => host.includes(prefix))
                .slice(0, 25)
                .map(host => ({ name: host, value: host }));
            return interaction.respond(choices).catch(() => {});
        }

        // /game autocompletes the shortcut names configured for this server.
        // when nothing matches what was typed, the roblox search results for
        // it become the suggestions instead.
        if (interaction.commandName === 'game' && focused.name === 'game') {
            // a stale registration may still ask while the feature is off.
            if (!getServerFeature(interaction.guildId, 'robloxGame')) return interaction.respond([]).catch(() => {});
            const prefix = String(focused.value || '').trim().toLowerCase().replace(/^game:/, '');
            const shortcuts = Object.entries(getGameShortcuts(interaction.guildId))
                .filter(([name]) => name.toLowerCase().includes(prefix))
                .slice(0, 25)
                .map(([name, value]) => ({
                    name: name.slice(0, 100),
                    value: name.slice(0, 100),
                    description: `Game shortcut for ${value}`.slice(0, 100)
                }));
            if (shortcuts.length > 0 || prefix.length < 2) {
                return interaction.respond(shortcuts).catch(() => {});
            }
            // a short timeout keeps the answer inside discord's window.
            const games = await searchRobloxGames(prefix, { limit: 25, timeoutMs: 2500 }).catch(() => []);
            const choices = games.map(game => ({
                name: game.name.slice(0, 100),
                // the place id is what /game needs, so it skips another search.
                value: game.placeId,
                description: [
                    game.creatorName ? `by ${game.creatorName}` : null,
                    game.playerCount > 0 ? `${game.playerCount} playing` : null
                ].filter(Boolean).join(' · ').slice(0, 100)
            }));
            return interaction.respond(choices).catch(() => {});
        }

        // /random category autocomplete lists categories that have members.
        if (focused.name === 'category') {
            const wikiConfig = await resolveWikiConfigAsync(interaction, true);
            if (!wikiConfig) return interaction.respond([]).catch(() => {});
            return interaction.respond(await getCategoryChoices(wikiConfig, focused.value)).catch(() => {});
        }

        if (interaction.commandName === 'cosmetic') {
            if (focused.name !== 'name') return interaction.respond([]).catch(() => {});
            const choices = await getOutfitChoices(focused.value, getCosmeticWikiConfig(interaction.guildId));
            return interaction.respond(choices.slice(0, 25)).catch(() => {});
        }

        if (interaction.commandName === 'parse' || interaction.commandName === 'wiki' || interaction.commandName === 'user' ||
            interaction.commandName === 'editcount' || interaction.commandName === 'heatmap') {
            if (['editcount', 'heatmap'].includes(interaction.commandName) &&
                !getServerCommandEnabled(interaction.guildId, interaction.commandName)) {
                return interaction.respond([]).catch(() => {});
            }
            if (interaction.commandName === 'heatmap') {
                const wikiKey = getInteractionWikiKey(interaction);
                const heatmapConfig = getHeatmapConfig(interaction.guildId);
                if (!isWikiEnabled(interaction.guildId, wikiKey) ||
                    !canUseHeatmapOnWiki(interaction.guildId, wikiKey, heatmapConfig)) {
                    return interaction.respond([]).catch(() => {});
                }
            }
            const wikiConfig = await resolveWikiConfigAsync(interaction);

            if (!wikiConfig) {
                return interaction.respond([]).catch(() => {});
            }

            if (focused.name === 'section') {
                const pageName = interaction.options.getString('page');
                return interaction.respond(await getSectionChoices(pageName, focused.value, wikiConfig)).catch(() => {});
            }
            const listType = (focused.name === 'page') ? 'allpages'
                : (focused.name === 'file' ? 'allimages'
                : (focused.name === 'username' ? 'allusers' : null));
            if (!listType) return interaction.respond([]).catch(() => {});

            const choices = await getAutocompleteChoices(wikiConfig, listType, focused.value);
            return interaction.respond(choices).catch(err => console.error(`Failed to respond to ${focused.name} autocomplete:`, err));
        }
        return;
    }

    if (!interaction.isCommand()) return;

    // Public export of the server's saved configuration (same code as the panel).
    if (interaction.commandName === 'config') {
        const subCommand = interaction.options.getSubcommand();
        if (subCommand === 'export') {
            const saved = getSavedConfig(interaction.guildId);
            if (!interaction.guild) {
                return interaction.reply({ content: "This only works in a server.", flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            if (Object.keys(saved).length === 0) {
                return interaction.reply({ content: "Nothing to export yet: change a setting with /panel first.", flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            // Same section picker as the panel's Export button.
            const modal = buildModal("export", interaction.guild, { origin: "command" });
            return interaction.showModal(modal).catch(error => {
                console.warn("Failed to show the export modal:", error.message);
            });
        }
        return;
    }

    if (interaction.commandName === 'docs') {
        return interaction.reply({
            content: "Read the 4wiki documentation: https://4wiki.github.io/docs",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    } else if (interaction.commandName === 'stats') {
        if (!interaction.deferred && !interaction.replied) {
            await interaction.deferReply(getEphemeralReplyOptions(interaction));
        }
        let usingHeatmapFallback = false;
        try {
            const wikiConfig = await resolveWikiConfigAsync(interaction);
            if (!wikiConfig) {
                return interaction.editReply({ content: 'Unknown wiki selection.' }).catch(() => {});
            }
            const stats = await getWikiStats(wikiConfig);
            const response = await interaction.editReply({
                content: "",
                components: [buildWikiStatsContainer(stats, interaction.guildId)],
                flags: MessageFlags.IsComponentsV2
            });
            trackCardOwner(response, interaction.user.id);
        } catch (error) {
            return sendInteractionError(interaction, error, 'stats');
        }
    } else if (interaction.commandName === 'heatmap') {
        const heatmapConfig = getHeatmapConfig(interaction.guildId);
        if (!heatmapConfig.enabled) {
            return interaction.reply({
                content: 'Heatmaps are disabled in this server.',
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }
        if (!interaction.deferred && !interaction.replied) {
            await interaction.deferReply(getEphemeralReplyOptions(interaction));
        }
        try {
            const wikiConfig = await resolveWikiConfigAsync(interaction);
            if (!wikiConfig) {
                return interaction.editReply({ content: 'Unknown wiki selection.' }).catch(() => {});
            }
            const wikiKey = getHeatmapWikiKey(interaction.guildId, wikiConfig);
            if (!canUseHeatmapOnWiki(interaction.guildId, wikiKey, heatmapConfig)) {
                return interaction.editReply({
                    content: 'Heatmaps are disabled for this server or wiki.'
                }).catch(() => {});
            }
            const payload = await showHeatmapDirect(interaction, {
                wikiConfig,
                wikiKey,
                username: interaction.options.getString('username'),
                config: heatmapConfig
            });
            const response = await interaction.editReply({
                content: "",
                components: payload.components,
                files: payload.files,
                flags: payload.flags,
                allowedMentions: { parse: [] }
            });
            setHeatmapMessageId(payload.token, response.id);
            return response;
        } catch (error) {
            return interaction.editReply({
                content: heatmapErrorMessage(error),
                components: [],
                files: []
            }).catch(() => {});
        }
    } else if (interaction.commandName === 'editcount') {
        const heatmapConfig = getHeatmapConfig(interaction.guildId);
        const editCountEnabled = getServerFeature(interaction.guildId, 'editCountNeue');
        if (!editCountEnabled) {
            return interaction.reply({
                content: 'EditCountNeue is disabled in this server.',
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }
        if (!interaction.deferred && !interaction.replied) {
            await interaction.deferReply(getEphemeralReplyOptions(interaction));
        }
        try {
            const wikiConfig = await resolveWikiConfigAsync(interaction);
            if (!wikiConfig) {
                return interaction.editReply({ content: 'Unknown wiki selection.' }).catch(() => {});
            }
            const wikiKey = getHeatmapWikiKey(interaction.guildId, wikiConfig);
            const extensionEnabled = await getEditCountExtensionStatus(wikiConfig, { refresh: true });
            if (extensionEnabled !== true) {
                const message = extensionEnabled === false
                    ? 'EditCountNeue is not enabled on this wiki.'
                    : 'I could not verify whether EditCountNeue is enabled on this wiki. Please try again later.';
                return interaction.editReply({ content: message }).catch(() => {});
            }
            const username = interaction.options.getString('username');
            const result = await getUserEditCounts(wikiConfig, username);
            if (!result) {
                return interaction.editReply({ content: `User "${username}" was not found on this wiki.` }).catch(() => {});
            }
            const heatmapButton = createEditCountHeatmapButton(
                interaction.guildId,
                wikiKey,
                result.username || username,
                heatmapConfig,
                null,
                wikiConfig
            );
            const container = buildEditCountContainer(result, wikiConfig, interaction.guildId, {
                heatmapCustomId: heatmapButton?.customId || null
            });
            const response = await interaction.editReply({
                content: "",
                components: [container],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [] }
            });
            if (heatmapButton) attachEditCountBackView(heatmapButton.token, container);
            if (heatmapButton) setHeatmapMessageId(heatmapButton.token, response.id);
            trackCardOwner(response, interaction.user.id);
            return response;
        } catch (error) {
            return sendInteractionError(interaction, error, 'editcount');
        }
    } else if (interaction.commandName === 'contribs') {
        try {
            const category = interaction.options.getString('category') || '7';
            const toggleContribScore = isContribScoreEnabled(interaction.guildId);
            // defer before the wiki resolver runs, so a slow URL discovery can't
            // exhaust Discord's 3 second first-response window.
            if (toggleContribScore && !interaction.deferred && !interaction.replied) {
                const ephemeral = interaction.options.getBoolean('ephemeral');
                await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
            }
            const wikiConfig = await resolveWikiConfigAsync(interaction);
            await handleContribScoresRequest(interaction, { toggleContribScore, emoji: getContribsEmoji(interaction.guildId), WIKIS: getServerWikis(interaction.guildId), buildPageEmbed, botToAuthorMap, pruneMap, MessageFlags, category, wikiConfig });
            return;
        } catch (err) {
            return sendInteractionError(interaction, err, 'contribs');
        }
    } else if (interaction.commandName === 'speedrun') {
        try {
            const subCommand = interaction.options.getSubcommand();

            if (!isSpeedrunGameEnabled(interaction.guildId, subCommand)) {
                return interaction.reply({
                    content: "That speedrun game is disabled in this server.",
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
            }

            let response;
            if (subCommand === 'sb64') {
                const categoryId = interaction.options.getString('category');
                const character = interaction.options.getString('character') || SB64_DEFAULTS.CHARACTER; // default to both
                const glitches = interaction.options.getBoolean('glitches');

                const variables = {};
                variables[SB64_VARIABLES.CHARACTER] = character;
                variables[SB64_VARIABLES.GLITCHES] = glitches ? SB64_DEFAULTS.GLITCHES_ON : SB64_DEFAULTS.GLITCHES_OFF; // true = glitches, false/null = glitchless

                response = await handleSpeedrunRequest(interaction, 'sb64', categoryId, null, variables);
            } else if (subCommand === 'sr') {
                const filter = interaction.options.getString('filter');
                const version = interaction.options.getString('version');
                let levelId = interaction.options.getString('level');
                const events = interaction.options.getString('events') || SR_DEFAULTS.EVENTS; // default to no events

                const variables = {};
                variables[SR_VARIABLES.EVENTS] = events;

                let categoryId;
                if (filter === 'individual_map') {
                    if (!levelId) {
                        return interaction.reply({ content: 'You must select a level when using the "Individual map" filter.', flags: MessageFlags.Ephemeral });
                    }
                    if (version === 'v13') {
                        categoryId = SR_CATEGORY_IDS.INDIVIDUAL_LEVELS_V13;
                    } else if (version === 'v12') {
                        categoryId = SR_CATEGORY_IDS.INDIVIDUAL_LEVELS_V12;
                    } else if (version === 'v10') {
                        categoryId = SR_CATEGORY_IDS.INDIVIDUAL_LEVELS_V10;
                    }
                } else {
                    // full game or full game with lobby
                    categoryId = SR_CATEGORY_IDS.ALL_MAPS;
                    levelId = null; // ensure levelId is cleared for full-game categories

                    if (filter === 'full_game_lobby') {
                        variables[SR_VARIABLES.VERSIONS] = SR_DEFAULTS.VERSION_LOBBY;
                    } else {
                        if (version === 'v13') {
                            variables[SR_VARIABLES.VERSIONS] = SR_DEFAULTS.VERSION_V13;
                        } else if (version === 'v12') {
                            variables[SR_VARIABLES.VERSIONS] = SR_DEFAULTS.VERSION_V12;
                        } else if (version === 'v10') {
                            variables[SR_VARIABLES.VERSIONS] = SR_DEFAULTS.VERSION_V11; // map V10 to V11 for full game
                        }
                    }
                }

                response = await handleSpeedrunRequest(interaction, 'sr', categoryId, levelId, variables);
            } else if (subCommand === 'abj') {
                const categoryId = interaction.options.getString('category');
                response = await handleSpeedrunRequest(interaction, 'abj', categoryId);
            } else if (subCommand === 'utg') {
                const categoryId = interaction.options.getString('category');
                const subcategoryId = interaction.options.getString('subcategory');
                const variables = (subcategoryId && categoryId === 'w2077y8k')
                    ? { [UTG_VARIABLES.SUB_CATEGORY]: subcategoryId }
                    : {};
                response = await handleSpeedrunRequest(interaction, 'utg', categoryId, null, variables);
            } else if (subCommand === 'ufg') {
                const categoryId = interaction.options.getString('category');
                response = await handleSpeedrunRequest(interaction, 'ufg', categoryId);
            } else {
                return interaction.reply({ content: 'Unknown subcommand.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }

            trackCardOwner(response, interaction.user.id);
        } catch (err) {
            return sendInteractionError(interaction, err, 'speedrun');
        }
    } else if (interaction.commandName === 'cosmetic') {
        try {
            if (interaction.guildId !== COSMETIC.guildId) {
                return interaction.reply({ content: 'This command is not available in this server.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            const subCommand = interaction.options.getSubcommand();
            if (subCommand !== 'outfit') {
                return interaction.reply({ content: 'Unknown cosmetic type.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            if (!interaction.deferred && !interaction.replied) await interaction.deferReply(getEphemeralReplyOptions(interaction));

            const name = interaction.options.getString('name');
            const game = interaction.options.getString('game');
            const wikiConfig = getCosmeticWikiConfig(interaction.guildId);
            if (!wikiConfig) {
                return interaction.editReply({ content: "No wiki is configured for cosmetics in this server.", components: [] }).catch(() => {});
            }
            const outfit = await findOutfit(name, game, wikiConfig);
            if (!outfit) {
                return interaction.editReply({ content: `Outfit "${name}" not found.`, components: [] }).catch(() => {});
            }
            const container = await buildOutfitResponse(outfit, wikiConfig, interaction.guildId);
            const response = await interaction.editReply({
                content: "",
                components: [container],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [] }
            });
            trackCardOwner(response, interaction.user.id);
        } catch (err) {
            return sendInteractionError(interaction, err, 'cosmetic');
        }
    } else if (interaction.commandName === 'game') {
        if (!getServerFeature(interaction.guildId, 'robloxGame')) {
            return interaction.reply({ content: 'Roblox game cards are disabled in this server.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        const input = resolveGameInput(interaction.options.getString('game'), getGameShortcuts(interaction.guildId));
        if (!input) {
            return interaction.reply({ content: 'Give me a Roblox game name, game link, place ID (e.g. `16732694052`) or a configured shortcut.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        try {
            if (!interaction.deferred && !interaction.replied) await interaction.deferReply();
            const game = await fetchRobloxGame(input);
            if (game.error) {
                // a name that roblox search had no game for is echoed back; an
                // id that resolved to nothing shows the id itself.
                const shown = String(game.placeId ?? game.query ?? input).slice(0, 1900);
                const label = game.query !== undefined ? "" : "place ID ";
                return interaction.editReply({ content: `No Roblox game found for ${label}\`${shown}\`.`, components: [] }).catch(() => {});
            }
            const response = await interaction.editReply(buildGameMessage(game, interaction.guildId));
            trackCardOwner(response, interaction.user.id);
        } catch (err) {
            return sendInteractionError(interaction, err, 'game');
        }
    } else if (interaction.commandName === 'wiki') {
        // acknowledge before URL-based wiki discovery: it can take longer than
        // the 3 seconds Discord allows for the first response.
        if (!interaction.deferred && !interaction.replied) await interaction.deferReply(getEphemeralReplyOptions(interaction));
        const wikiConfig = await resolveWikiConfigAsync(interaction);

        if (!wikiConfig) {
            await interaction.editReply({ content: 'Unknown wiki selection.' }).catch(() => {});
            return;
        }

        try {
            // just the wiki link, per user request
            const response = await interaction.editReply({
                content: wikiConfig.baseUrl
            });

            trackCardOwner(response, interaction.user.id);
        } catch (err) {
            logInteractionError(interaction, err, "wiki", {
                operation: "sending wiki link",
                wiki: wikiConfig.name,
                baseUrl: wikiConfig.baseUrl
            });
            return replyWithError(interaction, { content: "An error occurred while executing the command.", flags: MessageFlags.Ephemeral });
        }
    } else if (interaction.commandName === 'user' || interaction.commandName === 'random') {
        if (!interaction.deferred && !interaction.replied) await interaction.deferReply(getEphemeralReplyOptions(interaction));
        const wikiConfig = await resolveWikiConfigAsync(interaction, true);
        if (!wikiConfig) {
            await interaction.editReply({ content: 'Unknown wiki selection.' }).catch(() => {});
            return;
        }
        try {
            const pageName = interaction.commandName === 'user'
                ? `User:${interaction.options.getString('username')}`
                : interaction.options.getString('category')
                    ? `Special:RandomInCategory/${interaction.options.getString('category')}`
                    : interaction.options.getBoolean('redirect') === true
                        ? 'Special:RandomRedirect'
                        : interaction.options.getBoolean('rootpage') ? 'Special:RandomRootPage' : 'Special:Random';
            const response = await handleUserRequest(wikiConfig, pageName, interaction, null, interaction.commandName === 'random' ? '🎲' : null);
            trackCardOwner(response, interaction.user.id);
        } catch (err) {
            return sendInteractionError(interaction, err, interaction.commandName);
        }
    } else if (interaction.commandName === 'parse') {
        const subCommand = interaction.options.getSubcommand();
        if (!interaction.deferred && !interaction.replied) await interaction.deferReply(getEphemeralReplyOptions(interaction));
        const wikiConfig = await resolveWikiConfigAsync(interaction);

        if (!wikiConfig) {
            await interaction.editReply({ content: 'Unknown wiki selection.' }).catch(() => {});
            return;
        }

        try {
            let response;
            if (subCommand === 'page') {
                const pageName = interaction.options.getString('page');
                const section = interaction.options.getString('section');
                response = await handleUserRequest(wikiConfig, section ? `${pageName}#${section}` : pageName, interaction);
            } else if (subCommand === 'file') {
                const fileName = interaction.options.getString('file');
                response = await handleFileRequest(wikiConfig, fileName, interaction);
            }

            trackCardOwner(response, interaction.user.id);
        } catch (err) {
            logInteractionError(interaction, err, "parse", {
                operation: `executing /parse ${subCommand}`,
                wiki: wikiConfig.name,
                apiEndpoint: wikiConfig.apiEndpoint
            });
            return replyWithError(interaction, { content: "An error occurred while executing the command.", flags: MessageFlags.Ephemeral });
        }
    }
}

module.exports = {
    handleInteraction,
    handleUserRequest,
    handleMultiplePageRequests,
    getInteractionErrorContext,
    logInteractionError,
    sendMessageReply,
    getInteractionWikiKey,
    getMessageOwnerId,
    getPageReplyAllowedMentions,
    responseMap,
    botToAuthorMap,
    pruneMap,
    trackCardOwner
};
