const { editMe, COMMANDS, FEATURES, GAME_SHORTCUTS, WIKIS, WIKI_MAP, ADMIN_USER_IDS, UPLOAD, COSMETIC, TRACKER, EVENT_TRACKER, DELETION_CHANNEL_ID, DELETION_CHECK_INTERVAL_MS, DELETION_WIKI, DELETION_CATEGORY, TALK_CHANNEL_ID, TALK_CHECK_INTERVAL_MS, TALK_WIKI, TWITTER_WATCH, EMOJIS } = require("../../config.js");
const {
    getSavedState,
    reloadIfChanged,
    deepMerge,
    updateSavedConfig,
    setServerOverrides
} = require("./store.js");

const GUILD_LOCKED_COMMANDS = {
    upload: UPLOAD?.guildId,
    cosmetic: COSMETIC?.guildId
};

// background features that only run in one server.
const GUILD_LOCKED_FEATURES = {
    // discord scheduled events are derik's feature: only that server.
    discordEvents: TRACKER?.guildId,
    // fih's talk watcher and uploads: only the doors wiki server. the deletion
    // watcher is not locked: every server can enable and configure it.
    talkWatch: UPLOAD?.guildId,
    uploads: UPLOAD?.guildId
};

// speedrun games (sb64, sr, abj, utg, ufg) are available in every server;
// each server picks them in the speedrun configuration modal.

function getServerConfig(guildId) {
    reloadIfChanged();
    const id = guildId ? String(guildId) : null;
    const savedState = getSavedState();
    let config = editMe?.default || {};
    if (id && editMe?.[id]) config = deepMerge(config, editMe[id]);
    if (id && savedState[id]) config = deepMerge(config, savedState[id]);
    return config;
}

function getSavedConfig(guildId) {
    reloadIfChanged();
    const id = guildId ? String(guildId) : null;
    const savedState = getSavedState();
    return id && savedState[id] ? savedState[id] : {};
}

// every server that has saved settings or editMe defaults.
function getConfiguredGuildIds() {
    return [...new Set([
        ...Object.keys(getSavedState()),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ])];
}

// a server counts as set up once it has saved settings (or has editMe defaults).
function isServerConfigured(guildId) {
    if (!guildId) return true;
    const id = String(guildId);
    return Boolean(getSavedState()[id] || editMe?.[id]);
}


function getServerCommandEnabled(guildId, commandName) {
    if (commandName === "panel" || commandName === "setup") return true;
    const lockedGuild = GUILD_LOCKED_COMMANDS[commandName];
    if (lockedGuild && String(guildId) !== String(lockedGuild)) return false;
    if (commandName === "editcount" && !getServerFeature(guildId, "editCountNeue")) return false;
    if (commandName === "heatmap" && !getServerFeature(guildId, "heatmaps")) return false;
    // /game only exists while Roblox game cards are enabled, and an explicit
    // robloxGame feature value takes precedence over the legacy commands.game toggle.
    if (commandName === "game") {
        if (!getServerFeature(guildId, "robloxGame")) return false;
        const config = getServerConfig(guildId);
        if (typeof config.features?.robloxGame === "boolean") {
            return config.features.robloxGame;
        }
    }
    const config = getServerConfig(guildId);
    const value = config.commands?.[commandName];
    // a per-server choice wins over the global default in config.js.
    if (typeof value === "boolean") return value;
    return COMMANDS[commandName] !== false;
}

function isCommandInAnyServer(commandName) {
    return !GUILD_LOCKED_COMMANDS[commandName];
}

// whether a command/feature/preset can run in this server at all (ignoring
// whether it's currently toggled on). used to hide irrelevant options.
function isCommandAvailableInServer(guildId, commandName) {
    const lockedGuild = GUILD_LOCKED_COMMANDS[commandName];
    return !lockedGuild || String(guildId) === String(lockedGuild);
}

function isFeatureAvailableInServer(guildId, featureName) {
    const lockedGuild = GUILD_LOCKED_FEATURES[featureName];
    return !lockedGuild || String(guildId) === String(lockedGuild);
}

function getServerFeature(guildId, featureName) {
    const lockedGuild = GUILD_LOCKED_FEATURES[featureName];
    if (lockedGuild && String(guildId) !== String(lockedGuild)) return false;
    const config = getServerConfig(guildId);
    const value = config.features?.[featureName];
    if (typeof value === "boolean") return value;
    // /game was a command toggle before it became the robloxGame feature.
    // keep reading the old setting until it has been migrated away.
    if (featureName === "robloxGame" && typeof config.commands?.game === "boolean") {
        return config.commands.game;
    }
    // Keep existing heatmap installations enabled until the new feature toggle
    // is explicitly saved in /panel.
    if (featureName === "heatmaps" &&
        typeof config.features?.heatmaps !== "boolean" &&
        config.heatmap?.enabled === true) return true;
    return FEATURES[featureName] === true;
}

function isSpeedrunGameEnabled(guildId, subcommand) {
    const config = getServerConfig(guildId);

    if (!guildId) {
        // dms can't be configured: keep the default games available.
        const games = Array.isArray(config.speedrunGames) ? config.speedrunGames : ["sb64", "sr", "abj"];
        return games.includes(subcommand);
    }

    // nothing is on until a server checks games in the speedrun modal.
    return Array.isArray(config.speedrunGames) && config.speedrunGames.includes(subcommand);
}

function getEnabledWikiKeys(guildId) {
    const config = getServerConfig(guildId);
    const catalogue = getServerWikis(guildId);
    if (Array.isArray(config.wikis) && config.wikis.length > 0) {
        const enabled = config.wikis.filter(key => catalogue[key]);
        // if the saved list references wikis that no longer exist, fall back to
        // everything instead of leaving the server with no usable wiki.
        if (enabled.length > 0) return enabled;
    }
    return Object.keys(catalogue);
}

// the global presets plus the ones added with /admin in this server.
function getCustomWikis(guildId) {
    const config = getServerConfig(guildId);
    const custom = config.customWikis;
    return custom && typeof custom === "object" && !Array.isArray(custom) ? custom : {};
}

function getServerWikis(guildId) {
    const removed = new Set(getRemovedWikiKeys(guildId));
    const all = { ...WIKIS, ...getCustomWikis(guildId) };
    if (removed.size === 0) return all;
    return Object.fromEntries(Object.entries(all).filter(([key]) => !removed.has(key)));
}

// built-in presets a server removed with /admin (reversible with Reset).
function getRemovedWikiKeys(guildId) {
    const list = getServerConfig(guildId).removedWikis;
    return Array.isArray(list) ? list.filter(key => typeof key === "string") : [];
}

function setRemovedWikiKeys(guildId, keys) {
    const id = String(guildId);
    return updateSavedConfig(next => {
        next[id] = next[id] || {};
        if (keys.length > 0) next[id].removedWikis = keys;
        else delete next[id].removedWikis;
    });
}

// removes a custom wiki, or marks a preset as removed for this server (that
// includes custom wikis inherited from editMe, which can't be deleted).
// accepts the internal key or the wiki prefix.
function removeWiki(guildId, key) {
    if (!guildId || !key) return false;
    const id = String(guildId);
    const resolved = resolveWikiKey(id, key) || key;
    if (getSavedState()[id]?.customWikis?.[resolved]) {
        return removeCustomWiki(id, resolved);
    }
    if (WIKIS[resolved] || getCustomWikis(id)[resolved]) {
        const removed = getRemovedWikiKeys(id);
        if (removed.includes(resolved)) return false;
        return setRemovedWikiKeys(id, [...removed, resolved]);
    }
    return false;
}

// a server that saved its own channel -> wiki map replaces the global one.
function getServerWikiMap(guildId) {
    const config = getServerConfig(guildId);
    const savedMap = config.wikiMap;
    if (savedMap && typeof savedMap === "object" && !Array.isArray(savedMap)) return savedMap;
    return WIKI_MAP || {};
}

function resolveWikiKey(guildId, value) {
    if (!value) return null;
    const catalogue = getServerWikis(guildId);
    const input = String(value).trim();
    if (catalogue[input]) return input;

    // wiki names are the user-facing identifier, matched case-insensitively.
    const lower = input.toLowerCase();
    const byName = Object.keys(catalogue).filter(key => String(catalogue[key].name || "").toLowerCase() === lower);
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) {
        // two wikis share a name apart from capitalisation: require exact case.
        const exact = byName.filter(key => catalogue[key].name === input);
        return exact.length === 1 ? exact[0] : null;
    }

    // prefixes still resolve for older configurations.
    return Object.keys(catalogue)
        .find(key => String(catalogue[key].prefix || "").toLowerCase() === lower) || null;
}

function getServerWiki(guildId, wikiKey) {
    if (!wikiKey) return null;
    const catalogue = getServerWikis(guildId);
    return catalogue[wikiKey] || catalogue[resolveWikiKey(guildId, wikiKey)] || null;
}

function setCustomWiki(guildId, key, wiki) {
    if (!guildId) return false;
    const id = String(guildId);
    const merged = getServerConfig(id);
    const catalogue = getServerWikis(id);
    const patch = {
        customWikis: { ...(merged.customWikis || {}), [key]: wiki }
    };
    if (Array.isArray(merged.wikis)) {
        // keep only wikis that still exist, then make sure the new one is on.
        patch.wikis = [...new Set([
            ...merged.wikis.filter(item => catalogue[item] || item === key),
            key
        ])];
    }
    return setServerOverrides(id, patch);
}

// replaces (or clears) the server's channel -> wiki map.
function setWikiMap(guildId, map) {
    if (!guildId) return false;
    const id = String(guildId);
    return updateSavedConfig(next => {
        next[id] = next[id] || {};
        if (Object.keys(map).length > 0) next[id].wikiMap = map;
        else delete next[id].wikiMap;
    });
}

function removeCustomWiki(guildId, key) {
    if (!guildId) return false;
    const id = String(guildId);
    return updateSavedConfig(next => {
        if (!next[id]?.customWikis?.[key]) return false;
        delete next[id].customWikis[key];
        if (Array.isArray(next[id].wikis)) next[id].wikis = next[id].wikis.filter(item => item !== key);
        if (next[id].defaultWiki === key) delete next[id].defaultWiki;
    });
}

// /user and [[User:X]] display options.
function getUserLookupConfig(guildId) {
    const config = getServerConfig(guildId);
    return {
        excludeImplicitGroups: config.excludeImplicitGroups !== false,
        hiddenGroups: Array.isArray(config.hiddenGroups)
            ? config.hiddenGroups.filter(group => typeof group === "string")
            : []
    };
}

// who may use interwiki links. an empty role list = everyone.
function getInterwikiRoles(guildId) {
    const list = getServerConfig(guildId).interwikiRoles;
    return Array.isArray(list) ? list.filter(id => typeof id === "string") : [];
}

function getWatcherChannel(guildId, kind) {
    const config = getServerConfig(guildId);
    const key = kind === "talk" ? "talkChannelId" : "deletionChannelId";
    const saved = config[key];
    if (saved) return saved;
    const fallback = kind === "talk" ? TALK_CHANNEL_ID : DELETION_CHANNEL_ID;
    // config.js channels belong to the deployment's primary (upload) server;
    // every other server configures its own in /panel.
    if (!guildId || String(guildId) === String(UPLOAD?.guildId)) return fallback || null;
    return null;
}

// these features run in one server each, so their saved settings are read from
// that server (config.js values are the defaults).
function getUploadConfig() {
    return { ...UPLOAD, ...(getServerConfig(UPLOAD?.guildId).upload || {}) };
}

function getTrackerConfig(guildId) {
    const id = guildId || TRACKER?.guildId;
    return { ...TRACKER, ...(getServerConfig(id).tracker || {}) };
}

// visit pings can use their own role; it falls back to the update role.
function getVisitPingRoleId(guildId) {
    const config = getServerConfig(guildId);
    return config.visitPingRoleId || getTrackerRoleId(guildId);
}

// every configured route with the server that supplied it (null = operator
// route from config.js). used to enforce route ownership at delivery.
function addDistributionRoutes(routes, distribution, ownerGuildId) {
    if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) return;
    for (const [channelId, universes] of Object.entries(distribution)) {
        routes.set(channelId, { universes, ownerGuildId });
    }
}

function getDistributionRoutes(defaultDistribution, defaultEditDistribution, readGuildDistribution) {
    const routes = new Map();
    addDistributionRoutes(routes, defaultDistribution, null);
    addDistributionRoutes(routes, defaultEditDistribution, null);
    for (const id of getConfiguredGuildIds()) {
        addDistributionRoutes(routes, readGuildDistribution(id), String(id));
    }
    return routes;
}

function getTrackerRoutes() {
    return getDistributionRoutes(
        TRACKER?.distribution,
        editMe?.default?.tracker?.distribution,
        id => getSavedState()[id]?.tracker?.distribution ?? editMe?.[id]?.tracker?.distribution
    );
}

// every server's saved distribution is merged over the global one, so a
// tracker configured in one server still tracks its channels.
function getDistributions(defaultDistribution, section) {
    const merged = {
        ...(defaultDistribution || {}),
        ...(editMe?.default?.[section]?.distribution || {})
    };
    for (const id of getConfiguredGuildIds()) {
        const distribution = getServerConfig(id)[section]?.distribution;
        if (distribution && typeof distribution === "object" && !Array.isArray(distribution)) {
            Object.assign(merged, distribution);
        }
    }
    return merged;
}

function getTrackerDistributions() {
    return getDistributions(TRACKER?.distribution, "tracker");
}

// every server's saved event distribution is merged over the global one, so
// event announcements follow the channels configured in any server.
function getEventTrackerDistributions() {
    return getDistributions(EVENT_TRACKER?.distribution, "eventTracker");
}

// like getTrackerRoutes, but for event distribution routes: the server that
// supplied each channel mapping (null = operator default).
function getEventTrackerRoutes() {
    return getDistributionRoutes(
        EVENT_TRACKER?.distribution,
        editMe?.default?.eventTracker?.distribution,
        id => getSavedState()[id]?.eventTracker?.distribution ?? editMe?.[id]?.eventTracker?.distribution
    );
}

function getEventTrackerConfig(guildId) {
    // retry and request staggering are deployment-owned. Per-guild event
    // options are limited to settings the poller actually applies.
    if (!guildId) return { ...EVENT_TRACKER };
    const saved = { ...(getServerConfig(guildId).eventTracker || {}) };
    delete saved.fetchRetryAttempts;
    delete saved.requestStaggerMs;
    return { ...EVENT_TRACKER, ...saved };
}

function getWatcherInterval(guildId, kind) {
    const config = getServerConfig(guildId);
    const key = kind === "talk" ? "talkCheckIntervalMs" : "deletionCheckIntervalMs";
    return config[key] || (kind === "talk" ? TALK_CHECK_INTERVAL_MS : DELETION_CHECK_INTERVAL_MS);
}

// channels the Twitter watcher relays to. channelIds is the current list;
// channelId is the legacy single-channel value kept for old configs and env.
function resolveTwitterChannelIds(watchConfig) {
    if (!watchConfig || typeof watchConfig !== "object") return [];
    const source = Array.isArray(watchConfig.channelIds)
        ? watchConfig.channelIds
        : (watchConfig.channelId ? [watchConfig.channelId] : []);
    return [...new Set(source.map(id => String(id ?? "").trim()).filter(Boolean))];
}

function getTwitterWatchConfig(guildId) {
    const base = { ...(TWITTER_WATCH || {}) };
    let watchConfig = base;
    const savedWatch = guildId ? getServerConfig(guildId).twitterWatch : null;
    if (savedWatch && typeof savedWatch === "object" && !Array.isArray(savedWatch)) {
        watchConfig = { ...base, ...savedWatch };
    }
    return { ...watchConfig, channelIds: resolveTwitterChannelIds(watchConfig) };
}

function getTwitterWatchGuildConfigs() {
    reloadIfChanged();
    const out = [];
    for (const guildId of getConfiguredGuildIds()) {
        if (!getServerFeature(guildId, "twitterWatch")) continue;
        const cfg = getTwitterWatchConfig(guildId);
        out.push({ guildId: String(guildId), config: { ...cfg, enabled: true } });
    }
    return out;
}

// wiki the deletion watcher reads (config.js default, overridable per server).
// a server that doesn't have the deployment's default wiki falls back to its
// own default wiki instead of failing every check.
function getDeletionWiki(guildId) {
    const config = getServerConfig(guildId);
    if (config.deletionWiki) return config.deletionWiki;
    const catalogue = getServerWikis(guildId);
    if (DELETION_WIKI && catalogue[DELETION_WIKI]) return DELETION_WIKI;
    return getDefaultWikiKey(guildId) || DELETION_WIKI;
}

// normalizes a category setting to a "Category:Name" title. the "Category:"
// prefix is optional, and spaces and underscores are interchangeable (mediawiki
// treats them the same), so every wiki's way of naming its deletion category
// works. the result uses underscores, the canonical wiki form.
function normalizeCategoryTitle(value, fallback = DELETION_CATEGORY || "Category:Candidates_for_deletion") {
    const toTitle = (input) => {
        const raw = String(input ?? "").trim();
        if (!raw) return null;
        const match = raw.match(/^category\s*:\s*(.*)$/i);
        const name = (match ? match[1] : raw).trim().replace(/[_\s]+/g, "_");
        return name ? `Category:${name}` : null;
    };
    return toTitle(value) || toTitle(fallback) || "Category:Candidates_for_deletion";
}

// the category name as people write it: no namespace prefix, spaces instead of
// underscores. used for hints and placeholders, never for queries.
function formatCategoryName(value) {
    return String(value ?? "").replace(/^category\s*:\s*/i, "").replace(/_/g, " ").trim();
}

// category the deletion watcher reads (config.js default, overridable per server).
function getDeletionCategory(guildId) {
    const config = getServerConfig(guildId);
    return normalizeCategoryTitle(config.deletionCategory);
}

// role pinged by deletion notices, stored as a role ID. no default: a server
// only pings a role it selected itself.
function getDeletionRoleId(guildId) {
    const config = getServerConfig(guildId);
    return config.deletionRoleId || null;
}

// wikis the talk page watcher monitors. empty selection falls back to the
// server's default wiki.
function getTalkWikis(guildId) {
    const config = getServerConfig(guildId);
    const catalogue = getServerWikis(guildId);
    const selected = Array.isArray(config.talkWikis)
        ? config.talkWikis.filter(key => catalogue[key])
        : [];
    if (selected.length > 0) return selected;
    const fallback = getDefaultWikiKey(guildId)
        || (catalogue[TALK_WIKI] ? TALK_WIKI : null)
        || Object.keys(catalogue)[0];
    return fallback ? [fallback] : [];
}

function isWikiEnabled(guildId, wikiKey) {
    const normalizedKey = String(wikiKey || "").trim();
    if (!normalizedKey) return true;
    return getEnabledWikiKeys(guildId).some(key => String(key).trim() === normalizedKey);
}

function getDefaultWikiKey(guildId) {
    const config = getServerConfig(guildId);
    const catalogue = getServerWikis(guildId);

    // an explicit default only counts when that wiki is enabled here.
    if (config.defaultWiki && catalogue[config.defaultWiki] && isWikiEnabled(guildId, config.defaultWiki)) {
        return config.defaultWiki;
    }

    // otherwise use the default of the enabled set, or the first enabled wiki.
    const enabled = getEnabledWikiKeys(guildId);
    return enabled.find(key => catalogue[key]?.default) || enabled[0] || null;
}

function getServerProfile(guildId) {
    const config = getServerConfig(guildId);
    return {
        name: typeof config.name === "string" ? config.name : "",
        pfp: typeof config.pfp === "string" ? config.pfp : "",
        bio: typeof config.bio === "string" ? config.bio : "",
        banner: typeof config.banner === "string" ? config.banner : ""
    };
}

function getTrackerRoleId(guildId) {
    const config = getServerConfig(guildId);
    return config.trackerRoleId || TRACKER?.roleId || null;
}

// custom emoji shown on /speedrun buttons (falls back to config.js).
function getSpeedrunEmoji(guildId) {
    const config = getServerConfig(guildId);
    return config.speedrunEmoji || EMOJIS?.speedrun || null;
}

// custom emoji shown in contribution score lists (falls back to config.js).
function getContribsEmoji(guildId) {
    const config = getServerConfig(guildId);
    return config.contribsEmoji || EMOJIS?.contribs || null;
}

// a saved list only replaces the defaults when it has entries: an empty one
// means the field was cleared, so the config.js defaults apply again.
function resolveGameShortcutList(savedList, defaults) {
    if (savedList && typeof savedList === "object" && !Array.isArray(savedList) && Object.keys(savedList).length > 0) {
        return savedList;
    }
    return defaults && typeof defaults === "object" && !Array.isArray(defaults) ? defaults : {};
}

// named shortcuts for /game and [[game:...]], e.g. { crossroads: "1818" }.
// GAME_SHORTCUTS from config.js is the deployment list; a server's saved list
// (from /panel) replaces it. names match case-insensitively.
function getGameShortcuts(guildId) {
    const raw = resolveGameShortcutList(getServerConfig(guildId).gameShortcuts, GAME_SHORTCUTS);
    const shortcuts = {};
    for (const [name, value] of Object.entries(raw)) {
        const key = String(name).trim();
        if (!key || value === null || value === undefined || value === "") continue;
        shortcuts[key] = String(value).trim();
    }
    return shortcuts;
}

// accent color for the bot's container cards, as an RGB integer, or null when
// none is set. accepts "#rrggbb" from config.js and an integer from /panel.
function getContainerColor(guildId) {
    const value = getServerConfig(guildId).containerColor;
    if (typeof value === "string") {
        const match = value.trim().match(/^#?([0-9a-f]{6})$/i);
        return match ? parseInt(match[1], 16) : null;
    }
    return Number.isInteger(value) && value >= 0 && value <= 0xFFFFFF ? value : null;
}

const DEVELOPER_ADMIN_USER_IDS = new Set(["538674236127182866"]);

function isAdminUser(userId) {
    const id = String(userId);
    return DEVELOPER_ADMIN_USER_IDS.has(id) || ADMIN_USER_IDS.map(String).includes(id);
}

// applies the saved profile to the bot's per-server profile. with changedKeys,
// only those fields are sent (so clearing a field removes it); without it,
// only non-empty fields are applied (so a restart doesn't wipe anything).
async function applyServerProfile(guild, changedKeys = null) {
    if (!guild?.members?.editMe) return;
    const profile = getServerProfile(guild.id);
    const options = {};

    const set = (key, option, value, maxLength) => {
        if (changedKeys) {
            if (!changedKeys.includes(key)) return;
            options[option] = value ? String(value).slice(0, maxLength) : null;
        } else if (value) {
            options[option] = String(value).slice(0, maxLength);
        }
    };

    set("name", "nick", profile.name, 32);
    set("bio", "bio", profile.bio, 190);
    set("pfp", "avatar", profile.pfp, 2000);
    set("banner", "banner", profile.banner, 2000);

    // a guild avatar/banner URL contains its server id: never apply one that
    // belongs to a different server.
    const fromOtherGuild = url => {
        const match = String(url || "").match(/\/guilds\/(\d+)\//);
        return Boolean(match && match[1] !== String(guild.id));
    };
    for (const option of ["avatar", "banner"]) {
        if (options[option] && fromOtherGuild(options[option])) {
            console.warn(`Refusing to apply the ${option} from another server to ${guild.id}.`);
            delete options[option];
        }
    }

    if (Object.keys(options).length === 0) return;
    await guild.members.editMe({
        ...options,
        reason: "Per-server profile configured with /admin"
    });
}

function captureServerProfile(guild) {
    const member = guild?.members?.me;
    if (!member) return false;

    const profile = getServerProfile(guild.id);
    const patch = {};
    if (!profile.name && member.nickname) patch.name = member.nickname;
    if (!profile.pfp && typeof member.avatarURL === "function") {
        const avatar = member.avatarURL({ size: 256 });
        if (avatar) patch.pfp = avatar;
    }
    if (!profile.banner && typeof member.bannerURL === "function") {
        const banner = member.bannerURL({ size: 1024 });
        if (banner) patch.banner = banner;
    }
    if (Object.keys(patch).length === 0) return false;
    return setServerOverrides(guild.id, patch);
}

module.exports = {
    getServerConfig,
    getSavedConfig,
    getConfiguredGuildIds,
    isServerConfigured,
    getServerCommandEnabled,
    isCommandInAnyServer,
    isCommandAvailableInServer,
    isFeatureAvailableInServer,
    getServerFeature,
    isSpeedrunGameEnabled,
    getEnabledWikiKeys,
    getCustomWikis,
    getServerWikis,
    getRemovedWikiKeys,
    setRemovedWikiKeys,
    removeWiki,
    getServerWikiMap,
    resolveWikiKey,
    getServerWiki,
    setCustomWiki,
    setWikiMap,
    removeCustomWiki,
    getUserLookupConfig,
    getInterwikiRoles,
    getWatcherChannel,
    getUploadConfig,
    getTrackerConfig,
    getVisitPingRoleId,
    addDistributionRoutes,
    getDistributionRoutes,
    getTrackerRoutes,
    getDistributions,
    getTrackerDistributions,
    getEventTrackerDistributions,
    getEventTrackerRoutes,
    getEventTrackerConfig,
    getWatcherInterval,
    resolveTwitterChannelIds,
    getTwitterWatchConfig,
    getTwitterWatchGuildConfigs,
    getDeletionWiki,
    normalizeCategoryTitle,
    formatCategoryName,
    getDeletionCategory,
    getDeletionRoleId,
    getTalkWikis,
    isWikiEnabled,
    getDefaultWikiKey,
    getServerProfile,
    getTrackerRoleId,
    getSpeedrunEmoji,
    getContribsEmoji,
    resolveGameShortcutList,
    getGameShortcuts,
    getContainerColor,
    isAdminUser,
    applyServerProfile,
    captureServerProfile
};
