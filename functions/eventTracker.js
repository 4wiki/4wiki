const fs = require("fs");
const path = require("path");
const { AttachmentBuilder, AuditLogEvent, ChannelSelectMenuBuilder, GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel, GuildScheduledEventStatus, LabelBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags, PermissionFlagsBits, RadioGroupBuilder, RadioGroupOptionBuilder, RoleSelectMenuBuilder, TextDisplayBuilder, TextInputStyle } = require("discord.js");
const { COMMANDS, UPLOAD } = require("../config.js");
const { getServerFeature, getTrackerRoleId, getEventTrackerConfig, getTrackerConfig, getConfiguredGuildIds, getTrackerRoutes, getEventTrackerRoutes, getServerConfig } = require("./serverConfig.js");
const { newContainer } = require("./container.js");
const { formatInlineCode, sleep, retryDelayMs } = require("./utils/index.js");
const { resolveDataFile, writeStateFile } = require("./utils/state.js");
const { registerPanelModal } = require("../bot/panel/registry.js");
const { textInput, MAX_CHANNEL_SELECT_VALUES } = require("../bot/panel/fields.js");

const statePath = resolveDataFile("eventchecker.json", [
    path.join("monitor", "eventchecker.json"),
    path.join("tracker", "eventchecker.json")
]);
let state = {};
const activeChecks = new Set();
const channelCache = new Map();
const warnedChannels = new Set();
const warnedGuilds = new Set();
const guildsCache = { at: 0, value: [] };
const scheduledEventsCache = new Map();
const thumbnailUrlCache = new Map();
const imageBufferCache = new Map();

function recoverUnreadableState(reason) {
    const corruptPath = `${statePath}.corrupt-${Date.now()}`;
    try {
        // keep the unreadable file for diagnosis instead of overwriting it.
        fs.renameSync(statePath, corruptPath);
        console.error(`Event tracker: state file is unreadable (${reason}); kept it at ${corruptPath} and started fresh.`);
        state = {};
        return true;
    } catch (error) {
        console.error(`Event tracker: state file is unreadable (${reason}) and could not be preserved (${error.message}); disabling the tracker.`);
        return false;
    }
}

function loadState() {
    try {
        if (!fs.existsSync(statePath)) {
            fs.mkdirSync(path.dirname(statePath), { recursive: true });
            fs.writeFileSync(statePath, "{}\n");
            state = {};
            return true;
        }

        let parsed;
        try {
            parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
        } catch (error) {
            return recoverUnreadableState(error.message);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return recoverUnreadableState("the root is not a JSON object");
        }
        state = parsed;
        return true;
    } catch (error) {
        console.error("Event tracker: could not read its state file; disabling the tracker:", error.message);
        return false;
    }
}

function saveState() {
    writeStateFile(statePath, state);
}

// roblox doesn't expose a client-side rate limiter, so retry 429/5xx with
// backoff (honouring Retry-After) instead of spamming the endpoint every poll.
async function fetchWithRetry(url, label = url) {
    const attempts = Math.max(1, Math.min(5, Number(getEventTrackerConfig().fetchRetryAttempts) || 3));
    for (let attempt = 1; attempt <= attempts; attempt++) {
        let response;
        try {
            // bound each attempt, including the body read.
            response = await fetch(url, { signal: AbortSignal.timeout(15000) });
        } catch (error) {
            if (attempt === attempts) throw error;
            await sleep(retryDelayMs(null, attempt));
            continue;
        }
        if (response.ok) return response;
        if ((response.status === 429 || response.status >= 500) && attempt < attempts) {
            const delay = retryDelayMs(response, attempt);
            console.warn(
                `[event tracker] ${response.status} from ${label}; retrying in ${Math.ceil(delay / 1000)}s ` +
                `(${attempt}/${attempts})`
            );
            await sleep(delay);
            continue;
        }
        throw new Error(`${response.status} ${response.statusText} (${url})`);
    }
}

async function fetchJson(url) {
    const response = await fetchWithRetry(url);
    return response.json();
}

function getGuildsCached(client) {
    if (Date.now() - guildsCache.at < 60_000 && guildsCache.value.length) return guildsCache.value;
    // client.guilds.fetch() returns partial OAuth2Guilds (no members manager),
    // so use the full Guild objects cached at READY.
    const guilds = [...client.guilds.cache.values()];
    guildsCache.value = guilds;
    guildsCache.at = Date.now();
    return guildsCache.value;
}

async function fetchScheduledEventsCached(guild) {
    const cached = scheduledEventsCache.get(guild.id);
    if (cached && Date.now() - cached.at < 60_000) return cached.value;
    const events = await guild.scheduledEvents.fetch();
    scheduledEventsCache.set(guild.id, { at: Date.now(), value: events });
    return events;
}

// distribution entries can be a plain universe id string or an object with an
// optional `ping: false` to suppress role pings for that universe.
function normalizeGame(channelId, entry) {
    const isObject = entry && typeof entry === "object";
    const universeId = isObject ? (entry.id || entry.universeId) : entry;
    return {
        channelId: String(channelId),
        universeId: String(universeId || ""),
        ping: isObject ? entry.ping !== false : true
    };
}

function getGames(client = null, routeSources = {}) {
    const eventRoutes = routeSources.eventRoutes || getEventTrackerRoutes();
    const trackerRoutes = routeSources.trackerRoutes || getTrackerRoutes();
    const routes = new Map();

    // determine which guilds have explicit event distributions so one guild's
    // event distribution doesn't suppress another guild's tracker fallback.
    const guildsWithEventRoutes = new Set();
    for (const route of eventRoutes.values()) {
        if (route?.ownerGuildId) guildsWithEventRoutes.add(String(route.ownerGuildId));
    }

    const fallbackSuperseded = (channelId, route) => {
        if (route?.ownerGuildId) return false;
        const guildId = client?.channels?.cache?.get?.(channelId)?.guildId;
        return guildId && guildsWithEventRoutes.has(String(guildId));
    };

    for (const [channelId, route] of trackerRoutes.entries()) {
        if (eventRoutes.has(channelId)) continue;
        if (route?.ownerGuildId && guildsWithEventRoutes.has(String(route.ownerGuildId))) continue;
        if (fallbackSuperseded(channelId, route)) continue;
        routes.set(channelId, route);
    }
    for (const [channelId, route] of eventRoutes.entries()) {
        if (fallbackSuperseded(channelId, route)) continue;
        routes.set(channelId, route);
    }

    const games = [];
    for (const [channelId, route] of routes.entries()) {
        const entries = Array.isArray(route.universes) ? route.universes : [route.universes];
        for (const entry of entries) {
            const game = normalizeGame(channelId, entry);
            game.ownerGuildId = route.ownerGuildId ? String(route.ownerGuildId) : null;
            if (game.universeId && game.channelId &&
                !game.channelId.startsWith("DISCORD_") &&
                !game.universeId.startsWith("ROBLOX_")) {
                games.push(game);
            }
        }
    }
    return games;
}

function getRoleId(guildId) {
    const candidates = [
        // the event-specific role wins, matching the /panel priority.
        guildId ? getEventTrackerConfig(guildId).roleId : null,
        guildId ? getTrackerRoleId(guildId) : null,
        getEventTrackerConfig().roleId,
        getTrackerConfig()?.roleId
    ];
    return candidates.find(id =>
        typeof id === "string" && id && !id.startsWith("DISCORD_")
    ) || null;
}

async function canManageServerEvents(guild) {
    if (!guild?.members) return false;
    let member = guild.members.me;
    if (!member) {
        try {
            member = await guild.members.fetchMe();
        } catch {
            return false;
        }
    }
    return Boolean(
        member?.permissions?.has?.(PermissionFlagsBits.CreateEvents) ||
        member?.permissions?.has?.(PermissionFlagsBits.ManageEvents)
    );
}

function getIntervalMs(guildIds = []) {
    const intervals = guildIds
        .map(id => Number(getEventTrackerConfig(id).intervalMs))
        .filter(value => Number.isFinite(value) && value > 0);
    if (intervals.length > 0) return Math.min(...intervals);
    const value = Number(getEventTrackerConfig().intervalMs);
    return Number.isFinite(value) && value > 0 ? value : 5 * 60 * 1000;
}

function getMaxPages(config = getEventTrackerConfig()) {
    const value = Number(config.maxPages);
    return Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : 10;
}

function getEndsBefore(config = getEventTrackerConfig()) {
    if (typeof config.endsBefore === "string" && config.endsBefore) {
        return config.endsBefore;
    }
    const days = Number(config.lookaheadDays);
    // bounded so an extreme value can't produce an invalid date.
    const lookahead = Number.isFinite(days) && days > 0 ? Math.min(days, 36500) : 365;
    return new Date(Date.now() + lookahead * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function getPastEventGraceDays(config = getEventTrackerConfig()) {
    const value = Number(config.pastEventGraceDays);
    return Number.isFinite(value) && value >= 0 ? Math.min(value, 36500) : 7;
}

function getEndsAfter(config = getEventTrackerConfig()) {
    if (typeof config.endsAfter === "string" && config.endsAfter) {
        return config.endsAfter;
    }
    return new Date(Date.now() - getPastEventGraceDays(config) * 24 * 60 * 60 * 1000)
        .toISOString().slice(0, 10);
}

async function prefetchOperatorRouteChannels(client) {
    if (!client?.channels?.fetch) return;
    const hasGuildEventRoutes = [...getEventTrackerRoutes().values()]
        .some(route => route?.ownerGuildId);
    if (!hasGuildEventRoutes) return;

    const operatorChannelIds = new Set([
        ...[...getTrackerRoutes().entries()],
        ...[...getEventTrackerRoutes().entries()]
    ].filter(([, route]) => !route?.ownerGuildId).map(([channelId]) => channelId));

    await Promise.all([...operatorChannelIds].map(async channelId => {
        if (client.channels.cache?.has?.(channelId)) return;
        try {
            await client.channels.fetch(channelId);
        } catch {
            // An inaccessible route cannot be assigned to a guild safely.
        }
    }));
}

function isConfigured() {
    return getGames().length > 0;
}

function normalizeVisibility(value) {
    return String(value || "public").toLowerCase() === "private" ? "private" : "public";
}

// a route saved in another server can't steer this channel's feed.
function ownsRoute(channelId, channel, label, expectedOwner) {
    // event routes are checked first, then the shared tracker routes.
    const liveRoute = getEventTrackerRoutes().get(channelId) || getTrackerRoutes().get(channelId);
    if (!liveRoute) {
        if (!warnedChannels.has(`revoked:${channelId}`)) {
            warnedChannels.add(`revoked:${channelId}`);
            console.warn(`${label}: route for channel ${channelId} was removed; skipping it.`);
        }
        return false;
    }
    if (expectedOwner && expectedOwner !== String(channel.guildId)) {
        if (!warnedChannels.has(`owner:${channelId}`)) {
            warnedChannels.add(`owner:${channelId}`);
            console.warn(`${label}: route for channel ${channelId} belongs to another server; skipping it.`);
        }
        return false;
    }
    return true;
}

// per-destination delivery queue, kept separately from record.events (the
// snapshot used for diffs) and record.discordEvents (the calendar mapping).
function getPendingAnnouncements(record) {
    if (!record.pendingAnnouncements || typeof record.pendingAnnouncements !== "object" || Array.isArray(record.pendingAnnouncements)) {
        record.pendingAnnouncements = {};
    }
    return record.pendingAnnouncements;
}

function announcementEntry(event, status, mediaId, canPing, universeId, previous = null) {
    const { startUtc, endUtc } = getEventTime(event);
    // On an "Event updated" card, remember the old dates so the card can show
    // how far each unix timestamp moved ("30 minutes earlier", etc.).
    const previousStartUtc = status === "Event updated" && previous?.startUtc !== startUtc
        ? (previous?.startUtc || null)
        : null;
    const previousEndUtc = status === "Event updated" && previous?.endUtc !== endUtc
        ? (previous?.endUtc || null)
        : null;
    return {
        eventId: String(event.id),
        status,
        mediaId: mediaId || null,
        canPing: Boolean(canPing),
        universeId: String(universeId),
        event: {
            title: event.title || event.displayTitle || "",
            subtitle: event.subtitle || event.displaySubtitle || "",
            description: event.description || event.displayDescription || "",
            startUtc: startUtc || null,
            endUtc: endUtc || null,
            previousStartUtc,
            previousEndUtc,
            category: getEventCategory(event)
        }
    };
}

function eventFromAnnouncement(entry) {
    return {
        id: entry.eventId,
        title: entry.event.title,
        subtitle: entry.event.subtitle,
        description: entry.event.description,
        previousStartUtc: entry.event.previousStartUtc || null,
        previousEndUtc: entry.event.previousEndUtc || null,
        eventTime: { startUtc: entry.event.startUtc, endUtc: entry.event.endUtc },
        eventCategories: [{ category: entry.event.category, rank: 0 }]
    };
}

function queueAnnouncement(record, destinationId, entry) {
    const pending = getPendingAnnouncements(record);
    const list = Array.isArray(pending[destinationId]) ? pending[destinationId] : [];
    const existingIndex = list.findIndex(item => item.eventId === entry.eventId && item.status === entry.status);
    if (existingIndex === -1) {
        list.push(entry);
    } else {
        // replace queued payload so a newer date change for the same event/status is delivered.
        list[existingIndex] = entry;
    }
    pending[destinationId] = list;
}

async function sendPendingAnnouncement(destination, entry) {
    const image = await getEventImageWithFallback(entry.mediaId, entry.universeId);
    const files = image?.buffer
        ? [new AttachmentBuilder(image.buffer, { name: image.name })]
        : [];
    const thumbnailUrl = image?.buffer
        ? `attachment://${image.name}`
        : image?.url || null;
    const destinationRoleId = entry.canPing ? getRoleId(destination.guildId) : null;

    await destination.send({
        components: buildEventComponents(eventFromAnnouncement(entry), entry.status, thumbnailUrl, destinationRoleId, destination.guildId),
        files,
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: destinationRoleId
            ? { parse: [], roles: [destinationRoleId] }
            : { parse: [] }
    });
}

// retries each destination's queue on every poll, even when the event snapshot
// did not change. an entry is dropped only after its send succeeds.
async function deliverPendingAnnouncements(record, destinations) {
    const pending = getPendingAnnouncements(record);
    const byId = new Map(destinations.map(destination => [destination.id, destination]));
    for (const [destinationId, list] of Object.entries(pending)) {
        if (!Array.isArray(list) || list.length === 0) {
            delete pending[destinationId];
            continue;
        }
        const destination = byId.get(destinationId);
        // the route isn't part of this poll: retry when it comes back.
        if (!destination) continue;
        if (!getServerFeature(destination.guildId, 'eventTracker')) continue;

        while (list.length > 0) {
            try {
                await sendPendingAnnouncement(destination, list[0]);
                list.shift();
                try {
                    saveState();
                } catch (error) {
                    console.warn("Event tracker: delivered an announcement but could not save state:", error.message);
                }
            } catch (error) {
                console.warn(`Event tracker: failed to post in ${destination.id}:`, error.message);
                break; // keep it pending for a later poll
            }
        }
        if (list.length === 0) delete pending[destinationId];
    }
}

// the public v2 endpoint is cursor-paginated (`limit` + `cursor`) and returns
// past events too, so follow cursors up to a safe cap and de-duplicate by id.
function getEventBatch(response) {
    if (!Array.isArray(response?.data)) {
        throw new Error("Unexpected Roblox event response (data must be an array)");
    }
    return response.data;
}

async function fetchEvents(universeId, configs = [getEventTrackerConfig()]) {
    const list = configs.length > 0 ? configs : [getEventTrackerConfig()];
    const maxPages = Math.max(...list.map(cfg => getMaxPages(cfg)));
    const maxLookahead = Math.max(...list.map(cfg => {
        const d = Number(cfg.lookaheadDays);
        return Number.isFinite(d) && d > 0 ? Math.min(d, 36500) : 365;
    }));
    const maxGrace = Math.max(...list.map(cfg => getPastEventGraceDays(cfg)));
    const queryConfig = {
        ...getEventTrackerConfig(),
        lookaheadDays: maxLookahead,
        pastEventGraceDays: maxGrace
    };
    const visibilities = [...new Set(list.map(cfg => normalizeVisibility(cfg.visibility)))];

    const byId = new Map();
    const visibilityEvents = new Map();
    for (const visibility of visibilities) {
        const params = new URLSearchParams({
            endsBefore: getEndsBefore(queryConfig),
            endsAfter: getEndsAfter(queryConfig),
            visibility,
            limit: "100"
        });
        const seenIds = new Set();
        visibilityEvents.set(visibility, seenIds);
        let cursor = "";
        for (let page = 0; page < maxPages; page++) {
            if (cursor) params.set("cursor", cursor);
            else params.delete("cursor");

            const url = `https://apis.roblox.com/virtual-events/v2/universes/${encodeURIComponent(universeId)}/experience-events?${params}`;
            const response = await fetchJson(url);
            const batch = getEventBatch(response);
            for (const event of batch) {
                if (!event?.id) continue;
                seenIds.add(event.id);
                if (!byId.has(event.id)) byId.set(event.id, event);
            }

            const next = response.nextPageCursor;
            if (!next || next === cursor || batch.length === 0) break;
            cursor = next;
        }
    }
    return { events: [...byId.values()], visibilityEvents };
}

// the cache keys are unbounded over a long uptime, so keep it capped like the
// image buffer cache.
function rememberThumbnail(key, url) {
    thumbnailUrlCache.set(key, url);
    while (thumbnailUrlCache.size > 200) {
        thumbnailUrlCache.delete(thumbnailUrlCache.keys().next().value);
    }
}

// create.roblox.com/store/asset/{mediaId} is client-rendered and exposes no
// static image URL. the same media id works with the cookie-free thumbnails
// API, which returns a direct rbxcdn image url for that asset.
async function getEventImageUrl(mediaId) {
    if (!mediaId) return null;
    const key = String(mediaId);
    if (thumbnailUrlCache.has(key)) return thumbnailUrlCache.get(key);
    try {
        const params = new URLSearchParams({
            assetIds: String(mediaId),
            returnPolicy: "PlaceHolder",
            size: "420x420",
            format: "Png",
            isCircular: "false"
        });
        const response = await fetchJson(`https://thumbnails.roblox.com/v1/assets?${params}`);
        const items = Array.isArray(response.data) ? response.data : [];
        const image = items.find(item => item.state === "Completed") || items[0];
        const url = image?.imageUrl || null;
        if (url) rememberThumbnail(key, url);
        return url;
    } catch (error) {
        console.warn(`Could not fetch event thumbnail ${mediaId}:`, error.message);
        return null;
    }
}

// rbxcdn answers HEAD requests with 404, so an external thumbnail URL can be
// rejected by discord's image proxy. downloading the PNG and attaching it
// guarantees the thumbnail renders; fall back to the raw URL if that fails.
async function downloadImage(url, label) {
    if (imageBufferCache.has(url)) return imageBufferCache.get(url);
    try {
        const response = await fetchWithRetry(url, label);
        const contentType = response.headers.get("content-type") || "";
        const name = contentType.includes("jpeg") || contentType.includes("jpg")
            ? "event-thumbnail.jpg"
            : "event-thumbnail.png";
        const image = { url, name, buffer: Buffer.from(await response.arrayBuffer()) };
        imageBufferCache.set(url, image);
        while (imageBufferCache.size > 50) {
            imageBufferCache.delete(imageBufferCache.keys().next().value);
        }
        return image;
    } catch (error) {
        console.warn(`Could not download ${label}:`, error.message);
        return { url, buffer: null };
    }
}

async function getEventImage(mediaId) {
    const url = await getEventImageUrl(mediaId);
    if (!url) return null;
    return downloadImage(url, `event thumbnail ${mediaId}`);
}

// events without a custom thumbnail (`thumbnails: null`) still get an image:
// use the experience icon for the event's universe as a fallback.
async function getUniverseIconUrl(universeId) {
    const key = `icon:${universeId}`;
    const cached = thumbnailUrlCache.get(key);
    if (cached) return cached;
    try {
        const params = new URLSearchParams({
            universeIds: String(universeId),
            size: "512x512",
            format: "Png",
            isCircular: "false"
        });
        const response = await fetchJson(`https://thumbnails.roblox.com/v1/games/icons?${params}`);
        const items = Array.isArray(response.data) ? response.data : [];
        const item = items.find(entry => entry.state === "Completed") || items[0];
        if (!item?.imageUrl) return null;
        rememberThumbnail(key, item.imageUrl);
        return item.imageUrl;
    } catch (error) {
        console.warn(`Could not fetch icon for universe ${universeId}:`, error.message);
        return null;
    }
}

async function getUniverseIconImage(universeId) {
    const url = await getUniverseIconUrl(universeId);
    if (!url) return null;
    return downloadImage(url, `icon for universe ${universeId}`);
}

async function getEventImageUrlWithFallback(mediaId, universeId) {
    const url = mediaId ? await getEventImageUrl(mediaId) : null;
    if (url) return url;
    return getUniverseIconUrl(universeId);
}

// the image shown for an event: its own thumbnail, or the game icon when the
// event has none. shared by the announcement gallery and the Discord event cover.
async function getEventImageWithFallback(mediaId, universeId) {
    let image = mediaId ? await getEventImage(mediaId) : null;
    if (!image?.buffer) {
        const icon = await getUniverseIconImage(universeId);
        if (icon?.buffer) image = icon;
    }
    return image;
}

// discord scheduled events take their cover as a base64 data uri; the content
// type is set from the file name so png and jpeg uploads are both accepted.
function imageDataUri(image) {
    if (!image?.buffer) return null;
    const mime = /\.jpe?g$/i.test(image.name || "") ? "image/jpeg" : "image/png";
    return `data:${mime};base64,${image.buffer.toString("base64")}`;
}

function toUnixSeconds(value) {
    if (!value) return null;
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

// Compares an updated event timestamp with the previous one. Smallest unit is
// minutes (never seconds), largest is days, so a moved date reads as
// "(45 minutes earlier)" or "(2 days later)" right after `<t:...:R>`.
function formatTimeShift(previousUtc, currentUtc) {
    const previous = toUnixSeconds(previousUtc);
    const current = toUnixSeconds(currentUtc);
    if (previous === null || current === null || previous === current) return "";
    const diffMs = (current - previous) * 1000;
    const direction = diffMs < 0 ? "earlier" : "later";
    const absMs = Math.abs(diffMs);
    const dayMs = 24 * 60 * 60 * 1000;
    if (absMs >= dayMs) {
        const days = Math.max(1, Math.round(absMs / dayMs));
        return `(${days} ${days === 1 ? "day" : "days"} ${direction})`;
    }
    const minutes = Math.max(1, Math.round(absMs / 60000));
    return `(${minutes} ${minutes === 1 ? "minute" : "minutes"} ${direction})`;
}

function getEventCategory(event) {
    const categories = Array.isArray(event.eventCategories) ? event.eventCategories : [];
    const ranked = [...categories].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
    return ranked[0]?.category || event.eventCategories?.category || "event";
}

// roblox's category ids are camelCase (newContent, itemDrop, newLocation). the
// card shows them as words, so a reader gets "new content" instead of an id.
const EVENT_CATEGORY_LABELS = {
    newContent: "new content",
    newLocation: "new location",
    itemDrop: "item drop",
    limitedTime: "limited time",
    liveEvent: "live event",
    inGameEvent: "in-game event",
    inPerson: "in-person",
    quest: "quest",
    challenge: "challenge",
    expansion: "expansion",
    update: "update",
    sale: "sale",
    event: "event"
};

function formatEventCategory(category) {
    const raw = String(category ?? "").trim();
    if (!raw) return EVENT_CATEGORY_LABELS.event;
    if (EVENT_CATEGORY_LABELS[raw]) return EVENT_CATEGORY_LABELS[raw];
    // an id we have not seen yet still reads as words: "someNewThing" -> "some new thing".
    return raw
        .replace(/[_-]+/g, " ")
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .trim();
}

function getEventTime(event) {
    return {
        startUtc: event.eventTime?.startUtc || event.startTime || null,
        endUtc: event.eventTime?.endUtc || event.endTime || null
    };
}

// the event's own thumbnail, when it has one.
function getEventMediaId(event) {
    const mediaId = Array.isArray(event.thumbnails)
        ? (event.thumbnails.find(media => media.rank === 0) || event.thumbnails[0])?.mediaId
        : event.thumbnails?.mediaId;
    return mediaId || null;
}

function escapeMarkdown(value) {
    return String(value ?? "").replace(/([\\*_\[\]`~>])/g, "\\$1");
}

function truncate(value, max) {
    const text = String(value ?? "");
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// discord markdown needs a `>` on every line of a blockquote, so a description
// like "this\nand this" renders as two quoted lines instead of one.
function quoteLines(value) {
    return String(value ?? "")
        .split(/\r?\n/)
        .map(line => `> ${line}`)
        .join("\n");
}

function shouldAnnounce(endUtc, config = getEventTrackerConfig()) {
    const endMs = new Date(endUtc).getTime();
    if (!Number.isFinite(endMs)) return true;
    return endMs + getPastEventGraceDays(config) * 24 * 60 * 60 * 1000 >= Date.now();
}

// an event is "started" once its start time has passed but it hasn't ended.
function isEventLive(startUtc, endUtc, now) {
    const start = new Date(startUtc).getTime();
    const end = new Date(endUtc).getTime();
    return Number.isFinite(start) && start <= now && (!Number.isFinite(end) || end > now);
}

function getScheduledEventOptions(event, image = null) {
    const { startUtc, endUtc } = getEventTime(event);
    const start = new Date(startUtc);
    // external events require an end time; fall back to a two-hour event.
    const fallbackEnd = new Date(start.getTime() + 2 * 60 * 60 * 1000);
    const requestedEnd = endUtc ? new Date(endUtc) : fallbackEnd;
    const end = Number.isFinite(requestedEnd.getTime()) && requestedEnd > start
        ? requestedEnd
        : fallbackEnd;

    const options = {
        name: truncate(event.title || event.displayTitle || "Roblox event", 100),
        scheduledStartTime: start,
        scheduledEndTime: end,
        privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
        entityType: GuildScheduledEventEntityType.External,
        entityMetadata: {
            location: truncate(`https://www.roblox.com/events/${event.id}`, 100)
        },
        description: truncate(
            event.description || event.displayDescription || event.subtitle || "",
            1000
        ),
        reason: `Roblox event ${event.id}`
    };
    // the cover is the same image the announcement gallery shows.
    const cover = imageDataUri(image);
    if (cover) options.image = cover;
    return options;
}

// only upcoming or still-running roblox events can have a discord scheduled
// event; discord rejects a start time that's already in the past.
function needsScheduledEvent(event, now, config = getEventTrackerConfig()) {
    const { startUtc, endUtc } = getEventTime(event);
    const start = new Date(startUtc).getTime();
    const end = new Date(endUtc).getTime();
    const grace = getPastEventGraceDays(config) * 24 * 60 * 60 * 1000;
    return (Number.isFinite(start) && start > now - grace) ||
        (Number.isFinite(end) && end > now);
}

const DISCORD_EVENT_FIELDS = new Set([
    "name",
    "description",
    "scheduledStartTime",
    "scheduledEndTime",
    "location",
    "image"
]);

// Discord audit-log change keys for scheduled-event edits.
const AUDIT_CHANGE_TO_FIELD = {
    name: "name",
    description: "description",
    image: "image",
    image_hash: "image",
    scheduled_start_time: "scheduledStartTime",
    scheduled_end_time: "scheduledEndTime",
    entity_metadata: "location",
    location: "location"
};

function discordEventSnapshot(discordEvent) {
    return {
        name: discordEvent.name || "",
        description: discordEvent.description || "",
        startMs: discordEvent.scheduledStartTimestamp ?? null,
        endMs: discordEvent.scheduledEndTimestamp ?? null,
        location: discordEvent.entityMetadata?.location || "",
        imageHash: discordEvent.image || null
    };
}

// Snapshot diffs protect every manual edit made while the bot is tracking the
// event. Audit logs additionally catch manual edits made before this tracking
// existed (older state files), when the bot has View Audit Log permission.
async function fetchAuditLockedFields(guild) {
    const locks = new Map();
    if (typeof guild?.fetchAuditLogs !== "function") return locks;
    try {
        const logs = await guild.fetchAuditLogs({
            type: AuditLogEvent.GuildScheduledEventUpdate,
            limit: 100
        });
        const botId = guild.client?.user?.id;
        for (const entry of logs?.entries?.values?.() ?? []) {
            if (!entry?.targetId || (botId && entry.executorId === botId)) continue;
            const fields = locks.get(entry.targetId) || new Set();
            for (const change of entry.changes ?? []) {
                const field = AUDIT_CHANGE_TO_FIELD[change.key];
                if (field) fields.add(field);
            }
            if (fields.size) locks.set(entry.targetId, fields);
        }
    } catch {
        // no View Audit Log permission (or a transient error): snapshots still
        // protect future manual edits.
    }
    return locks;
}

function detectUserModifiedFields(discordEvent, mapped) {
    if (!mapped?.synced) return [];
    const synced = mapped.synced;
    const pending = mapped.pendingPatch && typeof mapped.pendingPatch === "object" ? mapped.pendingPatch : null;
    const live = discordEventSnapshot(discordEvent);
    const matchesPending = (field, liveValue) =>
        Boolean(pending && Object.prototype.hasOwnProperty.call(pending, field) && liveValue === pending[field]);
    const modified = [];
    if (live.name !== (synced.name ?? "") && !matchesPending("name", live.name)) modified.push("name");
    if (live.description !== (synced.description ?? "") && !matchesPending("description", live.description)) modified.push("description");
    if (live.startMs !== (synced.startMs ?? null) && !matchesPending("startMs", live.startMs)) modified.push("scheduledStartTime");
    if (live.endMs !== (synced.endMs ?? null) && !matchesPending("endMs", live.endMs)) modified.push("scheduledEndTime");
    if (live.location !== (synced.location ?? "") && !matchesPending("location", live.location)) modified.push("location");
    if ((live.imageHash || null) !== (synced.imageHash ?? null) && !matchesPending("imageHash", live.imageHash || null)) modified.push("image");
    return modified;
}

function discordEventLockedFields(discordEvent, mapped, auditFields) {
    const locked = new Set(Array.isArray(mapped?.locked) ? mapped.locked : []);
    for (const field of detectUserModifiedFields(discordEvent, mapped)) locked.add(field);
    for (const field of auditFields ?? []) {
        if (DISCORD_EVENT_FIELDS.has(field)) locked.add(field);
    }
    return locked;
}

function buildDiscordEventEditPatch(discordEvent, options, locked, now = Date.now()) {
    const isActive = discordEvent.status === GuildScheduledEventStatus.Active;
    const patch = {};
    if (!locked.has("name") && discordEvent.name !== options.name) {
        patch.name = options.name;
    }
    if (!locked.has("description") && (discordEvent.description || "") !== options.description) {
        patch.description = options.description;
    }
    if (!locked.has("location") &&
        (discordEvent.entityMetadata?.location || "") !== options.entityMetadata.location) {
        patch.entityMetadata = options.entityMetadata;
    }

    const startMs = options.scheduledStartTime.getTime();
    const endMs = options.scheduledEndTime.getTime();
    // Active events can still have their description, cover, name and end time
    // updated. Discord rejects a start time in the past, so only correct it
    // when the Roblox event was moved into the future.
    const lockedEndMs = locked.has("scheduledEndTime") ? discordEvent.scheduledEndTimestamp : null;
    const startFitsLockedEnd = lockedEndMs === null || startMs < lockedEndMs;
    if (!locked.has("scheduledStartTime") && startFitsLockedEnd && (!isActive || startMs > now) &&
        discordEvent.scheduledStartTimestamp !== startMs) {
        patch.scheduledStartTime = options.scheduledStartTime;
    }
    const effectiveStart = patch.scheduledStartTime
        ? startMs
        : (discordEvent.scheduledStartTimestamp ?? startMs);
    const lockedStartMs = locked.has("scheduledStartTime") ? discordEvent.scheduledStartTimestamp : null;
    const endFitsLockedStart = lockedStartMs === null || endMs > lockedStartMs;
    if (!locked.has("scheduledEndTime") && endFitsLockedStart && (!isActive || (endMs > now && endMs > effectiveStart)) &&
        discordEvent.scheduledEndTimestamp !== endMs) {
        patch.scheduledEndTime = options.scheduledEndTime;
    }
    return patch;
}

function isCompletedOrCanceled(discordEvent) {
    return discordEvent.status === GuildScheduledEventStatus.Completed ||
        discordEvent.status === GuildScheduledEventStatus.Canceled;
}

// one mapping per guild, so the same roblox event can be mirrored in several
// servers. older state files used a single flat map, which is adopted here.
function getGuildEventMap(record, guildId) {
    if (!record.discordEvents || typeof record.discordEvents !== "object") {
        record.discordEvents = {};
    }
    const values = Object.values(record.discordEvents);
    if (values.length > 0 && values.every(value => typeof value === "string")) {
        record.discordEvents = { [guildId]: record.discordEvents };
    }
    if (!record.discordEvents[guildId] || typeof record.discordEvents[guildId] !== "object") {
        record.discordEvents[guildId] = {};
    }
    return record.discordEvents[guildId];
}

// mapping values remember the scheduled event id, the source image last
// applied to its cover, the bot's last known Discord values, and which fields
// a user edited manually (those fields are never overwritten again).
function readEventMapping(mapping, eventId) {
    const value = mapping[eventId];
    if (typeof value === "string") {
        return { id: value, image: null, imageHash: null, synced: null, locked: [] };
    }
    if (value && typeof value === "object" && typeof value.id === "string") {
        return {
            id: value.id,
            image: value.image || null,
            imageHash: value.imageHash || null,
            synced: value.synced && typeof value.synced === "object" ? value.synced : null,
            ...(value.pendingPatch && typeof value.pendingPatch === "object" ? { pendingPatch: value.pendingPatch } : {}),
            locked: Array.isArray(value.locked)
                ? value.locked.filter(field => DISCORD_EVENT_FIELDS.has(field))
                : []
        };
    }
    return null;
}

function writeEventMapping(mapping, eventId, id, image = null, details = {}) {
    const previous = readEventMapping(mapping, eventId) || {};
    mapping[eventId] = {
        ...previous,
        id,
        image: image || null,
        ...details
    };
}

// runs on every poll, including the first one. a discord event is matched by
// its persisted id first and by its roblox event link second, so a lost state
// file or a reschedule can never produce a duplicate. only mismatched, unlocked
// details (or a changed cover image) are edited; unchanged events are left alone.
async function reconcileDiscordEvents(guild, events, mapping, universeId) {
    let existing;
    try {
        existing = await fetchScheduledEventsCached(guild);
    } catch (error) {
        console.warn("Could not list Discord scheduled events:", error.message);
        return;
    }

    const byId = new Map();
    const byLocation = new Map();
    for (const discordEvent of existing.values()) {
        byId.set(discordEvent.id, discordEvent);
        const location = discordEvent.entityMetadata?.location;
        if (location) byLocation.set(location, discordEvent);
    }

    const auditLocked = await fetchAuditLockedFields(guild);
    const guildConfig = getEventTrackerConfig(guild.id);
    const now = Date.now();
    for (const event of events) {
        if (!needsScheduledEvent(event, now, guildConfig)) continue;

        // look up the existing event and compare the thumbnail URL before
        // downloading the image body.
        const baseOptions = getScheduledEventOptions(event, null);
        const location = baseOptions.entityMetadata.location;
        const mapped = readEventMapping(mapping, event.id);
        const discordEvent = (mapped && byId.get(mapped.id)) || byLocation.get(location);

        if (!discordEvent) {
            // can't recreate an event whose start time has already passed.
            if (baseOptions.scheduledStartTime.getTime() <= now) continue;
            // the cached list can be stale; confirm the miss with a fresh list.
            try {
                const fresh = await guild.scheduledEvents.fetch();
                scheduledEventsCache.set(guild.id, { at: Date.now(), value: fresh });
                for (const ev of fresh.values()) {
                    byId.set(ev.id, ev);
                    const loc = ev.entityMetadata?.location;
                    if (loc) byLocation.set(loc, ev);
                }
                const existingFresh = (mapped && fresh.get(mapped.id)) ||
                    [...fresh.values()].find(e => e.entityMetadata?.location === location);
                if (existingFresh) {
                    const sameEvent = Boolean(mapped && mapped.id === existingFresh.id);
                    const freshLocks = discordEventLockedFields(
                        existingFresh,
                        sameEvent ? mapped : null,
                        auditLocked.get(existingFresh.id)
                    );
                    writeEventMapping(mapping, event.id, existingFresh.id,
                        sameEvent ? mapped.image : null, {
                            imageHash: existingFresh.image || null,
                            synced: sameEvent && mapped.synced
                                ? mapped.synced
                                : discordEventSnapshot(existingFresh),
                            locked: [...freshLocks]
                        });
                    continue;
                }
            } catch (error) {
                console.warn(`Could not re-list Discord scheduled events before creating for Roblox event ${event.id}:`, error.message);
            }
            const image = await getEventImageWithFallback(getEventMediaId(event), universeId);
            const imageKey = image?.buffer ? image.url : null;
            const options = getScheduledEventOptions(event, image);
            try {
                const created = await guild.scheduledEvents.create(options);
                writeEventMapping(mapping, event.id, created.id, imageKey, {
                    imageHash: created.image || null,
                    synced: discordEventSnapshot(created),
                    pendingPatch: null,
                    locked: []
                });
                byId.set(created.id, created);
                byLocation.set(location, created);
                // keep the cached collection in sync so the next check reuses it.
                scheduledEventsCache.delete(guild.id);
                console.log(`Created Discord scheduled event ${created.id} for Roblox event ${event.id}`);
            } catch (error) {
                console.warn(`Could not create Discord scheduled event for Roblox event ${event.id}:`, error.message);
            }
            continue;
        }

        if (isCompletedOrCanceled(discordEvent)) continue;

        // adopt an existing event when the state file lost its mapping.
        const current = readEventMapping(mapping, event.id);
        const sameEvent = Boolean(current && current.id === discordEvent.id);
        const locked = discordEventLockedFields(
            discordEvent,
            sameEvent ? current : null,
            auditLocked.get(discordEvent.id)
        );
        const liveSnapshot = discordEventSnapshot(discordEvent);
        let synced = sameEvent && current.synced
            ? { ...current.synced }
            : liveSnapshot;
        let clearedPending = false;
        if (sameEvent && current.pendingPatch) {
            // reconcile fields where a previously unacknowledged bot edit landed.
            for (const [field, expected] of Object.entries(current.pendingPatch)) {
                if (liveSnapshot[field] === expected) synced[field] = expected;
            }
            clearedPending = true;
        }
        const imageHash = sameEvent && current.imageHash
            ? current.imageHash
            : (discordEvent.image || null);
        const sourceImage = sameEvent ? current.image : null;
        if (!sameEvent || !current.synced || clearedPending || current.imageHash !== imageHash ||
            current.locked.length !== locked.size ||
            [...locked].some(field => !current.locked.includes(field))) {
            writeEventMapping(mapping, event.id, discordEvent.id, sourceImage, {
                imageHash,
                synced,
                ...(clearedPending ? { pendingPatch: null } : {}),
                locked: [...locked]
            });
        }

        const patch = buildDiscordEventEditPatch(discordEvent, baseOptions, locked, now);
        let imageKey = sourceImage;
        let imageNeedsUpdate = false;
        if (!locked.has("image")) {
            const candidateUrl = await getEventImageUrlWithFallback(getEventMediaId(event), universeId);
            if (candidateUrl && candidateUrl !== sourceImage) {
                const image = await getEventImageWithFallback(getEventMediaId(event), universeId);
                const cover = imageDataUri(image);
                imageKey = image?.buffer ? image.url : sourceImage;
                if (cover && imageKey !== sourceImage) {
                    patch.image = cover;
                    imageNeedsUpdate = true;
                }
            }
        }
        if (Object.keys(patch).length === 0) continue;
        // record the intended patch before sending so a committed-but-rejected
        // edit is recognized as the bot's own text instead of a manual lock.
        const pendingPatch = {};
        if (patch.name !== undefined) pendingPatch.name = patch.name;
        if (patch.description !== undefined) pendingPatch.description = patch.description;
        if (patch.scheduledStartTime !== undefined) pendingPatch.startMs = patch.scheduledStartTime.getTime();
        if (patch.scheduledEndTime !== undefined) pendingPatch.endMs = patch.scheduledEndTime.getTime();
        if (patch.entityMetadata?.location !== undefined) pendingPatch.location = patch.entityMetadata.location;
        if (Object.keys(pendingPatch).length > 0) {
            writeEventMapping(mapping, event.id, discordEvent.id, sourceImage, {
                imageHash,
                synced,
                pendingPatch,
                locked: [...locked]
            });
        }
        try {
            const updated = await guild.scheduledEvents.edit(discordEvent.id, {
                ...patch,
                reason: `Roblox event ${event.id}`
            });
            const liveUpdated = updated && updated.id
                ? updated
                : {
                    ...discordEvent,
                    ...patch,
                    entityMetadata: patch.entityMetadata
                        ? { ...discordEvent.entityMetadata, ...patch.entityMetadata }
                        : discordEvent.entityMetadata
                };
            writeEventMapping(mapping, event.id, discordEvent.id,
                imageNeedsUpdate ? imageKey : sourceImage, {
                    imageHash: liveUpdated.image || null,
                    synced: discordEventSnapshot(liveUpdated),
                    pendingPatch: null,
                    locked: [...locked]
                });
            scheduledEventsCache.delete(guild.id);
            byId.set(discordEvent.id, liveUpdated);
            if (liveUpdated.entityMetadata?.location) {
                byLocation.set(liveUpdated.entityMetadata.location, liveUpdated);
            }
            console.log(`Updated Discord scheduled event ${discordEvent.id} for Roblox event ${event.id}`);
        } catch (error) {
            console.warn(`Could not update Discord scheduled event ${discordEvent.id} for Roblox event ${event.id}:`, error.message);
        }
    }
}

function buildEventComponents(event, status, imageUrl, pingRoleId, guildId = null) {
    const { startUtc, endUtc } = getEventTime(event);
    const title = event.title || event.displayTitle || "Untitled event";
    const subtitle = event.subtitle || event.displaySubtitle || "";
    const description = event.description || event.displayDescription || "";
    const start = toUnixSeconds(startUtc);
    const end = toUnixSeconds(endUtc);

    // role ping + status stays on its own line above the container, with the
    // status text immediately to the right of the mention.
    const pingMention = pingRoleId ? `<@&${pingRoleId}> ` : "";
    const statusLine = `-# ${pingMention}**${status}** · Categorised under **${formatEventCategory(getEventCategory(event))}**`;
    // square brackets inside a link label break the link, so those titles are
    // shown as inline code instead of a hyperlink.
    const titleLine = /[[\]]/.test(String(title))
        ? formatInlineCode(title)
        : `[${escapeMarkdown(title)}](<https://www.roblox.com/events/${event.id}>)`;
    const startShift = formatTimeShift(event.previousStartUtc, startUtc);
    const endShift = formatTimeShift(event.previousEndUtc, endUtc);
    const startStamp = start
        ? `<t:${start}:R>${startShift ? ` ${startShift}` : ""}`
        : "TBA";
    const endStamp = end
        ? `<t:${end}:R>${endShift ? ` ${endShift}` : ""}`
        : "TBA";
    const lines = [
        `## ${titleLine}`,
        subtitle ? `-# ${truncate(subtitle, 500)}` : "",
        `**Starts** ${startStamp} · **Ends** ${endStamp}`,
        description ? quoteLines(truncate(description, 2500)) : ""
    ].filter(Boolean);

    // components v2 allows 4,000 characters of text across the whole message.
    const content = truncate(lines.join("\n"), Math.max(1, 3950 - statusLine.length));

    const components = [new TextDisplayBuilder().setContent(statusLine)];
    const container = newContainer(guildId)
        .addTextDisplayComponents((textDisplay) => textDisplay.setContent(content));
    if (imageUrl) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder()
                    .setURL(imageUrl)
                    .setDescription(truncate(`${title} event image`, 1024))
            )
        );
    }
    components.push(container);

    return components;
}

async function checkEventTracker(client, game, extraGames = []) {
    const { universeId } = game;
    if (activeChecks.has(universeId)) return;
    activeChecks.add(universeId);

    try {
        const allGames = [game, ...extraGames];
        const destinations = [];
        for (const entry of allGames) {
            let destChannel = channelCache.get(entry.channelId);
            if (!destChannel) {
                try {
                    destChannel = await client.channels.fetch(entry.channelId);
                    channelCache.set(entry.channelId, destChannel);
                } catch (error) {
                    if (!warnedChannels.has(entry.channelId)) {
                        warnedChannels.add(entry.channelId);
                        console.warn(`Event tracker: cannot access channel ${entry.channelId} (${error.message}); skipping it.`);
                    }
                    destChannel = null;
                }
            }
            if (destChannel && !ownsRoute(entry.channelId, destChannel, "Event tracker", entry.ownerGuildId)) destChannel = null;
            if (destChannel) destinations.push({ channel: destChannel, ping: entry.ping !== false });
        }

        // a guild's calendar may only mirror universes it has a route for;
        // operator routes (no owner) are available to every guild.
        const routeOwners = new Set();
        let hasUnownedRoute = false;
        for (const routeGame of allGames) {
            if (routeGame.ownerGuildId) routeOwners.add(String(routeGame.ownerGuildId));
            else hasUnownedRoute = true;
        }

        // mirror scheduled events in every server where they're enabled, not
        // just the server holding the announcement channel.
        const enabledGuilds = [];
        try {
            const guilds = getGuildsCached(client);
            for (const guild of guilds) {
                if (getTrackerConfig()?.guildId && String(guild.id) !== String(getTrackerConfig().guildId)) continue;
                // only a guild that owns a source route (or uses operator routes)
                // may have its calendar populated from this universe.
                if (!hasUnownedRoute && routeOwners.size > 0 && !routeOwners.has(String(guild.id))) continue;
                if (!getServerFeature(guild.id, 'discordEvents') && getEventTrackerConfig(guild.id).createDiscordEvents !== true) continue;
                if (await canManageServerEvents(guild)) {
                    enabledGuilds.push(guild);
                } else if (!warnedGuilds.has(guild.id)) {
                    warnedGuilds.add(guild.id);
                    console.warn(
                        `Event tracker cannot create Discord scheduled events in guild ${guild.id}: ` +
                        "missing Manage Events / Create Events permission."
                    );
                }
            }
        } catch (error) {
            console.warn("Could not list guilds for event sync:", error.message);
        }

        const participatingGuildIds = new Set([
            ...destinations.map(d => d.channel.guildId).filter(Boolean),
            ...enabledGuilds.map(g => g.id)
        ]);
        const guildConfigs = [...participatingGuildIds].map(id => getEventTrackerConfig(id));
        const { events, visibilityEvents } = await fetchEvents(universeId, guildConfigs);
        const record = state[universeId] || {};
        const previousEvents = record.events && typeof record.events === "object" ? record.events : {};
        const seedBaseline = record.seeded !== true;

        const snapshot = {};
        const announcements = [];
        const now = Date.now();
        for (const event of events) {
            const { startUtc, endUtc } = getEventTime(event);
            const mediaId = getEventMediaId(event);
            const isLive = isEventLive(startUtc, endUtc, now);
            const current = {
                startUtc,
                endUtc,
                title: event.title || event.displayTitle || "",
                subtitle: event.subtitle || event.displaySubtitle || "",
                description: event.description || event.displayDescription || "",
                category: getEventCategory(event),
                mediaId,
                startedAnnounced: isLive
            };
            snapshot[event.id] = current;

            // first look at a universe (or a fresh state file) is a baseline:
            // historical events are recorded silently, not announced.
            if (seedBaseline) continue;

            const previous = previousEvents[event.id];
            const justStarted = Boolean(previous) && !previous.startedAnnounced && isLive;
            // anything visible on the card changing counts as an update: name,
            // description or details, image, category, or the dates.
            const changed = Boolean(previous) && (
                previous.startUtc !== current.startUtc ||
                previous.endUtc !== current.endUtc ||
                previous.title !== current.title ||
                previous.subtitle !== current.subtitle ||
                previous.description !== current.description ||
                previous.category !== current.category ||
                (previous.mediaId || null) !== current.mediaId
            );
            const status = !previous
                ? "New event"
                : justStarted
                    ? "Event started"
                    : changed
                        ? "Event updated"
                        : null;
            if (!status) continue;

            announcements.push({ event, status, mediaId, endUtc, previous });
        }

        record.events = snapshot;
        record.seeded = true;
        state[universeId] = record;

        // reconcile on every poll (including launch/baseline), in every enabled
        // server, so an announced event with no calendar entry gets one.
        for (const guild of enabledGuilds) {
            const guildConfig = getEventTrackerConfig(guild.id);
            const vis = normalizeVisibility(guildConfig.visibility);
            const visibleSet = visibilityEvents.get(vis);
            const guildEvents = visibleSet ? events.filter(e => visibleSet.has(e.id)) : events;
            await reconcileDiscordEvents(guild, guildEvents, getGuildEventMap(record, guild.id), universeId);
        }

        // queue each announcement per destination using that destination's own
        // ping preference and guild-scoped event filters.
        for (const dest of destinations) {
            if (!getServerFeature(dest.channel.guildId, 'eventTracker')) continue;
            const destConfig = getEventTrackerConfig(dest.channel.guildId);
            const destVis = normalizeVisibility(destConfig.visibility);
            const visibleSet = visibilityEvents.get(destVis);
            for (const { event, status, mediaId, endUtc, previous } of announcements) {
                if (visibleSet && !visibleSet.has(event.id)) continue;
                if (!shouldAnnounce(endUtc, destConfig)) continue;
                queueAnnouncement(record, dest.channel.id, announcementEntry(event, status, mediaId, dest.ping, universeId, previous));
            }
        }
        try {
            saveState();
        } catch (error) {
            // keep the queue in memory and still try to deliver; the next poll
            // saves again.
            console.warn("Event tracker: could not save state before sending:", error.message);
        }

        await deliverPendingAnnouncements(record, destinations.map(d => d.channel));

        console.log(`Events for ${universeId}: ${events.length} checked, ${announcements.length} announced`);
    } catch (error) {
        console.error(`Error checking events for Universe ID ${universeId}:`, error.message);
    } finally {
        activeChecks.delete(universeId);
    }
}

function startEventTracker(client) {
    if (COMMANDS.tracker === false || getEventTrackerConfig().enabled === false) return;
    if (!isConfigured()) {
        console.warn("Event tracker is enabled, but EVENT_TRACKER/TRACKER has no event universes configured yet; polling will start once one is saved.");
    }

    client.once("ready", () => {
        // a broken snapshot must not prevent the poll loop from starting, but
        // it is preserved (or the tracker is disabled) rather than overwritten.
        if (!loadState()) return;

        const trackerGuilds = () => [
            getTrackerConfig().guildId,
            UPLOAD?.guildId,
            ...getConfiguredGuildIds()
        ].filter(Boolean);

        // stagger universes instead of firing them all at the same instant.
        const runCycle = async () => {
            // nothing to poll for unless a destination server enabled the
            // event tracker or discord scheduled events.
            const anyEnabled = trackerGuilds().some(id =>
                getServerFeature(id, "eventTracker") ||
                getServerFeature(id, "discordEvents") ||
                // same predicate as the calendar reconciliation below.
                getEventTrackerConfig(id).createDiscordEvents === true
            );
            if (!anyEnabled) return;

            // Resolve operator destinations before deciding whether a guild's
            // explicit event routes replace fallback routes in that guild.
            await prefetchOperatorRouteChannels(client);

            // one check per universe, delivered to every destination channel.
            const groups = new Map();
            for (const game of getGames(client)) {
                if (!groups.has(game.universeId)) groups.set(game.universeId, []);
                groups.get(game.universeId).push(game);
            }

            const configuredStagger = Number(getEventTrackerConfig().requestStaggerMs);
            const stagger = Number.isFinite(configuredStagger) && configuredStagger >= 0
                ? configuredStagger
                : 750;
            for (const group of groups.values()) {
                await checkEventTracker(client, group[0], group.slice(1));
                if (stagger) await sleep(stagger);
            }
        };

        // reschedules itself so /admin interval changes apply without a restart.
        // a rejected cycle must not stop polling permanently.
        const loop = async () => {
            try {
                await runCycle();
            } catch (error) {
                console.error("Event tracker cycle failed:", error);
            } finally {
                const delay = Math.min(2 ** 31 - 1, Math.max(60 * 1000, Number(getIntervalMs(trackerGuilds())) || 5 * 60 * 1000));
                setTimeout(loop, delay);
            }
        };

        loop();
    });
}

// the event tracker editor belongs to the tracker.
registerPanelModal("eventtracker", (guild, {
    modal,
    formatEventAdvanced,
    getEventChannelDistribution
}) => {
    const event = getEventTrackerConfig(guild.id);
    const roleId = getServerConfig(guild.id).eventTracker?.roleId
        || getServerConfig(guild.id).trackerRoleId
        || "";
    const eventChannels = Object.keys(getEventChannelDistribution(guild.id));
    const visibility = normalizeVisibility(event.visibility);
    modal.setTitle("Event tracker").addLabelComponents(
        new LabelBuilder().setLabel("Visibility").setRadioGroupComponent(
            new RadioGroupBuilder()
                .setCustomId("visibility")
                .setRequired(true)
                .addOptions(
                    new RadioGroupOptionBuilder()
                        .setLabel("Public")
                        .setValue("public")
                        .setDefault(visibility === "public"),
                    new RadioGroupOptionBuilder()
                        .setLabel("Private")
                        .setValue("private")
                        .setDefault(visibility === "private")
                )
        ),
        new LabelBuilder().setLabel("Grace period after an event ends (days)").setTextInputComponent(
            textInput({ id: "graceDays", value: String(event.pastEventGraceDays ?? "") })
        ),
        new LabelBuilder().setLabel("Ping role").setRoleSelectMenuComponent(
            new RoleSelectMenuBuilder()
                .setCustomId("role")
                .setMinValues(0)
                .setMaxValues(1)
                .setRequired(false)
                .setDefaultRoles(...(roleId ? [roleId] : []))
        ),
        new LabelBuilder().setLabel("Channels").setDescription("Where event announcements are posted (up to 25)").setChannelSelectMenuComponent(
            new ChannelSelectMenuBuilder()
                .setCustomId("channels")
                .setMinValues(0)
                .setMaxValues(MAX_CHANNEL_SELECT_VALUES)
                .setRequired(false)
                .setDefaultChannels(...eventChannels.slice(0, MAX_CHANNEL_SELECT_VALUES))
        ),
        new LabelBuilder().setLabel("Advanced").setDescription("intervalMinutes, lookaheadDays, distribution, createDiscordEvents, maxPages").setTextInputComponent(
            textInput({ id: "advanced", value: formatEventAdvanced(guild.id), style: TextInputStyle.Paragraph })
        )
    );
    return modal;
});

module.exports = {
    startEventTracker,
    scheduledEventsCache,
    getGames,
    getEventBatch,
    formatTimeShift,
    buildEventComponents,
    announcementEntry,
    eventFromAnnouncement,
    getScheduledEventOptions,
    getGuildEventMap,
    readEventMapping,
    writeEventMapping,
    discordEventSnapshot,
    detectUserModifiedFields,
    discordEventLockedFields,
    buildDiscordEventEditPatch,
    reconcileDiscordEvents
};
