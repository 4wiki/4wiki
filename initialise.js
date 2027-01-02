require("dotenv").config();

const { startStatusRotation } = require("./bot/presence.js");
const { buildDmCommands, syncGuildCommands } = require("./bot/commands.js");
const { handleInteraction, handleUserRequest, handleMultiplePageRequests, logInteractionError, responseMap, botToAuthorMap, pruneMap, trackCardOwner, getMessageOwnerId } = require("./bot/interactions.js");
const {
    beginInlineCardPublication,
    cancelInlineCardPublication,
    editInlineCard,
    finishInlineCardPublication,
    isInlineCardPublicationCurrent,
    setInlineCardPublication,
    advanceInlineCardPublication
} = require("./functions/inlineCardPublication.js");
const { findSyntaxMatches } = require("./bot/messageParser.js");
const { resolveGameInput, fetchRobloxGame, buildGameMessage } = require("./functions/robloxGame.js");
const { startDeletionWatch } = require("./functions/watchers/deletionWatch.js");
const { startTalkWatch } = require("./functions/watchers/talkWatch.js");
const { startRecentChangesWatch, stopRecentChangesWatch } = require("./functions/watchers/recentChanges.js");
const { startTwitterWatch } = require("./integrations/twitter/twitterWatch.js");
const { startTracker } = require("./functions/tracker.js");
const { startEventTracker } = require("./functions/eventTracker.js");
const { sendIntroMessage } = require("./bot/introduction.js");
const { getServerFeature, getDefaultWikiKey, getServerWikis, getServerWikiMap, getGameShortcuts, isWikiEnabled, applyServerProfile, captureServerProfile, archiveServerConfig, restoreServerConfig, startConfigBackups } = require("./functions/serverConfig.js");

const { Client, GatewayIntentBits, MessageFlags, Partials, TextDisplayBuilder } = require("discord.js");

const { INLINE_TEXT } = require("./config.js");
const { setDiscordBotName } = require("./bot/name.js");

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;

// -------------------- utilities --------------------
// wiki presets and prefixes are resolved per server, because /admin can add
// custom wiki presets to a single server.
function getServerWikisAndPrefixes(guildId) {
    const wikis = getServerWikis(guildId);
    const prefixMap = {};
    for (const [key, wiki] of Object.entries(wikis)) {
        if (wiki?.prefix) prefixMap[String(wiki.prefix).toLowerCase()] = key;
    }
    return { wikis, prefixMap };
}

// -------------------- client setup --------------------
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.DirectMessageReactions,
        GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel, Partials.Message, Partials.Reaction],
});

client.once("ready", async () => {
    console.log(`Logged in as ${client.user.tag}`);
    setDiscordBotName(client.user.username);
    startStatusRotation(client);

    // bring back archived settings before anything reads the configuration,
    // then capture whatever discord still has after a redeploy. capturing can
    // mark a server as configured, so it happens before commands are
    // registered. the profile itself isn't re-applied on startup: discord
    // already keeps it, and re-uploading avatars hits the avatar rate limit.
    for (const guild of client.guilds.cache.values()) {
        const result = restoreServerConfig(guild.id, { detailed: true });
        if (result.restored) {
            console.log(`Restored archived settings for ${guild.name || guild.id}.`);
        } else if (result.status === "failed") {
            continue;
        }
        captureServerProfile(guild);
    }

    startDeletionWatch(client);
    startTalkWatch(client);
    try {
        startRecentChangesWatch();
    } catch (error) {
        console.error("Failed to start Recent Changes monitoring:", error.message);
    }
    startTwitterWatch(client);
    startConfigBackups();

    console.log("Registering slash commands...");
    // the global copy is for dms/private channels only. every server gets its
    // own registration, so a failure here must not skip those.
    try {
        await client.application.commands.set(buildDmCommands());
    } catch (err) {
        console.error("Failed to register the global (DM) commands:", err);
    }
    for (const guild of client.guilds.cache.values()) {
        await syncGuildCommands(guild).catch(err =>
            console.error(`Failed to register commands in ${guild.name}:`, err)
        );
    }
    console.log("✅ Registered slash commands.");
});

process.once("exit", stopRecentChangesWatch);

client.on("guildCreate", async guild => {
    if (restoreServerConfig(guild.id)) {
        console.log(`Restored archived settings for ${guild.name || guild.id}.`);
    }

    let adminCommandId = null;
    try {
        const registered = await syncGuildCommands(guild);
        adminCommandId = registered?.find?.(command => command.name === "panel")?.id || null;
    } catch (err) {
        console.error(`Failed to register commands in ${guild.name}:`, err);
    }

    applyServerProfile(guild).catch(err =>
        console.warn(`Failed to apply server profile in ${guild.name}:`, err.message)
    );

    // dm whoever added the bot a short welcome (or refresh the previous one).
    sendIntroMessage(client, guild, adminCommandId).catch(err =>
        console.warn(`Failed to send the intro message for ${guild.name}:`, err.message)
    );
});

client.on("guildDelete", guild => {
    // a discord outage marks the guild unavailable; it wasn't removed.
    if ("available" in guild && !guild.available) return;
    if (archiveServerConfig(guild.id)) {
        console.log(`Archived saved settings for ${guild.name || guild.id}.`);
    }
});

// events
function isUnknownMessageError(error) {
    return error?.code === 10008 || error?.rawError?.code === 10008;
}

function getWikiAndPageFromMatch(match, channel) {
    const isTemplate = match[2] !== undefined;
    const prefix = match[1] || match[3];
    const matchedRaw = (match[2] || match[4]).trim();
    // a leading colon means "main namespace" in wikitext ({{:Page}}, [[:Page]]).
    const escapeDefaultNamespace = matchedRaw.startsWith(":");
    const matchedPageName = escapeDefaultNamespace ? matchedRaw.slice(1).trim() : matchedRaw;
    let rawPageName = matchedPageName;

    // the channel's wiki is also the source wiki for resolving unknown
    // interwiki prefixes. keep this lookup available for both unprefixed
    // pages and prefixes that aren't configured in config.js.
    const channelAndCategoryIds = [
        channel?.id,
        channel?.parentId,
        channel?.parent?.id,
        channel?.parent?.parentId,
        channel?.parent?.parent?.id
    ].filter(Boolean).map(String);
    // keep message handling alive if an older/misconfigured deployment has
    // no WIKI_MAP export yet. the default wiki still handles the message.
    const wikiMap = getServerWikiMap(channel?.guildId);
    const { wikis: serverWikis, prefixMap } = getServerWikisAndPrefixes(channel?.guildId);
    // the first mapping whose wiki is enabled wins, channel before category.
    const configuredId = channelAndCategoryIds.find(id => wikiMap[id] && isWikiEnabled(channel?.guildId, wikiMap[id]));
    const mappedWikiKey = configuredId ? wikiMap[configuredId] : null;
    const defaultWikiKey = mappedWikiKey
        || getDefaultWikiKey(channel?.guildId)
        || Object.keys(serverWikis)[0];
    const defaultWikiConfig = serverWikis[defaultWikiKey];

    // heatmap: is a bot command namespace, not a wiki/interwiki prefix.
    // Reserve it before prefix resolution so inline heatmaps still work even
    // if a wiki or custom preset happens to use the same prefix.
    if (!isTemplate && prefix?.toLowerCase() === "heatmap") {
        return {
            wikiConfig: defaultWikiConfig,
            rawPageName: `heatmap:${matchedPageName}`,
            label: matchedPageName
        };
    }

    let wikiConfig = null;
    if (prefix) {
        // explicit prefixes override the wiki configured for this channel, but
        // only when that preset is enabled in this server.
        const prefixedKey = prefixMap[prefix.toLowerCase()];
        if (prefixedKey && isWikiEnabled(channel?.guildId, prefixedKey)) {
            wikiConfig = serverWikis[prefixedKey];
        }
        // unknown prefixes may be mediawiki interwiki prefixes. keep the
        // original prefix in the page name until handleUserRequest confirms
        // it through the source wiki's interwiki map. this also preserves
        // ordinary local namespaces such as [[File:...]].
        if (!wikiConfig) {
            rawPageName = `${prefix}:${matchedPageName}`;
            wikiConfig = defaultWikiConfig;
        }
    } else {
        wikiConfig = defaultWikiConfig;
    }

    const rawLower = rawPageName.toLowerCase();
    if (rawLower.startsWith("mw:")) {
        rawPageName = "MediaWiki:" + rawPageName.slice(3).trim();
    } else if (rawLower.startsWith("t:")) {
        rawPageName = "Template:" + rawPageName.slice(2).trim();
    }

    // template embeds default to the Template: namespace, like wikitext.
    // {{:this}} (or an explicit namespace such as {{Help:this}}) opts out.
    if (isTemplate && !escapeDefaultNamespace && !rawPageName.includes(":")) {
        rawPageName = `Template:${rawPageName}`;
    }

    return { wikiConfig, rawPageName, label: matchedPageName };
}

const GAME_PREFIX = "game";
// a message full of game links shouldn't become a wall of cards (or a burst
// of Roblox API calls).
const MAX_INLINE_GAMES = 3;

// splits the inline syntax of a message into wiki page requests and game
// embeds. [[game:<place id, roblox link, shortcut or game name>]] behaves like
// /game and takes precedence over a page embed of the same name: while the
// robloxGame feature is on, the game: prefix is reserved for game cards (an
// unknown name is searched on roblox instead of searching a page). with the
// feature off, [[game:...]] is an ordinary page link again.
function getInlineRequests(messageContent, channel) {
    const pageRequests = [];
    const gameInputs = [];
    if (typeof messageContent !== "string") return { pageRequests, gameInputs };

    const robloxGameEnabled = getServerFeature(channel?.guildId, "robloxGame");
    const gameShortcuts = getGameShortcuts(channel?.guildId);

    for (const match of findSyntaxMatches(messageContent)) {
        // {{...}} matches carry the prefix in group 1, [[...]] in group 3.
        const isTemplate = match[2] !== undefined;
        const prefix = isTemplate ? match[1] : match[3];
        const body = (isTemplate ? match[2] : match[4]).trim();

        if (robloxGameEnabled && !isTemplate && prefix && prefix.toLowerCase() === GAME_PREFIX) {
            const resolved = resolveGameInput(body, gameShortcuts);
            if (!gameInputs.includes(resolved)) gameInputs.push(resolved);
            continue;
        }

        const request = getWikiAndPageFromMatch(match, channel);
        if (request) pageRequests.push(request);
    }

    return { pageRequests, gameInputs };
}

// sends the same card as /game for an inline [[game:...]] link.
async function handleGameRequest(input, message, botMessageToEdit = null, publication = null) {
    let game;
    try {
        game = await fetchRobloxGame(input);
    } catch (err) {
        console.warn(`Roblox game lookup failed for ${input}:`, err.message);
        return null;
    }

    if (game.error) {
        // the input is user text: bound it so the message stays under Discord's limit.
        const shownInput = String(input).slice(0, 1900);
        // the original card is a Components V2 message: content must stay null
        // and the text has to be a component, or Discord rejects the edit.
        return botMessageToEdit
            ? editInlineCard(botMessageToEdit.id, publication, () => botMessageToEdit.edit({
                content: null,
                components: [new TextDisplayBuilder().setContent(`No Roblox game found for \`${shownInput}\`.`)],
                flags: MessageFlags.IsComponentsV2,
            })).then(result => result.published ? result.value : null).catch(() => null)
            : message.reply({ content: `No Roblox game found for \`${shownInput}\`.`, allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);
    }

    const payload = buildGameMessage(game, message.guildId);
    const response = botMessageToEdit
        ? await editInlineCard(botMessageToEdit.id, publication, () => botMessageToEdit.edit(payload))
            .then(result => result.published ? result.value : null)
            .catch(() => null)
        : await message.reply({ ...payload, allowedMentions: { parse: [], repliedUser: false } });

    if (response?.id && message.author?.id) {
        botToAuthorMap.set(response.id, message.author.id);
        pruneMap(botToAuthorMap);
        setInlineCardPublication(response.id, publication);
        advanceInlineCardPublication(response.id, publication);
    }
    return response;
}

client.on("messageCreate", async (message) => {
    let publication = null;
    try {
        if (message.author?.bot) return;
        if (INLINE_TEXT === false || !getServerFeature(message.guildId, 'inlineText')) return;

        const { pageRequests, gameInputs } = getInlineRequests(message.content, message.channel);
        publication = pageRequests.length > 0 || gameInputs.length > 0
            ? beginInlineCardPublication(message.id)
            : null;

        // game embeds first, one card per link (up to MAX_INLINE_GAMES).
        let gameResponse = null;
        for (const input of gameInputs.slice(0, MAX_INLINE_GAMES)) {
            const response = await handleGameRequest(input, message, null, publication);
            if (!gameResponse && response?.id) gameResponse = response;
        }
        // when the message also links a wiki page, the page reply is the one
        // tracked for edits, like before.
        if (gameResponse?.id && pageRequests.length === 0) {
            responseMap.set(message.id, gameResponse.id);
            pruneMap(responseMap);
        }

        if (pageRequests.length > 1) {
            const response = await handleMultiplePageRequests(pageRequests, message, null, publication);
            if (response?.id) {
                responseMap.set(message.id, response.id);
                pruneMap(responseMap);
                trackCardOwner(response, message.author.id);
                setInlineCardPublication(response.id, publication);
            }
            return;
        }

        const res = pageRequests[0] || null;
        if (!res) return;

        const { wikiConfig, rawPageName } = res;
        if (wikiConfig) {
            const response = await handleUserRequest(wikiConfig, rawPageName, message, null, null, publication);
            if (response?.id) {
                responseMap.set(message.id, response.id);
                pruneMap(responseMap);
                trackCardOwner(response, message.author.id);
                setInlineCardPublication(response.id, publication);
            }
        }
    } catch (err) {
        // a user can delete the source message while the wiki request is in
        // flight. discord then rejects the eventual reply with 10008.
        if (!isUnknownMessageError(err)) {
            console.error("Error handling message:", err);
        }
    } finally {
        finishInlineCardPublication(publication);
    }
});

client.on("messageUpdate", async (oldMessage, newMessage) => {
    if (newMessage.partial) {
        try {
            await newMessage.fetch();
        } catch (err) {
            console.warn("Failed to fetch updated message:", err.message);
            return;
        }
    }

    if (oldMessage.partial) {
        try {
            await oldMessage.fetch();
        } catch (err) {
            console.warn("Failed to fetch old message content for update comparison:", err.message);
        }
    }

    if (newMessage.author?.bot) return;
    if (oldMessage.content === newMessage.content) return;
    if (!responseMap.has(newMessage.id)) return;
    if (INLINE_TEXT === false || !getServerFeature(newMessage.guildId, 'inlineText')) return;

    const { pageRequests, gameInputs } = getInlineRequests(newMessage.content, newMessage.channel);
    const botMessageId = responseMap.get(newMessage.id);
    const publication = beginInlineCardPublication(newMessage.id);
    let publicationWritten = false;

    try {
        const botMessage = await newMessage.channel.messages.fetch(botMessageId);
        if (!botMessage) return;

        // an edited game link refreshes the card instead of leaving it stale.
        if (gameInputs.length > 0 && pageRequests.length === 0) {
            const response = await handleGameRequest(gameInputs[0], newMessage, botMessage, publication);
            if (response?.id && isInlineCardPublicationCurrent(publication)) {
                responseMap.set(newMessage.id, response.id);
                pruneMap(responseMap);
                setInlineCardPublication(response.id, publication);
                publicationWritten = true;
            }
            return;
        }

        const res = pageRequests[0] || null;
        if (!res) return;

        const { wikiConfig, rawPageName } = res;
        const response = pageRequests.length > 1
            ? await handleMultiplePageRequests(pageRequests, newMessage, botMessage, publication, () => {
                if (isInlineCardPublicationCurrent(publication)) {
                    responseMap.delete(newMessage.id);
                    publicationWritten = true;
                }
            })
            : await handleUserRequest(wikiConfig, rawPageName, newMessage, botMessage, null, publication);
        if (response?.id && isInlineCardPublicationCurrent(publication)) {
            trackCardOwner(response, newMessage.author.id);
            responseMap.set(newMessage.id, response.id);
            pruneMap(responseMap);
            setInlineCardPublication(response.id, publication);
            publicationWritten = true;
        }
    } catch (err) {
        console.warn("Failed to fetch bot message for update:", err.message);
    } finally {
        if (!publicationWritten) cancelInlineCardPublication(publication);
        finishInlineCardPublication(publication);
    }
});

client.on("messageReactionAdd", async (reaction, user) => {
    if (user.bot) return;
    if (reaction.partial) {
        try {
            await reaction.fetch();
        } catch (error) {
            if (!isUnknownMessageError(error)) {
                console.error("Something went wrong when fetching the reaction:", error);
            }
            return;
        }
    }

    const emoji = reaction.emoji.name?.toLowerCase();
    if (emoji === "🗑️" || emoji === "wastebucket") {
        const message = reaction.message;
        if (message.partial) {
            try {
                await message.fetch();
            } catch (error) {
                if (!isUnknownMessageError(error)) {
                    console.error("Something went wrong when fetching the reacted-to message:", error);
                }
                return;
            }
        }
        // don't let an incomplete partial payload bypass the bot-message check.
        if (!message.author?.id || message.author.id !== client.user.id) return;

        let originalAuthorId = botToAuthorMap.get(message.id) || getMessageOwnerId(message);

        if (!originalAuthorId && message.reference?.messageId) {
            try {
                const referencedMsg = await message.channel.messages.fetch(message.reference.messageId);
                originalAuthorId = referencedMsg.author?.id;
                // cache it for next time
                trackCardOwner(message, originalAuthorId);
            } catch (err) {
                console.warn(`Failed to fetch referenced message ${message.reference.messageId} for bot message ${message.id}:`, err);
            }
        }

        if (originalAuthorId && user.id === originalAuthorId) {
            try {
                await message.delete();
                botToAuthorMap.delete(message.id);
            } catch (err) {
                console.warn("Failed to delete message on reaction:", err.message);
            }
        }
    }
});

client.on("interactionCreate", interaction => {
    handleInteraction(interaction).catch(error => {
        logInteractionError(interaction, error, "unhandled");
        const payload = { content: "An error occurred while processing this interaction.", flags: MessageFlags.Ephemeral };
        const response = interaction.deferred || interaction.replied
            ? interaction.followUp(payload)
            : interaction.reply(payload);
        response.catch(replyError => console.error("Failed to send unhandled interaction error reply:", replyError));
    });
});

// the trackers share this client and register their own ready/interval handlers.
startTracker(client);
startEventTracker(client);

client.login(DISCORD_TOKEN);
