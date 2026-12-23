const crypto = require("crypto");
const { fetch } = require("./utils/index.js");
const { newContainer } = require("./container.js");
const { getServerFeature, getGameShortcuts } = require("./serverConfig.js");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, StringSelectMenuBuilder, TextDisplayBuilder, TextInputStyle } = require("discord.js");
const { registerPanelModal } = require("../bot/panel/registry.js");
const { textInput } = require("../bot/panel/fields.js");

// games.roblox.com hides moderated/private games behind placeholder text.
const PLACEHOLDER_NAME = "[TITLE UNAVAILABLE]";
const PLACEHOLDER_DESCRIPTION = "[DESCRIPTION UNAVAILABLE]";

// accepts a roblox game link (https://www.roblox.com/games/16732694052/Fisch)
// or a bare place id (16732694052).
function parsePlaceId(input) {
    const value = String(input ?? "").trim();
    const fromLink = value.match(/roblox\.com\/games\/(\d+)/i);
    if (fromLink) return fromLink[1];
    if (/^\d+$/.test(value)) return value;
    return null;
}

// a named shortcut from the server config ("crossroads") stands in for its
// place id or link. an input that already is a place id or link is kept as-is,
// and a literal "game:" prefix is accepted too (/game game:crossroads).
function resolveGameInput(input, shortcuts = {}) {
    let value = String(input ?? "").trim();
    if (parsePlaceId(value)) return value;
    const prefixed = value.match(/^game:(.+)$/i);
    if (prefixed) value = prefixed[1].trim();
    const match = Object.entries(shortcuts || {}).find(([name]) => String(name).toLowerCase() === value.toLowerCase());
    return match ? String(match[1]).trim() : value;
}

async function fetchJson(url, timeoutMs = 10000) {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`Roblox API returned HTTP ${response.status} (${url})`);
    return response.json();
}

// omni-search results are cached briefly: autocomplete fires on every
// keystroke, and the same query often repeats.
const SEARCH_CACHE_TTL_MS = 60 * 1000;
const searchCache = new Map();

// roblox's omni-search covers what a shortcut list cannot: any game by name.
// returns the matching games, best first, each { placeId, universeId, name,
// creatorName, playerCount }. the session id is an analytics token, so any
// uuid will do.
async function searchRobloxGames(query, { limit = 25, timeoutMs = 10000 } = {}) {
    const text = String(query ?? "").trim();
    if (!text) return [];
    const cacheKey = text.toLowerCase();
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL_MS) {
        return cached.games.slice(0, limit);
    }

    const params = new URLSearchParams({
        searchQuery: text,
        sessionId: crypto.randomUUID(),
        pageType: "games"
    });
    const json = await fetchJson(`https://apis.roblox.com/search-api/omni-search?${params}`, timeoutMs);
    const groups = Array.isArray(json?.searchResults) ? json.searchResults : [];
    const games = [];
    const seen = new Set();
    for (const group of groups) {
        const contents = Array.isArray(group?.contents) ? group.contents : [];
        for (const content of contents) {
            const placeId = content?.rootPlaceId ? String(content.rootPlaceId) : null;
            if (!placeId || seen.has(placeId)) continue;
            seen.add(placeId);
            games.push({
                placeId,
                universeId: content.universeId ? String(content.universeId) : null,
                name: String(content.name || `Place ${placeId}`).trim(),
                creatorName: String(content.creatorName || "").trim(),
                playerCount: Number(content.playerCount) || 0
            });
        }
    }

    searchCache.set(cacheKey, { at: Date.now(), games });
    while (searchCache.size > 100) searchCache.delete(searchCache.keys().next().value);
    return games.slice(0, limit);
}

async function searchRobloxGame(query) {
    const games = await searchRobloxGames(query, { limit: 1 });
    return games[0]?.placeId || null;
}

// thumbnails and the place list are nice-to-have: their failure must not take
// the whole command down.
async function fetchJsonOptional(url) {
    try {
        return await fetchJson(url);
    } catch (error) {
        console.warn(`Roblox API request failed (${url}):`, error.message);
        return null;
    }
}

function isPlaceholder(value, placeholder) {
    const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
    return normalized === "" || normalized === placeholder;
}

function getCreatorUrl(creator) {
    if (!creator?.id) return null;
    return creator.type === "Group"
        ? `https://www.roblox.com/communities/${creator.id}`
        : `https://www.roblox.com/users/${creator.id}/profile`;
}

function getGameUrl(placeId, canonicalUrlPath) {
    return canonicalUrlPath ? `https://www.roblox.com${canonicalUrlPath}` : `https://www.roblox.com/games/${placeId}`;
}

function viewGameButton(url) {
    return new ButtonBuilder()
        .setLabel("View the game")
        .setStyle(ButtonStyle.Link)
        .setURL(url);
}

// resolves a place id, link or game name to everything the /game card shows.
// returns { error: "invalid" } or { error: "not_found", placeId|query } on failure.
async function fetchRobloxGame(input) {
    const text = String(input ?? "").trim();
    if (!text) return { error: "invalid" };

    // a name that is not a shortcut, id or link is searched on roblox, and the
    // first game result stands in for it.
    let placeId = parsePlaceId(text);
    if (!placeId) {
        placeId = await searchRobloxGame(text);
        if (!placeId) return { error: "not_found", query: text };
    }

    const universeJson = await fetchJson(`https://apis.roblox.com/universes/v1/places/${placeId}/universe`);
    const universeId = universeJson?.universeId;
    if (!universeId) return { error: "not_found", placeId };

    const [gameJson, placesJson, iconJson, thumbnailJson] = await Promise.all([
        fetchJson(`https://games.roblox.com/v1/games?universeIds=${universeId}`),
        fetchJsonOptional(`https://develop.roblox.com/v2/universes/${universeId}/places?limit=100`),
        fetchJsonOptional(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${universeId}&returnPolicy=PlaceHolder&size=512x512&format=Png&isCircular=false`),
        fetchJsonOptional(`https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds=${universeId}&countPerUniverse=1&defaults=true&size=768x432&format=Png&isCircular=false`)
    ]);

    const game = gameJson?.data?.[0] || null;
    const places = Array.isArray(placesJson?.data) ? placesJson.data : null;
    const rootPlace = places?.find(place => place.isRootPlace === true) || null;

    const name = isPlaceholder(game?.name, PLACEHOLDER_NAME)
        ? (rootPlace?.name || "Unknown game")
        : game.name;
    const description = isPlaceholder(game?.description, PLACEHOLDER_DESCRIPTION)
        ? (rootPlace?.description || "")
        : game.description;

    const icon = iconJson?.data?.[0];
    const thumbnail = thumbnailJson?.data?.[0]?.thumbnails?.[0];

    return {
        placeId: String(placeId),
        universeId: String(universeId),
        name,
        description,
        creator: game?.creator?.id ? game.creator : null,
        iconUrl: icon?.state === "Completed" ? icon.imageUrl : null,
        thumbnailUrl: thumbnail?.state === "Completed" ? thumbnail.imageUrl : null,
        gameUrl: getGameUrl(placeId, game?.canonicalUrlPath),
        // the places endpoint includes the root place itself.
        subplaces: places ? places.filter(place => place.isRootPlace !== true).length : null,
        // kept for the subplace select on the card.
        places,
        rootPlaceId: String(game?.rootPlaceId || rootPlace?.id || placeId),
        created: rootPlace?.created || game?.created || null,
        updated: rootPlace?.updated || game?.updated || null
    };
}

// normalizes line breaks and quotes every line with "> ".
function toQuote(text) {
    const normalized = String(text || "")
        .replace(/\r\n?/g, "\n")
        // the api sometimes returns escaped newlines instead of real ones.
        .replace(/\\n/g, "\n")
        .trim();
    if (!normalized) return "";
    return normalized.split("\n").map(line => `> ${line}`).join("\n");
}

// splits text into chunks discord accepts, keeping every line break.
// a single line longer than the limit is hard-split.
function chunkText(text, maxLength = 3800) {
    const chunks = [];
    let current = [];

    const push = () => {
        if (current.length) {
            chunks.push(current.join("\n"));
            current = [];
        }
    };

    for (let line of String(text ?? "").split("\n")) {
        // a single line longer than the limit is hard-split.
        let wasSplit = false;
        while (line.length > maxLength) {
            push();
            chunks.push(line.slice(0, maxLength));
            line = line.slice(maxLength);
            wasSplit = true;
        }
        if (wasSplit && line === "") continue;

        // empty lines count too, so nothing is lost at a chunk boundary.
        if (current.length && [...current, line].join("\n").length > maxLength) push();
        current.push(line);
    }
    push();
    return chunks;
}

const MAX_SELECT_OPTIONS = 25;

// a game description longer than this goes behind a Collapsible.
const COLLAPSIBLE_DESCRIPTION_LENGTH = 300;

// discord.js has no builder for the Collapsible component (type 24) yet, so it
// is plain JSON. ContainerBuilder only calls toJSON() on its children, which
// this object provides, so it can sit inside the card's container.
function buildCollapsible({ label, components, expanded = false }) {
    return {
        toJSON: () => ({
            type: 24,
            items: [{ label, expanded, components }]
        })
    };
}

// the select lists subplaces only; a string select holds at most 25 options.
// the root place is excluded by its flag and by its id.
function getSubplaceOptions(places, rootPlaceId = null) {
    const rootId = String(rootPlaceId ?? places?.find(place => place.isRootPlace === true)?.id ?? "");
    return sortPlaces(places || [])
        .filter(place => place.isRootPlace !== true && (!rootId || String(place.id) !== rootId))
        .slice(0, MAX_SELECT_OPTIONS)
        .map(place => ({
            label: String(place.name || `Place ${place.id}`).slice(0, 100),
            value: String(place.id),
            description: `ID ${place.id}`
        }));
}

function buildSubplacesSelectRow({ universeId, placeId, places, rootPlaceId = null }) {
    const options = getSubplaceOptions(places, rootPlaceId);
    if (options.length === 0) return null;
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`game:place:${universeId}:${placeId}`)
            .setPlaceholder("View subplaces")
            .addOptions(options)
    );
}

function buildGameMessage(game, guildId = null) {
    const container = newContainer(guildId);

    const creatorUrl = getCreatorUrl(game.creator);
    const creatorName = game.creator?.name || "Unknown developer";
    const verified = game.creator?.hasVerifiedBadge === true ? " <:verified:1583566791903281180>" : "";
    const byLine = creatorUrl ? `-# By **[${creatorName}](<${creatorUrl}>)**${verified}` : `-# By **${creatorName}**${verified}`;

    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## ${game.name}\n${byLine}`)
    );

    const gallery = new MediaGalleryBuilder();
    let mediaCount = 0;
    if (game.iconUrl) {
        gallery.addItems(new MediaGalleryItemBuilder().setURL(game.iconUrl).setDescription("Icon"));
        mediaCount++;
    }
    if (game.thumbnailUrl) {
        gallery.addItems(new MediaGalleryItemBuilder().setURL(game.thumbnailUrl).setDescription("Thumbnail"));
        mediaCount++;
    }
    if (mediaCount > 0) container.addMediaGalleryComponents(gallery);

    // the full description as a quote, split into as many text displays as it needs.
    // a long description is folded into a Collapsible so the card stays short.
    const description = toQuote(game.description);
    if (description) {
        const chunks = chunkText(description);
        if (String(game.description ?? "").length > COLLAPSIBLE_DESCRIPTION_LENGTH) {
            // a plain gap (no divider line) sets the collapsible apart from the header.
            container.addSeparatorComponents(
                new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Large).setDivider(false)
            );
            container.components.push(buildCollapsible({
                label: "Game description",
                components: chunks.map(content => ({ type: 10, content }))
            }));
        } else {
            for (const chunk of chunks) {
                container.addTextDisplayComponents(new TextDisplayBuilder().setContent(chunk));
            }
        }
    }

    const dateLine = [
        game.updated ? `**Updated:** ${discordTimestamp(game.updated, "R")}` : null,
        game.created ? `**Created:** ${discordTimestamp(game.created, "D")}` : null
    ].filter(Boolean).join("  •  ");
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent([
        `-# **Universe ID:** ${game.universeId}  •  **Subplaces:** ${game.subplaces === null ? "Unavailable" : game.subplaces}`,
        dateLine ? `-# ${dateLine}` : null
    ].filter(Boolean).join("\n")));

    // the rows sit outside the container, as top-level components. the select
    // shows one subplace at a time instead of every place at once, and carries
    // the ids the interaction handler needs.
    const rows = [];
    const selectRow = buildSubplacesSelectRow(game);
    if (selectRow) rows.push(selectRow);
    rows.push(new ActionRowBuilder().addComponents(viewGameButton(game.gameUrl)));

    return {
        content: "",
        components: [container, ...rows],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
    };
}

// every place of a universe, the root place included.
async function fetchUniversePlaces(universeId) {
    const json = await fetchJson(`https://develop.roblox.com/v2/universes/${universeId}/places?limit=100`);
    return Array.isArray(json?.data) ? json.data : [];
}

// a place's own icon. roblox has no public wide-thumbnail endpoint for a
// single place, so the icon is the only image we can show for a subplace.
async function fetchPlaceIcon(placeId) {
    const json = await fetchJsonOptional(`https://thumbnails.roblox.com/v1/places/gameicons?placeIds=${placeId}&returnPolicy=PlaceHolder&size=512x512&format=Png&isCircular=false`);
    const icon = json?.data?.[0];
    return icon?.state === "Completed" ? icon.imageUrl : null;
}

// discord renders these as local dates/times in the reader's timezone.
function discordTimestamp(value, style = "R") {
    const time = new Date(value).getTime();
    if (!Number.isFinite(time)) return String(value);
    return `<t:${Math.floor(time / 1000)}:${style}>`;
}

function getPlaceMeta(place) {
    const meta = [`ID [${place.id}](<${getGameUrl(place.id)}>)`];
    if (place.updated) meta.push(`Updated ${discordTimestamp(place.updated, "R")}`);
    if (place.created) meta.push(`Created ${discordTimestamp(place.created, "D")}`);
    return `-# ${meta.join("  •  ")}`;
}

// root place first, then the most recently updated.
function sortPlaces(places) {
    return [...places].sort((a, b) => {
        if ((a.isRootPlace === true) !== (b.isRootPlace === true)) return a.isRootPlace === true ? -1 : 1;
        return new Date(b.updated || 0).getTime() - new Date(a.updated || 0).getTime();
    });
}

// one place on its own, reached from the select on a game card.
function buildPlaceDetailsMessage({ universeId, placeId, place, places, iconUrl = null, guildId = null }) {
    const container = newContainer(guildId);

    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `## ${place.name || `Place ${place.id}`}${place.isRootPlace === true ? " (root place)" : ""}`
    ));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(getPlaceMeta(place)));

    if (iconUrl) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(iconUrl).setDescription("Icon")
            )
        );
    }

    const description = toQuote(place.description);
    if (description) {
        for (const chunk of chunkText(description)) {
            container.addTextDisplayComponents(new TextDisplayBuilder().setContent(chunk));
        }
    }

    const rows = [];
    const selectRow = buildSubplacesSelectRow({ universeId, placeId, places });
    if (selectRow) rows.push(selectRow);
    rows.push(new ActionRowBuilder().addComponents(
        viewGameButton(getGameUrl(placeId)),
        new ButtonBuilder()
            .setLabel("Back to game")
            .setStyle(ButtonStyle.Secondary)
            .setCustomId(`game:back:${placeId}`)
    ));

    return {
        content: "",
        components: [container, ...rows],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
    };
}

// the game shortcuts editor lives with the game cards it configures.
registerPanelModal("gameshortcuts", (guild, { modal, formatGameShortcuts }) => {
    // the whole game card feature owns this editor.
    if (!getServerFeature(guild.id, "robloxGame")) return null;
    const shortcuts = getGameShortcuts(guild.id);
    modal.setTitle("Game shortcuts").addLabelComponents(
        new LabelBuilder()
            .setLabel("Shortcuts")
            .setDescription("One per line: name: place ID or game link. Empty = defaults. Used by /game and [[game:...]].")
            .setTextInputComponent(
                textInput({
                    id: "gameShortcuts",
                    value: Object.keys(shortcuts).length > 0 ? formatGameShortcuts(shortcuts) : "",
                    style: TextInputStyle.Paragraph,
                    placeholder: '"crossroads": 1818,\n"test": 10101010'
                })
            )
    );
    return modal;
});

module.exports = { parsePlaceId, resolveGameInput, searchRobloxGame, searchRobloxGames, fetchRobloxGame, buildGameMessage, fetchUniversePlaces, fetchPlaceIcon, buildPlaceDetailsMessage };
