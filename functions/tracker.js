const fs = require("fs");
const path = require("path");
const { COMMANDS, UPLOAD } = require("../config.js");
const { PermissionFlagsBits, ChannelSelectMenuBuilder, LabelBuilder, RoleSelectMenuBuilder, TextInputStyle } = require("discord.js");
const { getServerFeature, getTrackerRoleId, getVisitPingRoleId, getTrackerConfig, getTrackerDistributions, getConfiguredGuildIds, getTrackerRoutes, getServerConfig } = require("./serverConfig.js");
const { formatMarkdownLink } = require("./utils/index.js");
const { resolveDataFile, writeStateFile } = require("./utils/state.js");
const { registerPanelModal } = require("../bot/panel/registry.js");
const { textInput, MAX_CHANNEL_SELECT_VALUES } = require("../bot/panel/fields.js");

const statePath = resolveDataFile("visitchecker.json", [
    path.join("monitor", "visitchecker.json"),
    path.join("tracker", "visitchecker.json")
]);
let lastAnnouncedVisits = {};
// state keys with unsaved changes: a failed save is retried on later polls.
const dirtyStateKeys = new Set();
const activeChecks = new Set();
const channelCache = new Map();
const warnedChannels = new Set();

// Date's range; larger offsets make toISOString() throw.
const MAX_DATE_MS = 8.64e15;

function loadState() {
    try {
        if (!fs.existsSync(statePath)) {
            fs.mkdirSync(path.dirname(statePath), { recursive: true });
            fs.writeFileSync(statePath, "{}\n");
        }

        const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("the root is not a JSON object");
        }
        lastAnnouncedVisits = parsed;
        return true;
    } catch (error) {
        // keep the unreadable snapshot for diagnosis instead of overwriting it
        // on the next save; if preserving it fails, stop startup so checkpoints
        // cannot overwrite the original file.
        const corruptPath = `${statePath}.corrupt-${Date.now()}`;
        try {
            if (fs.existsSync(statePath)) fs.renameSync(statePath, corruptPath);
            console.error(`Tracker: could not read ${statePath}; kept it at ${corruptPath} and starting without checkpoints:`, error.message);
            lastAnnouncedVisits = {};
            return true;
        } catch (renameError) {
            console.error(`Tracker: could not read ${statePath} (${error.message}) and could not preserve it (${renameError.message}); disabling the tracker.`);
            return false;
        }
    }
}

function saveState() {
    writeStateFile(statePath, lastAnnouncedVisits);
}

// old state entries only had a name/lastVisit/lastUpdatedTimestamp. they have
// no baseline for places or update history, so treat them like a first launch
// instead of announcing everything as new.
function isLegacyRecord(record) {
    return Boolean(record &&
        typeof record.placeIds === "undefined" &&
        typeof record.lastObservedUpdateTimestamp === "undefined");
}

function isConfigured() {
    // getGames() already drops placeholder routes; pause only when none remain.
    return getGames().length > 0;
}

// distribution entries are a universe id string or an object:
//   { "id": "123", "update": true, "visit": true,
//     "updatePing": true, "visitPing": false, "frequency": 1000000 }
// update/visit default to true; pings default to update-only. a legacy "ping"
// key applies to both, and a legacy "universeId" is still read.
function normalizeGame(channelId, entry) {
    const isObject = entry && typeof entry === "object";
    const universeId = isObject ? (entry.id || entry.universeId) : entry;
    return {
        channelId: String(channelId),
        universeId: String(universeId || ""),
        // root place only: no subplace announcements, but visit milestones
        // (a root place stat) and root place updates still post.
        rootPlaceOnly: isObject ? entry.rootPlaceOnly === true : false,
        updatePing: isObject ? (entry.updatePing ?? entry.ping) !== false : true,
        visitPing: isObject ? (entry.visitPing ?? entry.ping) === true : false,
        announceUpdates: isObject ? (entry.updateSet ?? entry.update) !== false : true,
        announceVisits: isObject ? (entry.visitSet ?? entry.visit) !== false : true,
        frequency: isObject && Number(entry.frequency) > 0 ? Number(entry.frequency) : null
    };
}

function getGames() {
    // placeholder ids mean "not configured yet": drop those routes instead of
    // rejecting the whole list, so valid routes keep working.
    const isRealRoute = game =>
        game.universeId && game.channelId &&
        !game.channelId.startsWith("DISCORD_") &&
        !game.universeId.startsWith("ROBLOX_");

    const distribution = getTrackerDistributions();
    if (distribution && typeof distribution === "object" && Object.keys(distribution).length > 0) {
        return Object.entries(distribution).flatMap(([channelId, universes]) => {
            const entries = Array.isArray(universes) ? universes : [universes];
            return entries.map(entry => normalizeGame(channelId, entry));
        }).filter(isRealRoute);
    }

    // backward-compatible support for the original channelId/universeId format.
    const legacy = getTrackerConfig();
    const universeIds = Array.isArray(legacy?.universeId) ? legacy.universeId : [legacy?.universeId];
    const channelIds = Array.isArray(legacy?.channelId) ? legacy.channelId : [legacy?.channelId];

    return universeIds
        // a single channel can be shared by every configured universe.
        .map((universeId, index) => normalizeGame(
            channelIds[index] || (channelIds.length === 1 ? channelIds[0] : "") || "",
            universeId
        ))
        .filter(isRealRoute);
}

async function fetchJson(url) {
    // bound the whole request (including the body read).
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText} (${url})`);
    return response.json();
}

function formatMinutes(milliseconds) {
    return Math.max(1, Math.ceil(milliseconds / 60_000));
}

function gamesUrl(universeId) {
    return `https://games.roblox.com/v1/games?universeIds=${encodeURIComponent(universeId)}`;
}

// a failed post must not abort the whole check: the caller keeps its state
// untouched when this returns false, so the announcement is retried later.
async function sendMessage(channel, content, context) {
    try {
        await channel.send(content);
        return true;
    } catch (error) {
        console.error(`Tracker: could not post to channel ${channel.id}${context ? ` (${context})` : ""}:`, error.message);
        return false;
    }
}

// games.roblox.com hides private universes behind generic placeholders. the
// cookie-free v2 places endpoint (the one used for update detection) still
// returns the real root-place name, so use it as the display-name fallback.
function isPlaceholderName(value) {
    const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
    return normalized === "" ||
        normalized === "[TITLE UNAVAILABLE]" ||
        normalized === "[UNKNOWN]";
}

function resolveGameName(gamesName, rootPlaceName) {
    if (!isPlaceholderName(gamesName)) return gamesName;
    if (!isPlaceholderName(rootPlaceName)) return rootPlaceName;
    return gamesName || rootPlaceName || "Unavailable game";
}

function getUpdateBatchWindowMs(settings = getTrackerConfig()) {
    const value = Number(settings.updateBatchWindowMs);
    return Number.isFinite(value) && value > 0 ? value : 5 * 60 * 1000;
}

function getUpdateMaxBatchAgeMs(settings = getTrackerConfig()) {
    const value = Number(settings.updateMaxBatchAgeMs);
    return Number.isFinite(value) && value > 0 ? value : 10 * 60 * 1000;
}

function getUpdatePingAfterMs(settings = getTrackerConfig()) {
    const value = Number(settings.updatePingAfterMs);
    // clamp to Date's range: baseline seeding subtracts this from Date.now().
    return Number.isFinite(value) && value >= 0 ? Math.min(value, MAX_DATE_MS) : 2 * 60 * 60 * 1000;
}

// every milestone crossed since the last announced one, so a frequency change
// or a long gap never skips milestones. returns null when nothing is due.
function getVisitMilestone(previous, visits, frequency) {
    const freq = Number(frequency);
    const current = Number(visits);
    const prev = Number(previous);
    if (!Number.isSafeInteger(freq) || freq <= 0) return null;
    if (!Number.isSafeInteger(current) || current < 0) return null;
    if (!Number.isSafeInteger(prev) || prev < 0) return null;

    const reached = Math.floor(current / freq) * freq;
    const first = Math.floor(prev / freq) * freq + freq;
    if (reached <= prev) return null;
    return { reached, first, count: Math.floor((reached - first) / freq) + 1 };
}

function formatVisitMilestone(name, milestone, frequency) {
    const { reached, first, count } = milestone;
    const milestones = count === 1
        ? `**${first.toLocaleString()}**`
        : count <= 5
            ? Array.from({ length: count }, (_, index) => (first + index * frequency).toLocaleString()).join(", ")
            : `${first.toLocaleString()}–${reached.toLocaleString()}`;
    return count === 1
        ? `**${name}** has reached ${milestones} visits!`
        : `**${name}** has reached **${reached.toLocaleString()}** visits (passed ${count} milestones: ${milestones})!`;
}

// re-reads just the visit count before posting, so a slow check (rate-limited
// update posts, a long places request) can't announce an old snapshot.
async function fetchVisitCount(universeId) {
    const response = await fetchJson(gamesUrl(universeId));
    const visits = Number(response.data?.[0]?.visits);
    return Number.isSafeInteger(visits) && visits >= 0 ? visits : null;
}

async function flushUpdateBatch(channel, record, now, canPing = true, settings = getTrackerConfig(channel.guildId)) {
    const pending = Array.isArray(record.pendingUpdates) ? record.pendingUpdates : [];
    if (pending.length === 0) return false;
    // saved state may predate the per-place entries; order before batching.
    pending.sort((a, b) => new Date(a.created).getTime() - new Date(b.created).getTime());

    const latestObservedAt = new Date(pending[pending.length - 1].created).getTime();
    const oldestObservedAt = new Date(pending[0].created).getTime();
    const batchWindow = getUpdateBatchWindowMs(settings);
    // a game that updates more often than the batch window would never go
    // quiet, so flush anyway once the oldest pending update is old enough.
    const overdue = Number.isFinite(oldestObservedAt) && now - oldestObservedAt >= getUpdateMaxBatchAgeMs(settings);
    if (!overdue && Number.isFinite(latestObservedAt) && now - latestObservedAt < batchWindow) return false;

    const batch = [];
    let batchStart = null;
    for (const update of pending) {
        const updateTime = new Date(update.created).getTime();
        if (batchStart !== null && updateTime - batchStart > batchWindow) break;
        if (batchStart === null) batchStart = updateTime;
        batch.push(update);
    }

    const firstUpdate = batch[0];
    const lastUpdate = batch[batch.length - 1];
    const span = Math.max(0, new Date(lastUpdate.created).getTime() - new Date(firstUpdate.created).getTime());
    const spanMinutes = formatMinutes(span);
    const message = batch.length > 1
        ? `**${record.name}** updated ${batch.length} times within ${spanMinutes} minute${spanMinutes === 1 ? "" : "s"}!`
        : `**${record.name}** updated <t:${Math.floor(new Date(firstUpdate.created).getTime() / 1000)}:R>!`;

    const previousUpdateAt = record.lastNotifiedUpdateAt ? new Date(record.lastNotifiedUpdateAt).getTime() : null;
    const longEnoughSinceUpdate = previousUpdateAt !== null &&
        new Date(firstUpdate.created).getTime() - previousUpdateAt >= getUpdatePingAfterMs(settings);
    const roleId = getTrackerRoleId(channel.guildId);
    if (!await sendMessage(channel, `${canPing && batch.length === 1 && longEnoughSinceUpdate && roleId ? `<@&${roleId}> ` : ""}${message}`, "update batch")) return false;

    record.lastNotifiedUpdateAt = lastUpdate.created;
    record.pendingUpdates = pending.slice(batch.length);
    return true;
}

// migrates legacy records keyed only by universeId into destination-specific
// `${channelId}:${universeId}` entries before polling so each destination
// keeps independent mutable checkpoint state (e.g. pendingUpdates, lastNotifiedUpdateAt).
function migrateLegacyRecords(games = getGames()) {
    const migratedUniverses = new Set();
    let changed = false;
    for (const game of games) {
        const universeId = String(game.universeId || "");
        const channelId = String(game.channelId || "");
        if (!universeId || !channelId) continue;
        const legacy = lastAnnouncedVisits[universeId];
        if (!legacy || typeof legacy !== "object" || Array.isArray(legacy)) continue;
        const stateKey = `${channelId}:${universeId}`;
        if (!lastAnnouncedVisits[stateKey]) {
            lastAnnouncedVisits[stateKey] = structuredClone(legacy);
            dirtyStateKeys.add(stateKey);
            changed = true;
        }
        migratedUniverses.add(universeId);
    }
    for (const universeId of migratedUniverses) {
        delete lastAnnouncedVisits[universeId];
        changed = true;
    }
    if (changed) {
        try {
            saveState();
            dirtyStateKeys.clear();
        } catch (error) {
            console.error("Tracker: could not save migrated state; will retry on the next poll:", error.message);
        }
    }
    return changed;
}

async function checkTracker(client, game) {
    const { universeId, channelId, rootPlaceOnly = false, updatePing = true, visitPing = false, announceUpdates = true, announceVisits = true, frequency: gameFrequency } = game;
    if (activeChecks.has(universeId)) return;
    activeChecks.add(universeId);

    try {
        const gameResponse = await fetchJson(gamesUrl(universeId));
        const gameData = gameResponse.data?.[0];
        if (!gameData) {
            console.error(`No game data for Universe ID ${universeId}`);
            return;
        }

        const placesResponse = await fetchJson(`https://develop.roblox.com/v2/universes/${encodeURIComponent(universeId)}/places`);
        const places = placesResponse.data || [];
        const currentPlaceMap = places.reduce((map, place) => {
            map[place.id] = place.name;
            return map;
        }, {});
        const currentPlaceIds = Object.keys(currentPlaceMap).map(Number);
        // the v2 endpoint gives each place its own `updated` timestamp. root place
        // changes drive the usual "game updated" message; subplace changes get
        // their own no-ping announcement, so they're compared per place.
        const currentPlaceUpdates = places.reduce((map, place) => {
            if (place.updated) map[place.id] = place.updated;
            return map;
        }, {});
        const rootPlace = places.find(place => place.isRootPlace === true);
        const latestRootUpdate = rootPlace?.updated || null;
        const gameName = resolveGameName(gameData.name, rootPlace?.name);

        // checkpoints are per destination channel, so one channel's update does
        // not consume another channel's announcement.
        const stateKey = `${channelId}:${universeId}`;
        let record = lastAnnouncedVisits[stateKey] || {};
        // snapshot the saved values before mutating the record in place.
        const savedPlaceIds = JSON.stringify(Array.isArray(record.placeIds) ? record.placeIds : null);
        const savedPlaceUpdates = JSON.stringify(
            record.placeUpdates && typeof record.placeUpdates === "object" ? record.placeUpdates : null
        );
        let hasChanges = false;
        const seedBaseline = isLegacyRecord(record);
        if (seedBaseline && typeof record.lastUpdatedTimestamp !== "undefined") {
            delete record.lastUpdatedTimestamp;
            hasChanges = true;
        }
        // when seeding, adopt the current places and their timestamps as the
        // baseline so they aren't announced as new/updated.
        const previousPlaceIds = seedBaseline ? currentPlaceIds : (Array.isArray(record.placeIds) ? record.placeIds : []);
        const newPlaceIds = currentPlaceIds.filter(id => !previousPlaceIds.includes(id));
        const seedPlaceUpdates = typeof record.placeUpdates === "undefined";
        const previousPlaceUpdates = seedPlaceUpdates ? currentPlaceUpdates : (record.placeUpdates || {});
        const updatedPlaces = (seedBaseline || seedPlaceUpdates) ? [] : places.filter(place =>
            place.updated &&
            typeof previousPlaceUpdates[place.id] === "string" &&
            new Date(place.updated).getTime() > new Date(previousPlaceUpdates[place.id]).getTime()
        );
        const rootUpdates = updatedPlaces.filter(place => place.isRootPlace === true);
        const subplaceUpdates = updatedPlaces.filter(place => place.isRootPlace !== true);

        let channel = channelCache.get(channelId);
        if (!channel) {
            try {
                channel = await client.channels.fetch(channelId);
                channelCache.set(channelId, channel);
            } catch (error) {
                if (!warnedChannels.has(channelId)) {
                    warnedChannels.add(channelId);
                    console.warn(`Tracker: cannot access channel ${channelId} (${error.message}); skipping it.`);
                }
                return;
            }
        }

        // one poll serves both aspects; each part checks its own feature and
        // the per-aspect channel lists from /panel (null = every route).
        const canVisit = getServerFeature(channel.guildId, 'visitTracker');
        const canUpdate = getServerFeature(channel.guildId, 'updateTracker');
        if (!canVisit && !canUpdate) return;
        const settings = getTrackerConfig(channel.guildId);
        const canVisitHere = canVisit && (!Array.isArray(settings.visitChannels) || settings.visitChannels.includes(channelId));
        const canUpdateHere = canUpdate && (!Array.isArray(settings.updateChannels) || settings.updateChannels.includes(channelId));
        if (!canVisitHere && !canUpdateHere) return;

        // a route saved in another server can't steer this channel's feed.
        const route = getTrackerRoutes().get(channelId);
        if (route?.ownerGuildId && route.ownerGuildId !== String(channel.guildId)) {
            if (!warnedChannels.has(`owner:${channelId}`)) {
                warnedChannels.add(`owner:${channelId}`);
                console.warn(`Tracker: route for channel ${channelId} belongs to another server; skipping it.`);
            }
            return;
        }

        const pingRoleId = getTrackerRoleId(channel.guildId);
        const visitPingRoleId = getVisitPingRoleId(channel.guildId);

        // posting needs Send Messages (or Send Messages in Threads).
        const permissions = channel.permissionsFor?.(client.user);
        const requiredPermission = channel.isThread?.()
            ? PermissionFlagsBits.SendMessagesInThreads
            : PermissionFlagsBits.SendMessages;
        if (permissions && !permissions.has(requiredPermission)) {
            if (!warnedChannels.has(channelId)) {
                warnedChannels.add(channelId);
                console.warn(`Tracker: missing ${requiredPermission === PermissionFlagsBits.SendMessagesInThreads ? "Send Messages in Threads" : "Send Messages"} in channel ${channelId}; skipping it.`);
            }
            return;
        }

        if (record.name !== gameName) {
            record.name = gameName;
            hasChanges = true;
        }
        if (typeof record.lastVisit === "undefined") {
            record.lastVisit = 0;
            hasChanges = true;
        }
        if (seedBaseline) {
            // adopt the current milestone as the baseline: a milestone the game
            // already passed before the tracker knew it is not announced, and
            // nothing stays muted afterwards.
            const seedFrequency = Number(gameFrequency || settings.frequency || 10000);
            const seedVisits = Number(gameData.visits);
            if (Number.isSafeInteger(seedFrequency) && seedFrequency > 0 && Number.isFinite(seedVisits) && seedVisits >= 0) {
                record.lastVisit = Math.floor(seedVisits / seedFrequency) * seedFrequency;
                hasChanges = true;
            }
        }

        // visit milestones are handled before the slower place/update work, so
        // the visit count is as fresh as possible when the message is posted.
        const frequency = Number(gameFrequency || settings.frequency);
        const visits = Number(gameData.visits);
        if (Number.isSafeInteger(frequency) && frequency > 0 && Number.isSafeInteger(visits) && visits >= 0) {
            const reached = Math.floor(visits / frequency) * frequency;
            const storedPrevious = Number(record.lastVisit);
            const previousValid = Number.isSafeInteger(storedPrevious) && storedPrevious >= 0;
            if (!previousValid) {
                // an invalid stored checkpoint would poison every comparison:
                // adopt the current milestone as the baseline.
                record.lastVisit = reached;
                hasChanges = true;
            }
            const previous = previousValid ? storedPrevious : reached;
            let milestone = getVisitMilestone(previous, visits, frequency);
            if (milestone) {
                let announced = true;
                if (canVisitHere && announceVisits) {
                    // a slow check (places, rate-limited update posts) must not
                    // announce a milestone from an old snapshot: read the count
                    // again right before posting.
                    try {
                        const freshVisits = await fetchVisitCount(universeId);
                        if (freshVisits !== null) {
                            milestone = getVisitMilestone(previous, Math.max(visits, freshVisits), frequency) || milestone;
                        }
                    } catch (error) {
                        console.warn(`Tracker: could not refresh visits for Universe ID ${universeId}:`, error.message);
                    }
                    // no role configured means no pings at all.
                    const roleId = visitPing && visitPingRoleId ? visitPingRoleId : null;
                    const message = formatVisitMilestone(record.name, milestone, frequency);
                    announced = await sendMessage(channel, `${roleId ? `<@&${roleId}> ` : ""}${message}`, "visit milestone");
                }
                // keep the milestone pending if the post failed.
                if (announced) {
                    record.lastVisit = milestone.reached;
                    hasChanges = true;
                }
            }
        }

        if (newPlaceIds.length > 0) {
            let announced = true;
            // root-place-only entries ignore new subplaces.
            if (canUpdateHere && announceUpdates && !rootPlaceOnly) {
                const newPlacesList = newPlaceIds.map(id => {
                    const name = currentPlaceMap[id] || `Unknown Place (${id})`;
                    return `- ${formatMarkdownLink(name, `https://www.roblox.com/games/${id}`)}`;
                }).join("\n");
                announced = await sendMessage(channel, `**${record.name}** has ${newPlaceIds.length} new subplace${newPlaceIds.length > 1 ? "s" : ""}!\n${newPlacesList}`, "new places");
            }
            // a failed post keeps the old baseline so the places are retried.
            record.placeIds = announced ? currentPlaceIds : previousPlaceIds;
            hasChanges = true;
        } else {
            record.placeIds = currentPlaceIds;
        }

        if (latestRootUpdate && typeof record.lastObservedUpdateTimestamp === "undefined") {
            record.lastObservedUpdateTimestamp = latestRootUpdate;
            record.lastNotifiedUpdateAt = seedBaseline
                ? new Date(Date.now() - getUpdatePingAfterMs(settings)).toISOString()
                : latestRootUpdate;
            record.pendingUpdates = [];
            hasChanges = true;
        }

        if (rootUpdates.length > 0) {
            const pending = Array.isArray(record.pendingUpdates) ? record.pendingUpdates : [];
            for (const place of rootUpdates) {
                // one entry per place and publish time: two places updated at the
                // same second are two updates, not one. legacy entries have no
                // placeId, so they still match on the timestamp alone.
                const known = pending.some(entry =>
                    entry.created === place.updated &&
                    (!entry.placeId || !place.id || String(entry.placeId) === String(place.id))
                );
                if (!known) pending.push({ created: place.updated, placeId: place.id, name: place.name });
            }
            record.pendingUpdates = pending;
            record.lastObservedUpdateTimestamp = rootUpdates.reduce((latest, place) =>
                !latest || new Date(place.updated).getTime() > new Date(latest).getTime()
                    ? place.updated
                    : latest
            , record.lastObservedUpdateTimestamp);
            hasChanges = true;
        }

        if (Array.isArray(record.pendingUpdates) && record.pendingUpdates.length > 0) {
            if (canUpdateHere && announceUpdates) {
                if (await flushUpdateBatch(channel, record, Date.now(), updatePing && Boolean(pingRoleId), settings)) hasChanges = true;
            } else {
                // nothing will be posted: drop the queue so it can't flood later.
                record.pendingUpdates = [];
                hasChanges = true;
            }
        }

        const failedSubplaceIds = new Set();
        if (subplaceUpdates.length > 0) {
            for (const place of subplaceUpdates) {
                const when = `<t:${Math.floor(new Date(place.updated).getTime() / 1000)}:R>`;
                if (canUpdateHere && announceUpdates && !rootPlaceOnly) {
                    const sent = await sendMessage(channel, `**${record.name}**'s subplace ${formatMarkdownLink(place.name || `Place ${place.id}`, `https://www.roblox.com/games/${place.id}`)} updated ${when}!`, "subplace update");
                    if (!sent) failedSubplaceIds.add(place.id);
                }
            }
            hasChanges = true;
        }

        // advance the per-place baseline only after the posts above. a place whose
        // post failed keeps its old timestamp and is announced again next poll.
        record.placeUpdates = { ...currentPlaceUpdates };
        for (const placeId of failedSubplaceIds) {
            if (typeof previousPlaceUpdates[placeId] === "string") record.placeUpdates[placeId] = previousPlaceUpdates[placeId];
            else delete record.placeUpdates[placeId];
        }
        if (seedPlaceUpdates) hasChanges = true;
        // the final baselines (after restoring failed sends) are what gets
        // saved, so they decide whether the record is dirty.
        if (JSON.stringify(record.placeIds ?? null) !== savedPlaceIds) hasChanges = true;
        if (JSON.stringify(record.placeUpdates ?? null) !== savedPlaceUpdates) hasChanges = true;

        if (hasChanges || dirtyStateKeys.has(stateKey)) {
            lastAnnouncedVisits[stateKey] = record;
            dirtyStateKeys.add(stateKey);
            try {
                saveState();
                // the whole snapshot was written, so every key is clean again.
                dirtyStateKeys.clear();
            } catch (error) {
                // keep the acknowledged sends in memory and retry next poll.
                console.error("Tracker: could not save state; will retry on the next poll:", error.message);
            }
        }

        console.log(`${record.name}: ${gameData.visits} visits, Places: ${currentPlaceIds.length}, Root Updated: ${latestRootUpdate || "n/a"}`);
    } catch (error) {
        console.error(`Error checking Universe ID ${universeId}:`, error.message);
    } finally {
        activeChecks.delete(universeId);
    }
}

function startTracker(client) {
    if (COMMANDS.tracker === false) return;

    client.once("ready", () => {
        if (!loadState()) return;
        let warned = false;

        // reschedules itself so /admin changes (interval, distribution) apply
        // without a restart. a throw anywhere in the body must not stop the loop.
        const loop = async () => {
            const startedAt = Date.now();
            let delay = 3 * 60 * 1000;
            try {
                // work is selected per destination server: any server that
                // enabled the tracker gets its channels checked.
                const trackerGuilds = [
                    getTrackerConfig().guildId,
                    UPLOAD?.guildId,
                    ...getConfiguredGuildIds()
                ].filter(Boolean);
                if (!isConfigured()) {
                    if (!warned) {
                        warned = true;
                        console.warn("Tracker is enabled, but TRACKER is not configured; tracker checks are paused.");
                    }
                } else if (trackerGuilds.some(id => getServerFeature(id, "visitTracker") || getServerFeature(id, "updateTracker"))) {
                    warned = false;
                    const games = getGames();
                    migrateLegacyRecords(games);
                    for (const game of games) await checkTracker(client, game);
                }
                // the shortest interval any server configured wins, so one
                // server's long interval can't delay another server's checks.
                const intervals = trackerGuilds
                    .map(id => Number(getTrackerConfig(id).intervalMs))
                    .filter(value => Number.isFinite(value) && value > 0);
                delay = Math.min(
                    2 ** 31 - 1,
                    Math.max(60 * 1000, intervals.length > 0 ? Math.min(...intervals) : 3 * 60 * 1000)
                );
            } catch (error) {
                console.error("Tracker loop failed:", error);
            } finally {
                // steady cadence: the next pass starts `delay` after this one began,
                // so a slow pass doesn't push the whole schedule back.
                setTimeout(loop, Math.max(0, delay - (Date.now() - startedAt)));
            }
        };
        loop();
    });
}

// the visit/update tracker editors belong to the tracker.
registerPanelModal("tracker", (guild, {
    modal,
    getTrackerDisplayDistribution,
    getAspectChannels,
    formatTrackerAspect
}) => {
    const tracker = getTrackerConfig(guild.id);
    const distribution = getTrackerDisplayDistribution(guild.id);
    const selectedChannels = getAspectChannels(tracker, distribution, "visit");
    const visitPingRoleId = getServerConfig(guild.id).visitPingRoleId || "";
    modal.setTitle("Visit tracker").addLabelComponents(
        new LabelBuilder().setLabel("Channels").setChannelSelectMenuComponent(
            new ChannelSelectMenuBuilder()
                .setCustomId("channels")
                .setMinValues(0)
                .setMaxValues(MAX_CHANNEL_SELECT_VALUES)
                .setRequired(false)
                .setDefaultChannels(...selectedChannels.slice(0, MAX_CHANNEL_SELECT_VALUES))
        ),
        new LabelBuilder().setLabel("Ping role").setDescription("For visit milestones (falls back to the update role)").setRoleSelectMenuComponent(
            new RoleSelectMenuBuilder()
                .setCustomId("role")
                .setMinValues(0)
                .setMaxValues(1)
                .setRequired(false)
                .setDefaultRoles(...(visitPingRoleId ? [visitPingRoleId] : []))
        ),
        new LabelBuilder().setLabel("Visit milestone interval").setTextInputComponent(
            textInput({ id: "frequency", value: String(tracker.frequency || "") })
        ),
        new LabelBuilder().setLabel("Universes (JSON)").setDescription("\"id\" or {\"id\", visitSet, visitPing, frequency, rootPlaceOnly} (rootPlaceOnly = no subplaces)").setTextInputComponent(
            textInput({ id: "universes", value: formatTrackerAspect(distribution, "visit"), style: TextInputStyle.Paragraph })
        )
    );
    return modal;
});

registerPanelModal("updatetracker", (guild, {
    modal,
    getTrackerDisplayDistribution,
    getAspectChannels,
    formatTrackerAspect
}) => {
    const tracker = getTrackerConfig(guild.id);
    const distribution = getTrackerDisplayDistribution(guild.id);
    const selectedChannels = getAspectChannels(tracker, distribution, "update");
    const trackerRoleId = getServerConfig(guild.id).trackerRoleId || "";
    modal.setTitle("Update tracker").addLabelComponents(
        new LabelBuilder().setLabel("Channels").setChannelSelectMenuComponent(
            new ChannelSelectMenuBuilder()
                .setCustomId("channels")
                .setMinValues(0)
                .setMaxValues(MAX_CHANNEL_SELECT_VALUES)
                .setRequired(false)
                .setDefaultChannels(...selectedChannels.slice(0, MAX_CHANNEL_SELECT_VALUES))
        ),
        new LabelBuilder().setLabel("Ping role").setDescription("No role means no pings at all").setRoleSelectMenuComponent(
            new RoleSelectMenuBuilder()
                .setCustomId("role")
                .setMinValues(0)
                .setMaxValues(1)
                .setRequired(false)
                .setDefaultRoles(...(trackerRoleId ? [trackerRoleId] : []))
        ),
        new LabelBuilder().setLabel("Ping again after (hours)").setDescription("Quiet period before a single update can ping again (0 = always)").setTextInputComponent(
            textInput({ id: "pingAfterHours", value: String(Math.round((tracker.updatePingAfterMs || 0) / 3600000)) })
        ),
        new LabelBuilder().setLabel("Universes (JSON)").setDescription("\"id\" or {\"id\", updateSet, updatePing, rootPlaceOnly} (rootPlaceOnly = no subplaces)").setTextInputComponent(
            textInput({ id: "universes", value: formatTrackerAspect(distribution, "update"), style: TextInputStyle.Paragraph })
        )
    );
    return modal;
});

module.exports = { startTracker, normalizeGame, getVisitMilestone, formatVisitMilestone };
