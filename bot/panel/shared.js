// Shared panel helpers and constants used by the rendering, the modal
// handlers and the dispatcher.
const { toEntryList, entryUniverseId, entryObject, getTrackerDisplayDistribution, formatTrackerAspect } = require("./parsers.js");
const { ChannelType, PermissionFlagsBits } = require("discord.js");
const { COMMANDS, FEATURES } = require("../../config.js");
const { getServerFeature, getDefaultWikiKey, getServerWiki, getServerWikis, getEventTrackerConfig, getCustomWikis, getServerConfig, getSavedConfig, isCommandAvailableInServer, isFeatureAvailableInServer, isAdminUser, getTrackerRoutes } = require("../../functions/serverConfig.js");

const { getWikiUserGroups } = require("../../functions/user.js");

const { MAX_CHECKBOX_OPTIONS, MAX_CHANNEL_SELECT_VALUES } = require("./fields.js");

const isHttpUrl = value => typeof value === "string" && /^https?:\/\/\S+$/i.test(value);

// shown in the wiki map editor when there's nothing to edit yet. it is
// ignored when submitted unchanged.
const PLACEHOLDER_WIKI_MAP = { "000000000000000000": "Wiki Name" };
// shown inside the event tracker's advanced layout so the distribution shape is clear.
const PLACEHOLDER_DISTRIBUTION = { channelId: ["universeId"] };

// setTimeout can't handle delays above 2^31-1 ms.
const MAX_TIMER_MS = 2 ** 31 - 1;
const MAX_INTERVAL_MINUTES = Math.floor(MAX_TIMER_MS / 60000);
// offsets beyond Date's range make toISOString() throw.
const MAX_DATE_MS = 8.64e15;

// where the deletion watcher may post: text-like channels, forums (it opens its
// own post there) and threads, including forum posts.
const DELETION_CHANNEL_TYPES = [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
    ChannelType.GuildForum,
    ChannelType.AnnouncementThread,
    ChannelType.PublicThread,
    ChannelType.PrivateThread
];

// sections offered by the export config modal.
const EXPORT_SECTIONS = {
    wikis: { label: "Wikis", description: "Enabled wikis, default wiki and wiki map", keys: ["wikis", "defaultWiki", "wikiMap"] },
    customWikis: { label: "Custom wikis", description: "Presets added or removed with /admin", keys: ["customWikis", "removedWikis"] },
    commands: { label: "Commands", description: "Per-command toggles", keys: ["commands"] },
    features: { label: "Features", description: "Background feature toggles", keys: ["features"] },
    games: { label: "Game shortcuts", description: "Named shortcuts for /game", keys: ["gameShortcuts"] },
    speedrun: { label: "Speedrun", description: "Games and button emoji", keys: ["speedrunGames", "speedrunEmoji"] },
    profile: { label: "Profile & permissions", description: "Nickname, bio, images, user lookup and interwiki access", keys: ["name", "bio", "pfp", "banner", "excludeImplicitGroups", "hiddenGroups", "interwikiRoles"] },
    upload: { label: "Upload", description: "Upload limits and expiry", keys: ["upload"] },
    tracker: { label: "Tracker", description: "Tracker settings and event tracker", keys: ["tracker", "eventTracker", "trackerRoleId", "visitPingRoleId"] },
    watchers: { label: "Watchers", description: "Deletion, talk page, and Twitter channels", keys: ["deletionChannelId", "deletionWiki", "deletionCategory", "deletionRoleId", "talkChannelId", "deletionCheckIntervalMs", "talkCheckIntervalMs", "talkWikis", "twitterWatch"] },
    cosmetic: { label: "Cosmetic & contribs", description: "Cosmetic wiki and contribs score emoji", keys: ["cosmeticWiki", "contribsEmoji"] },
    appearance: { label: "Appearance", description: "Accent color for the bot's cards", keys: ["containerColor"] },
    heatmap: { label: "Contribution heatmaps", description: "Display defaults", keys: ["heatmap"] }
};

// short explanations for the features checkbox group.
const FEATURE_LABELS = {
    inlineText: "Inline text",
    voiceMessages: "Voice messages",
    robloxGame: "Roblox games",
    visitTracker: "Visit tracker",
    updateTracker: "Update tracker",
    eventTracker: "Event tracker",
    discordEvents: "Create Discord events for new game events",
    contributionScores: "Contribution score leaderboard",
    editCountNeue: "EditCountNeue",
    heatmaps: "Enable heatmaps",
    deletionWatch: "Deletion watcher",
    talkWatch: "Talk page watcher",
    twitterWatch: "Twitter watcher",
    uploads: "Uploads"
};

const FEATURE_DESCRIPTIONS = {
    inlineText: "Reply to [[Page]] and {{Template}} messages",
    voiceMessages: "Send audio files as voice messages instead of file cards",
    robloxGame: "Roblox feature; shows Roblox game cards from /game and [[game:...]]",
    visitTracker: "Roblox feature; posts Roblox visit milestones",
    updateTracker: "Roblox feature; posts game update announcements",
    eventTracker: "Roblox feature; posts Roblox experience events",
    discordEvents: "Roblox feature; mirrors Roblox events as Discord scheduled events",
    contributionScores: "View wiki contribution scores. Requires ContributionScores extension.",
    editCountNeue: "Enable [[Special:EditCount/USERNAME]] and /editcount. Requires EditCountNeue on the selected wiki.",
    heatmaps: "View contributions as a heatmap.",
    deletionWatch: "Post new pages in the deletion category",
    talkWatch: "Mirror new talk page topics",
    twitterWatch: "Forward Twitter/X posts to Discord channels",
    uploads: "Allow files to be uploaded with /upload"
};

// display order, with updateTracker right after visitTracker.
const FEATURE_ORDER = [
    "inlineText", "voiceMessages", "robloxGame", "visitTracker", "updateTracker", "eventTracker",
    "discordEvents", "contributionScores", "editCountNeue", "heatmaps", "deletionWatch", "talkWatch", "twitterWatch", "uploads"
];

// the panel command itself is always available, so it's not a toggle.
const TOGGLEABLE_COMMANDS = Object.keys(COMMANDS).filter(name => name !== "panel" && name !== "setup");

// server-locked entries are only listed where they can actually run.
function getAvailableCommands(guildId) {
    return TOGGLEABLE_COMMANDS.filter(name => isCommandAvailableInServer(guildId, name));
}

// the commands modal lists every available command. /speedrun is included even
// while disabled (unchecked), so it can be enabled again; only its separate
// preset controls are hidden while it's off.
function getModalCommands(guildId) {
    return getAvailableCommands(guildId)
        // /game is configured by the robloxGame feature, not here.
        .filter(name => name !== "game")
        .filter(name => name !== "upload" || getServerFeature(guildId, "uploads"))
        .filter(name => name !== "contribs" || getServerFeature(guildId, "contributionScores"))
        .filter(name => name !== "editcount" || getServerFeature(guildId, "editCountNeue"))
        .filter(name => name !== "heatmap" || getServerFeature(guildId, "heatmaps"));
}

function getAvailableFeatures(guildId) {
    // updateTracker exists even when config.js doesn't list it.
    const names = [...new Set([...FEATURE_ORDER, ...Object.keys(FEATURES)])];
    return names.filter(name => isFeatureAvailableInServer(guildId, name));
}

function hasAdminAccess(interaction) {
    // same rule as the /admin command: Manage Server or the allowlist.
    return Boolean(
        interaction.inGuild?.() &&
        (interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild) || isAdminUser(interaction.user.id))
    );
}

function firstUploadedFile(fields, customId) {
    return fields.getUploadedFiles(customId)?.first() ?? null;
}

// channels the event tracker posts to: its own distribution when one is set,
// otherwise the tracker routes it falls back to (same rule as getGames in
// eventTracker.js).
function getEventChannelDistribution(guildId) {
    const eventDistribution = getEventTrackerConfig(guildId).distribution;
    if (eventDistribution && typeof eventDistribution === "object" &&
        !Array.isArray(eventDistribution) && Object.keys(eventDistribution).length > 0) {
        return eventDistribution;
    }
    const trackerDistribution = getTrackerDisplayDistribution(guildId);
    return trackerDistribution && typeof trackerDistribution === "object" && !Array.isArray(trackerDistribution)
        ? trackerDistribution
        : {};
}

// layout shown in the event tracker's advanced field: saved values first, then
// the effective ones, so an empty or never-edited field is still prefilled.
// unset values use the placeholder 000 and are ignored when submitted.
function formatEventAdvanced(guildId) {
    const saved = getServerConfig(guildId).eventTracker || {};
    const effective = getEventTrackerConfig(guildId);
    const pick = (key, placeholder) => {
        if (saved[key] !== undefined && saved[key] !== null) return saved[key];
        if (effective[key] !== undefined && effective[key] !== null) return effective[key];
        return placeholder;
    };

    // no interval anywhere stays the 000 placeholder, so submitting the modal
    // without touching Advanced never fails or resets it.
    const intervalMs = Number(pick("intervalMs", 0)) || 0;

    return [
        `intervalMinutes: ${intervalMs > 0 ? minutesValue(intervalMs) : "000"},`,
        `lookaheadDays: ${pick("lookaheadDays", "000")},`,
        `createDiscordEvents: ${pick("createDiscordEvents", false)},`,
        `maxPages: ${pick("maxPages", "000")}`
    ].join("\n");
}

function getExportableSections(guildId) {
    const saved = getSavedConfig(guildId);
    return Object.entries(EXPORT_SECTIONS)
        .filter(([, section]) => section.keys.some(key => saved[key] !== undefined));
}

// a checkbox group holds at most 10 options, so the export modal spreads its
// sections over several groups. the id scheme is shared by the builder and the
// submit handler so a selection can never be read from the wrong group.
function exportGroupId(index) {
    return index === 0 ? "exportSections" : `exportSections${index}`;
}

// mediawiki groups offered in the user lookup configuration modal
// (a checkbox group holds at most 10 options).
const USER_GROUP_OPTIONS = [
    { value: "bureaucrat", label: "Bureaucrat" },
    { value: "sysop", label: "Administrator" },
    { value: "interface-admin", label: "Interface administrator" },
    { value: "bot", label: "Bot" },
    { value: "rollbacker", label: "Rollbacker" },
    { value: "patroller", label: "Patroller" },
    { value: "autopatrolled", label: "Autopatrolled" },
    { value: "checkuser", label: "Check user" },
    { value: "oversight", label: "Oversight" },
    { value: "confirmed", label: "Confirmed" }
];

// guildId -> group names fetched from that server's wiki.
const userGroupOptions = new Map();
// modal nonce -> group values shown when it was opened.
const userGroupSnapshots = new Map();

async function loadUserGroups(guildId) {
    const wiki = getServerWiki(guildId, getDefaultWikiKey(guildId));
    const groups = await getWikiUserGroups(wiki);
    // 10 per checkbox group, 4 groups fit next to the checkbox.
    if (groups.length > 0) userGroupOptions.set(guildId, groups.slice(0, MAX_CHECKBOX_OPTIONS * 4));
}

function getUserGroupOptions(guildId) {
    const groups = userGroupOptions.get(guildId);
    if (groups && groups.length > 0) {
        return groups.map(name => ({ value: name, label: name.replace(/-/g, " ") }));
    }
    return USER_GROUP_OPTIONS;
}

// individual games for the speedrun configuration modal.
const SPEEDRUN_GAMES = [
    { value: "sb64", label: "sb64", description: "SUPER BLOX 64 leaderboards" },
    { value: "sr", label: "sr", description: "Superstar Racers leaderboards" },
    { value: "abj", label: "abj", description: "A Block's Journey leaderboards" },
    { value: "utg", label: "utg", description: "untitled tag game leaderboards" },
    { value: "ufg", label: "ufg", description: "untitled farming game leaderboards" }
];

function formatWikiKeyList(guildId) {
    const catalogue = getServerWikis(guildId);
    const custom = getCustomWikis(guildId);
    const lines = Object.entries(catalogue).map(([key, wiki]) =>
        `* \`${wiki.name || key}\`${custom[key] ? " (custom)" : ""}`
    );
    return lines.join("\n") || "*none*";
}

function minutesValue(ms) {
    const value = Number(ms) / 60000;
    return String(Number.isFinite(value) ? Number(value.toFixed(2)) : 0);
}

// accepts a custom emoji mention (<:name:id> / <a:name:id>) or a bare ID.
function normalizeEmojiId(value) {
    const text = String(value || "").trim();
    const match = text.match(/^<a?:?([A-Za-z0-9_~]+):(\d+)>$/);
    return match ? match[2] : text;
}

// the editor may only write routes this server owns (or operator routes from
// config.js). a route imported from another server is not re-saved here.
function getOwnedTrackerDistribution(guildId, distribution) {
    const routes = getTrackerRoutes();
    const owned = {};
    for (const [channelId, universes] of Object.entries(distribution || {})) {
        const owner = routes.get(channelId)?.ownerGuildId;
        if (owner && owner !== String(guildId)) continue;
        owned[channelId] = universes;
    }
    return owned;
}

function getRuntimeTrackerChannelIds(
    guildId,
    routes = getTrackerRoutes(),
    distribution = getTrackerDisplayDistribution(guildId),
    excludedChannelIds = []
) {
    const excluded = new Set(excludedChannelIds.map(String));
    const channelIds = new Set([...routes.keys(), ...Object.keys(distribution || {})]);
    return [...channelIds].filter(channelId => {
        const ownerGuildId = routes.get(channelId)?.ownerGuildId;
        return !excluded.has(channelId) &&
            (!ownerGuildId || String(ownerGuildId) === String(guildId));
    });
}

function getNewTrackerChannelIds(
    guildId,
    selectedIds,
    routes = getTrackerRoutes(),
    distribution = getTrackerDisplayDistribution(guildId)
) {
    const runtimeIds = new Set(getRuntimeTrackerChannelIds(guildId, routes, distribution));
    return selectedIds.filter(id => !runtimeIds.has(String(id)));
}

// the channels a visit/update modal shows: the saved aspect list, or every
// route when that aspect was never restricted.
function getAspectChannels(tracker, distribution, aspect) {
    const list = Array.isArray(tracker[aspect === "visit" ? "visitChannels" : "updateChannels"])
        ? tracker[aspect === "visit" ? "visitChannels" : "updateChannels"]
        : Object.keys(distribution);
    return list.filter(id => distribution[id] !== undefined);
}

// a channel select shows at most MAX_CHANNEL_SELECT_VALUES channels. channels
// past that cap stay on their aspect list, so a capped modal never silently
// turns their announcements off.
function mergeAspectChannels(selectedIds, previousList, distribution) {
    const previous = Array.isArray(previousList) ? previousList : Object.keys(distribution || {});
    const eligible = previous.filter(id => distribution?.[id] !== undefined);
    const displayed = eligible.slice(0, MAX_CHANNEL_SELECT_VALUES);
    const hidden = eligible.filter(id => !displayed.includes(id));
    return [...new Set([...selectedIds, ...hidden])];
}

// the universe field is a union capped at the text input length, so an
// untouched field must never be applied back over per-channel entries.
function trackerUniversesEdited(raw, distribution, aspect) {
    return String(raw || "").trim() !== formatTrackerAspect(distribution, aspect).slice(0, 4000);
}

// the event channel select shows at most MAX_CHANNEL_SELECT_VALUES channels:
// matching those means nothing changed, even when more channels are saved.
function eventChannelsUnchanged(selectedIds, distribution) {
    const visible = Object.keys(distribution || {}).slice(0, MAX_CHANNEL_SELECT_VALUES);
    return selectedIds.length === visible.length && selectedIds.every(id => visible.includes(id));
}

// merges one aspect (visit/update) into each selected channel's entries. entries
// left out of the submitted list are disabled for that aspect; the other
// aspect is never touched.
function applyTrackerAspect(knownDistribution, selectedIds, entries, aspect) {
    const submitted = new Map(entries.map(entry => [entryUniverseId(entry), entry]));
    const distribution = structuredClone(knownDistribution);

    for (const channelId of selectedIds) {
        const byId = new Map(toEntryList(knownDistribution[channelId]).map(entry => {
            const object = entryObject(entry);
            return [entryUniverseId(object), object];
        }));

        if (submitted) {
            for (const [universeId, entry] of submitted) {
                const current = byId.get(universeId) || { id: universeId };
                const next = { ...current, id: universeId };
                if (aspect === "visit") {
                    next.visitSet = entry.visitSet !== false;
                    next.visitPing = entry.visitPing === true;
                    if (Number(entry.frequency) > 0) next.frequency = Number(entry.frequency);
                    else delete next.frequency;
                } else {
                    next.updateSet = entry.updateSet !== false;
                    next.updatePing = entry.updatePing !== false;
                }
                // both modals can set it, so both apply it.
                if (entry.rootPlaceOnly === true) next.rootPlaceOnly = true;
                else delete next.rootPlaceOnly;
                byId.set(universeId, next);
            }
            for (const [universeId, entry] of byId) {
                if (submitted.has(universeId)) continue;
                if (aspect === "visit") entry.visitSet = false;
                else entry.updateSet = false;
            }
        }

        distribution[channelId] = [...byId.values()];
    }
    return distribution;
}

// a saved deletion channel may be a forum post or thread that the select can
// no longer offer (or one that was deleted): only default it when the server's
// cache still has it as one of the selectable types.
function isSelectableDeletionChannel(guild, channelId) {
    if (!channelId) return false;
    const channel = guild?.channels?.cache?.get?.(channelId);
    return Boolean(channel && DELETION_CHANNEL_TYPES.includes(channel.type));
}

// the channel to save after the modal: a picked channel wins, an emptied select
// clears a channel that was offered, and a stored channel the select couldn't
// show is kept so legacy forum posts and threads are never lost.
function resolveDeletionChannelSelection({ selectedChannelId = null, storedChannelId = null, guild = null } = {}) {
    if (selectedChannelId) return selectedChannelId;
    if (storedChannelId && !isSelectableDeletionChannel(guild, storedChannelId)) return storedChannelId;
    return null;
}

module.exports = {
    getAvailableCommands,
    getModalCommands,
    getAvailableFeatures,
    hasAdminAccess,
    firstUploadedFile,
    getEventChannelDistribution,
    formatEventAdvanced,
    getExportableSections,
    exportGroupId,
    loadUserGroups,
    getUserGroupOptions,
    formatWikiKeyList,
    minutesValue,
    normalizeEmojiId,
    getOwnedTrackerDistribution,
    getRuntimeTrackerChannelIds,
    getNewTrackerChannelIds,
    getAspectChannels,
    mergeAspectChannels,
    trackerUniversesEdited,
    eventChannelsUnchanged,
    applyTrackerAspect,
    isSelectableDeletionChannel,
    resolveDeletionChannelSelection,
    isHttpUrl,
    PLACEHOLDER_WIKI_MAP,
    PLACEHOLDER_DISTRIBUTION,
    MAX_TIMER_MS,
    MAX_INTERVAL_MINUTES,
    MAX_DATE_MS,
    DELETION_CHANNEL_TYPES,
    EXPORT_SECTIONS,
    FEATURE_LABELS,
    FEATURE_DESCRIPTIONS,
    FEATURE_ORDER,
    TOGGLEABLE_COMMANDS,
    USER_GROUP_OPTIONS,
    userGroupOptions,
    userGroupSnapshots,
    SPEEDRUN_GAMES
};
