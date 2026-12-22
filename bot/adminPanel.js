const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelSelectMenuBuilder,
    ChannelType,
    CheckboxBuilder,
    CheckboxGroupBuilder,
    CheckboxGroupOptionBuilder,
    FileUploadBuilder,
    LabelBuilder,
    MessageFlags,
    ModalBuilder,
    PermissionFlagsBits,
    RadioGroupBuilder,
    RadioGroupOptionBuilder,
    RoleSelectMenuBuilder,
    SectionBuilder,
    StringSelectMenuBuilder,
    TextDisplayBuilder,
    TextInputBuilder,
    TextInputStyle
} = require("discord.js");
const crypto = require("crypto");
const { WIKIS, COMMANDS, FEATURES } = require("../config.js");
const {
    setServerOverrides,
    resetServerOverrides,
    getServerCommandEnabled,
    getServerFeature,
    isSpeedrunGameEnabled,
    getEnabledWikiKeys,
    getDefaultWikiKey,
    getServerWiki,
    getServerProfile,
    getServerWikis,
    resolveWikiKey,
    getServerWikiMap,
    getWatcherChannel,
    getUploadConfig,
    getTrackerConfig,
    getEventTrackerConfig,
    getWatcherInterval,
    getTwitterWatchConfig,
    getTalkWikis,
    getDeletionWiki,
    getDeletionCategory,
    formatCategoryName,
    normalizeCategoryTitle,
    getDeletionRoleId,
    getInterwikiRoles,
    getUserLookupConfig,
    getGameShortcuts,
    setCustomWiki,
    removeWiki,
    getRemovedWikiKeys,
    setWikiMap,
    getCustomWikis,
    getServerConfig,
    getSavedConfig,
    isServerConfigured,
    isCommandAvailableInServer,
    isFeatureAvailableInServer,
    isAdminUser,
    applyServerProfile,
    getContainerColor,
    getTrackerRoutes
} = require("../functions/serverConfig.js");
const { newContainer } = require("../functions/container.js");
const { exportConfig, importConfig, UPLOAD_LIMITS } = require("../functions/configTransfer.js");
const { syncGuildCommands, COMMAND_DESCRIPTIONS } = require("./commands.js");
const { getVersion } = require("./version.js");
const { getBotUserAgent } = require("./name.js");
const { getWikiUserGroups } = require("../functions/user.js");
const { fetch: safeFetch } = require("../functions/utils.js");
const { ensureTwitterWatchStarted } = require("./twitterWatch.js");
const { parsePlaceId } = require("../functions/robloxGame.js");

const EDIT_PREFIX = "admin:edit:";
const MODAL_PREFIX = "admin:modal:";
const RESET_ID = "admin:reset";
const EXPORT_ID = "admin:export";
const BACK_ID = "admin:back";
const CONFIG_SELECT = "admin:select:config";
const MISC_SELECT = "admin:select:misc";

// each opened modal gets a unique nonce, bound to the server it was built for,
// so a submission from another server (or an old form) can never be applied.
const issuedModals = new Map();
const MODAL_TTL_MS = 15 * 60 * 1000;

function createModalId(type, guildId, origin = "component") {
    const nonce = crypto.randomBytes(3).toString("hex");
    const now = Date.now();
    for (const [key, value] of issuedModals) {
        if (now - value.at > MODAL_TTL_MS) issuedModals.delete(key);
    }
    issuedModals.set(nonce, { type, guildId: String(guildId || ""), origin, at: now });
    return `${MODAL_PREFIX}${type}:${nonce}`;
}

// prefilled JSON for the add wiki modal. the example entry is dropped when it
// is submitted unchanged.
const ADD_WIKI_TEMPLATE = {
    "example-wiki": {
        name: "Example Wiki",
        baseUrl: "https://example.com",
        prefix: "example"
    }
};

// the field is shown without quote characters or URL schemes; they are
// restored when parsed.
function formatLooseJson(value) {
    return JSON.stringify(value, null, 2)
        .replace(/"([A-Za-z0-9_$-]+)":/g, "$1:")
        .replace(/: "([^"\\]*)"/g, ": $1")
        .replace(/(:\s*)https?:\/\//g, "$1");
}

// the field shows the entries without the outer braces; the parser adds them.
// the common indentation is removed from every line, so the first line isn't
// left at column 0 while the lines after it stay indented.
function stripOuterBraces(text) {
    const trimmed = String(text).trim();
    const inner = trimmed.startsWith("{") && trimmed.endsWith("}") ? trimmed.slice(1, -1) : trimmed;
    const lines = inner.split(/\r?\n/);
    while (lines.length > 0 && !lines[0].trim()) lines.shift();
    while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
    const indents = lines
        .filter(line => line.trim())
        .map(line => line.match(/^[ \t]*/)[0].length);
    const indent = indents.length > 0 ? Math.min(...indents) : 0;
    return lines
        .map(line => line.slice(Math.min(indent, line.match(/^[ \t]*/)[0].length)))
        .join("\n")
        .trim();
}

// place ID values read better as bare numbers, matching the placeholder; the
// parser accepts them quoted or not.
function formatGameShortcuts(shortcuts) {
    return stripOuterBraces(JSON.stringify(shortcuts, null, 2)).replace(/(:\s*)"(\d+)"/g, "$1$2");
}

const ADD_WIKI_PREFILL = stripOuterBraces(formatLooseJson(ADD_WIKI_TEMPLATE));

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

// discord caps a channel select at 25 values; every relay honours that cap.
const MAX_CHANNEL_SELECT_VALUES = 25;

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
    appearance: { label: "Appearance", description: "Accent color for the bot's cards", keys: ["containerColor"] }
};

// short explanations for the features checkbox group.
const FEATURE_LABELS = {
    inlineText: "Inline text",
    robloxGame: "Roblox games",
    visitTracker: "Visit tracker",
    updateTracker: "Update tracker",
    eventTracker: "Event tracker",
    discordEvents: "Create Discord events for new game events",
    contributionScores: "Contribution score leaderboard",
    deletionWatch: "Deletion watcher",
    talkWatch: "Talk page watcher",
    twitterWatch: "Twitter watcher",
    uploads: "Uploads"
};

const FEATURE_DESCRIPTIONS = {
    inlineText: "Reply to [[Page]] and {{Template}} messages",
    robloxGame: "Show Roblox game cards from /game and [[game:...]]",
    visitTracker: "Post Roblox visit milestones",
    updateTracker: "Post game update announcements",
    eventTracker: "Post Roblox experience events",
    discordEvents: "Mirror Roblox events as Discord scheduled events",
    contributionScores: "View wiki contribution scores. Requires ContributionScores extension.",
    deletionWatch: "Post new pages in the deletion category",
    talkWatch: "Mirror new talk page topics",
    twitterWatch: "Forward Twitter/X posts to Discord channels",
    uploads: "Allow files to be uploaded with /upload"
};

// display order, with updateTracker right after visitTracker.
const FEATURE_ORDER = [
    "inlineText", "robloxGame", "visitTracker", "updateTracker", "eventTracker",
    "discordEvents", "contributionScores", "deletionWatch", "talkWatch", "twitterWatch", "uploads"
];

// admin itself is always available, so it's not a toggle.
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
        .filter(name => name !== "contribs" || getServerFeature(guildId, "contributionScores"));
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

function buildPanel(guild, note = null) {
    const savedProfile = getServerProfile(guild.id);
    const member = guild.members?.me;
    // fall back to what discord already has when the data file lost it.
    const profile = {
        ...savedProfile,
        name: savedProfile.name || member?.nickname || "",
        pfp: savedProfile.pfp || (typeof member?.avatarURL === "function" ? member.avatarURL({ size: 256 }) : "") || "",
        banner: savedProfile.banner || (typeof member?.bannerURL === "function" ? member.bannerURL({ size: 1024 }) : "") || ""
    };
    const enabledWikis = getEnabledWikiKeys(guild.id);
    const defaultWiki = getDefaultWikiKey(guild.id);
    const catalogue = getServerWikis(guild.id);
    const wikiMap = getServerWikiMap(guild.id);
    const wikiMapCount = Object.keys(wikiMap).length;

    const commandLines = getAvailableCommands(guild.id)
        .filter(name => getServerCommandEnabled(guild.id, name))
        .map(name => `- \`/${name}\``)
        .join("\n");
    const featureLines = getAvailableFeatures(guild.id)
        .filter(name => getServerFeature(guild.id, name))
        .map(name => `- ${name}`)
        .join("\n");

    const container = newContainer(guild.id);
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## /panel · ${guild.name}`)
    );
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# Updated <t:${Math.floor(Date.now() / 1000)}:R>`)
    );

    // notes (save results, export codes) go right below the heading.
    if (note) {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(note));
    }

    if (!isServerConfigured(guild.id)) {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
            "### Setup required\nThis server is not set up yet. Enable at least one wiki below (or add one) and save; the rest of the commands will then appear."
        ));
    }

    // sections are components v2 section components ("type": 9), each with a
    // text display and one button accessory.
    const section = (text, button) => new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
        .setButtonAccessory(builder => builder
            .setCustomId(`${EDIT_PREFIX}${button.id}`)
            .setLabel(button.label)
            .setStyle(button.style)
            .setEmoji(typeof button.emoji === "string" ? { name: button.emoji } : button.emoji));

    // 1. nickname (+ profile)
    container.addSectionComponents(section(
        [
            `**Nickname:** ${profile.name || "*not set*"}`,
            profile.bio ? `-# ${profile.bio}` : null
        ].filter(Boolean).join("\n"),
        { id: "profile", label: "Profile", emoji: "👤", style: ButtonStyle.Secondary }
    ));

    // 2. wikis (+ wiki map)
    container.addSectionComponents(section(
        [
            `- **Default wiki:** ${defaultWiki ? catalogue[defaultWiki]?.name : "*channel mapping / global default*"}`,
            `- **Enabled wikis:** ${enabledWikis.map(key => catalogue[key]?.name).join(", ") || "*none*"}`,
            `- **Wiki map:** ${wikiMapCount} ${wikiMapCount === 1 ? "channel" : "channels"}`
        ].join("\n"),
        { id: "wikiconfig", label: "Wiki configuration", emoji: "🗺️", style: ButtonStyle.Secondary }
    ));

    // 3. features (+ customise features)
    container.addSectionComponents(section(
        `**Features:**\n${featureLines || "*none*"}`,
        { id: "features", label: "Customise features", emoji: "🧩", style: ButtonStyle.Secondary }
    ));

    // 4. commands (+ commands)
    container.addSectionComponents(section(
        `**Commands:**\n${commandLines || "*none*"}`,
        { id: "commands", label: "Commands", emoji: "⌨️", style: ButtonStyle.Secondary }
    ));

    // one select for every configurable feature; picking an option opens its
    // modal. entries only appear when the feature/command is enabled here.
    const configOptions = [];
    if (getServerCommandEnabled(guild.id, "speedrun")) {
        configOptions.push({ label: "Speedrun", value: "speedrun", description: "Configure speedrun.com leaderboard settings", emoji: "⏱️" });
    }
    if (getServerCommandEnabled(guild.id, "cosmetic")) {
        configOptions.push({ label: "Cosmetic", value: "cosmetic", description: "Configure outfit lookups; for the untitled tag game wiki", emoji: "👕" });
    }
    if (getServerFeature(guild.id, "robloxGame")) {
        configOptions.push({ label: "Game shortcuts", value: "gameshortcuts", description: "Named shortcuts for /game and [[game:...]]", emoji: "🕹️" });
    }
    if (getServerFeature(guild.id, "visitTracker")) {
        configOptions.push({ label: "Visit tracker", value: "tracker", description: "Visit milestones, frequency and universes", emoji: "🎮" });
    }
    if (getServerFeature(guild.id, "updateTracker")) {
        configOptions.push({ label: "Update tracker", value: "updatetracker", description: "Update announcements, pings and channels", emoji: "🔄" });
    }
    if (getServerFeature(guild.id, "eventTracker")) {
        configOptions.push({ label: "Event tracker", value: "eventtracker", description: "Configure game events tracker", emoji: "📅" });
    }
    if (getServerFeature(guild.id, "contributionScores")) {
        configOptions.push({ label: "Contribs", value: "contribs", description: "Configure the contribution score leaderboard", emoji: "📊" });
    }
    if (getServerCommandEnabled(guild.id, "upload")) {
        configOptions.push({ label: "Upload", value: "upload", description: "Configure file uploads for the DOORS Wiki", emoji: "📎" });
    }
    if (getServerFeature(guild.id, "talkWatch")) {
        configOptions.push({ label: "Talk watcher", value: "talkwatcher", description: "Configure main namespace talk page watcher for the DOORS Wiki", emoji: "💬" });
    }
    if (getServerFeature(guild.id, "deletionWatch")) {
        configOptions.push({ label: "Deletion watcher", value: "deletionwatcher", description: "Configure the candidates for deletion watcher", emoji: "🗑️" });
    }
    if (getServerFeature(guild.id, "twitterWatch")) {
        configOptions.push({ label: "Twitter watcher", value: "twitterwatcher", description: "Configure Twitter/X accounts, channels, and filters", emoji: "🐦" });
    }

    if (configOptions.length > 0) {
        container.addActionRowComponents(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(CONFIG_SELECT)
                    .setPlaceholder("More features bundled here...")
                    .setMinValues(1)
                    .setMaxValues(1)
                    .setRequired(false)
                    .addOptions(configOptions.slice(0, 25).map(option => ({
                        label: option.label.slice(0, 100),
                        value: option.value,
                        description: option.description.slice(0, 100),
                        emoji: { name: option.emoji }
                    })))
            )
        );
    }

    // misc settings live in their own select.
    const miscOptions = [];
miscOptions.push({ label: "Permissions", value: "permissions", description: "Configure permissions for specific actions", emoji: "🔐" });
miscOptions.push({ label: "User lookup", value: "userlookup", description: "Configure user profile settings", emoji: "🔎" });
miscOptions.push({ label: "Appearance", value: "appearance", description: "Set the accent color of the bot's cards", emoji: "🎨" });

    if (miscOptions.length > 0) {
        container.addActionRowComponents(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(MISC_SELECT)
                    .setPlaceholder("Miscellaneous bot settings...")
                    .setMinValues(1)
                    .setMaxValues(1)
                    .setRequired(false)
                    .addOptions(miscOptions.slice(0, 25).map(option => ({
                        label: option.label.slice(0, 100),
                        value: option.value,
                        description: option.description.slice(0, 100),
                        emoji: { name: option.emoji }
                    })))
            )
        );
    }

    return container;
}

function buildPanelPayload(guild, { ephemeral = true, note = null } = {}) {
    return {
        components: buildPanelComponents(guild, note),
        flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0)
    };
}

// the panel container plus a version line after it.
// the reset/import/export row always comes last, outside the container.
function buildUtilityRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(RESET_ID).setLabel("Reset to config.js").setEmoji("↩️").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`${EDIT_PREFIX}import`).setLabel("Import config").setEmoji("📥").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(EXPORT_ID).setLabel("Export config").setEmoji("📤").setStyle(ButtonStyle.Secondary)
    );
}

function buildPanelComponents(guild, note = null) {
    const version = getVersion();
    const versionLine = version.full
        ? `-# Version [${version.short}](<${version.url}>)`
        : `-# Version ${version.short}`;
    return [
        buildPanel(guild, note),
        buildUtilityRow(),
        new TextDisplayBuilder().setContent(versionLine)
    ];
}

// minimal view shown by export config: heading, the code, and a back button.
function buildExportView(guild, code) {
    const container = newContainer(guild.id);
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## /panel · ${guild.name}`)
    );
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`\`\`\`\n${code}\n\`\`\``)
    );
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(BACK_ID).setLabel("Back").setEmoji("↩️").setStyle(ButtonStyle.Secondary)
        )
    );
    return container;
}

async function handleAdminCommand(interaction) {
    if (!interaction.inGuild()) {
        return interaction.reply({
            content: "This command can only be used in a server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }
    // either Manage Server or the ADMIN_USER_IDS allowlist grants access.
    const canManage = interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild);
    if (!canManage && !isAdminUser(interaction.user.id)) {
        return interaction.reply({
            content: "You do not have permission to use this command.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }

    try {
        return await interaction.reply(buildPanelPayload(interaction.guild));
    } catch (error) {
        console.error("Failed to open the admin panel:", error);
        return interaction.reply({
            content: "Could not open the admin panel. Please try again later.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }
}

function textInput({ id, value, style = TextInputStyle.Short, required = false, placeholder }) {
    const input = new TextInputBuilder()
        .setCustomId(id)
        .setStyle(style)
        .setRequired(required);
    if (value) input.setValue(String(value).slice(0, 4000));
    if (placeholder) input.setPlaceholder(placeholder);
    return input;
}

function fileUpload({ id, maxValues = 1 }) {
    return new FileUploadBuilder()
        .setCustomId(id)
        .setMinValues(0)
        .setMaxValues(maxValues)
        .setRequired(false);
}

function firstUploadedFile(fields, customId) {
    try {
        const files = fields.getUploadedFiles(customId);
        if (!files) return null;
        if (typeof files.first === "function") return files.first() || null;
        return [...files.values()][0] || null;
    } catch {
        return null;
    }
}

function countBraces(text) {
    let depth = 0;
    for (const ch of String(text)) {
        if (ch === "{" || ch === "[") depth++;
        else if (ch === "}" || ch === "]") depth--;
    }
    return depth;
}

function parseLayoutValue(text) {
    const raw = String(text).trim().replace(/,\s*$/, "");
    try {
        return { value: JSON.parse(normalizeLooseJson(raw)) };
    } catch {
        // keep placeholder-style numbers ("000") as text so they can be told
        // apart from a real 0, and keep snowflakes exact.
        if (/^0\d+$/.test(raw) || /^\d{15,}$/.test(raw)) return { value: raw };
        const num = Number(raw);
        if (raw !== "" && Number.isFinite(num)) return { value: num };
        if (raw === "true" || raw === "false") return { value: raw === "true" };
        return { error: `Could not read the value \`${raw.slice(0, 40)}\`.` };
    }
}

// parses "key: value," lines (json values may span several lines).
function parseKeyValueLayout(text) {
    const values = {};
    let pendingKey = null;
    let pendingValue = "";
    let depth = 0;

    const finish = () => {
        const parsed = parseLayoutValue(pendingValue);
        if (parsed.error) return parsed.error;
        values[pendingKey] = parsed.value;
        pendingKey = null;
        pendingValue = "";
        depth = 0;
        return null;
    };

    for (const rawLine of String(text || "").split(/\r?\n/)) {
        const line = rawLine.trim();

        if (pendingKey) {
            pendingValue += ` ${line}`;
            depth += countBraces(line);
            if (depth <= 0) {
                const error = finish();
                if (error) return { error };
            }
            continue;
        }

        if (!line || line === "{" || line === "}") continue;
        const match = line.match(/^"?([A-Za-z0-9_]+)"?\s*:\s*(.*)$/);
        if (!match) return { error: `Line \`${line.slice(0, 60)}\` must look like \`key: value,\`.` };

        pendingKey = match[1];
        pendingValue = match[2];
        depth = countBraces(pendingValue);
        if (depth <= 0) {
            const error = finish();
            if (error) return { error };
        }
    }

    if (pendingKey) {
        const error = finish();
        if (error) return { error };
    }
    return { values };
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
        `fetchRetryAttempts: ${pick("fetchRetryAttempts", "000")},`,
        `requestStaggerMs: ${pick("requestStaggerMs", "000")},`,
        `maxPages: ${pick("maxPages", "000")}`
    ].join("\n");
}

function formatWikiMap(map, guildId = null) {
    const catalogue = guildId ? getServerWikis(guildId) : null;
    return Object.entries(map || {})
        .map(([id, value]) => {
            const label = catalogue ? (catalogue[value]?.name || value) : value;
            // quote labels with separators so the line stays parseable.
            return `${id}: ${/[,"\n]/.test(label) ? `"${label}"` : label}`;
        })
        .join(",\n");
}

// quotes bare keys and removes trailing commas outside of strings, so js-style
// object literals are accepted as json.
function normalizeLooseJson(text) {
    let out = "";
    let inString = false;
    let escaped = false;
    let lastSignificant = "";

    const append = ch => {
        out += ch;
        if (!/\s/.test(ch)) lastSignificant = ch;
    };
    // a value end directly followed by a new key means the comma is missing.
    const needsComma = () => /[}\]"\dA-Za-z]/.test(lastSignificant);

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (inString) {
            out += ch;
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') {
                inString = false;
                lastSignificant = '"';
            }
            continue;
        }

        if (ch === '"') {
            if (needsComma()) append(",");
            inString = true;
            append(ch);
            continue;
        }

        if (ch === "{" || ch === "[") {
            if (needsComma()) append(",");
            append(ch);
            continue;
        }

        if (ch === ",") {
            let j = i + 1;
            while (j < text.length && /\s/.test(text[j])) j++;
            if (text[j] === "}" || text[j] === "]") continue; // trailing comma
            append(ch);
            continue;
        }

        if (/[A-Za-z_$]/.test(ch)) {
            let j = i;
            while (j < text.length && /[A-Za-z0-9_$-]/.test(text[j])) j++;
            let k = j;
            while (k < text.length && /\s/.test(text[k])) k++;
            if (text[k] === ":") {
                if (lastSignificant !== "" && !["{", "[", ",", ":"].includes(lastSignificant)) append(",");
                append(`"${text.slice(i, j)}"`);
                i = j - 1;
                continue;
            }
            // not a key: copy the whole token instead of rescanning it.
            append(text.slice(i, j));
            i = j - 1;
            continue;
        }

        append(ch);
    }

    return out;
}

// quotes bare string values (leaves numbers, booleans, objects and arrays) and
// restores https:// for URL fields that were shown without it.
function quoteBareValues(text) {
    return String(text).split(/\r?\n/).map(line => {
        const match = line.match(/^(\s*)([A-Za-z0-9_$-]+|"[^"]+")\s*:\s*(.*?)(,?)(\s*)$/);
        if (!match) return line;
        const [, indent, rawKey, rawValue, comma, tail] = match;
        const key = rawKey.replace(/^"|"$/g, "");
        let value = rawValue.trim();
        if (!value || value.startsWith("{") || value.startsWith("[")) return line;

        const isUrlKey = /^(baseUrl|apiEndpoint|articlePath)$/i.test(key);
        const quoted = value.startsWith('"') && value.endsWith('"');
        const inner = quoted ? value.slice(1, -1) : value;

        if (isUrlKey && !/^[a-z][a-z0-9+.-]*:\/\//i.test(inner)) {
            value = `"https://${inner}"`;
        } else if (!quoted) {
            if (/^\d{15,}$/.test(value)) {
                // snowflake IDs must stay strings; numbers lose precision.
                return `${indent}${key}: "${value}"${comma}${tail}`;
            }
            if (/^-?\d+(\.\d+)?$/.test(value) || /^(true|false|null)$/i.test(value)) return line;
            value = `"${value}"`;
        }
        return `${indent}${key}: ${value}${comma}${tail}`;
    }).join("\n");
}

// accepts a full json object or a bare fragment like
//   "en": { ... },
//   "zh": { ... }
// indentation, unquoted keys/values and trailing commas don't matter.
// appends the closing brackets for a fragment that was pasted without them.
function closeOpenBraces(text) {
    const stack = [];
    let inString = false;
    let escaped = false;

    for (const ch of String(text)) {
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === "{" || ch === "[") stack.push(ch);
        else if (ch === "}" || ch === "]") stack.pop();
    }

    return text + stack.reverse().map(open => (open === "{" ? "}" : "]")).join("");
}

// restores https:// for URL fields that were entered without a scheme.
function restoreUrlSchemes(value) {
    if (Array.isArray(value)) return value.map(restoreUrlSchemes);
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
        if (["baseUrl", "apiEndpoint", "articlePath"].includes(key) &&
            typeof item === "string" && item && !/^[a-z][a-z0-9+.-]*:\/\//i.test(item)) {
            out[key] = `https://${item.replace(/^\/+/, "")}`;
        } else {
            out[key] = restoreUrlSchemes(item);
        }
    }
    return out;
}

// splits braces, brackets and commas onto their own lines (outside strings) so
// the line-based tolerant passes also work for one-line input.
function expandForEditing(text) {
    let out = "";
    let inString = false;
    let escaped = false;
    for (const ch of String(text)) {
        if (inString) {
            out += ch;
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            out += ch;
        } else if (ch === "{" || ch === "[" || ch === ",") {
            out += `${ch}\n`;
        } else if (ch === "}" || ch === "]") {
            out += `\n${ch}`;
        } else {
            out += ch;
        }
    }
    return out;
}

function parseJsonFragment(raw) {
    const text = String(raw || "").trim();

    const prepare = source => {
        const normalized = normalizeLooseJson(quoteBareValues(expandForEditing(source))).replace(/,\s*$/, "");
        const closed = closeOpenBraces(normalized);
        const wrapped = closed.startsWith("{") ? closed : `{${closed}}`;
        // normalize again after wrapping so a trailing comma before the closing
        // brace is removed too.
        return normalizeLooseJson(wrapped);
    };

    const candidates = [];
    const add = value => {
        if (value && !candidates.includes(value)) candidates.push(value);
    };

    // the unmodified input is tried first, so smart quotes inside string
    // contents are preserved. quote normalization is only a fallback.
    add(text);
    add(prepare(text));
    const smart = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    if (smart !== text) add(prepare(smart));

    let lastError = null;
    for (const candidate of candidates) {
        try {
            return { value: restoreUrlSchemes(JSON.parse(candidate)) };
        } catch (error) {
            lastError = error;
        }
    }
    return { error: `Invalid JSON: ${lastError.message}` };
}

// shortens JSON.parse's message to the useful part and adds a hint for the
// usual mistakes in the shortcuts field.
function describeJsonError(error) {
    const message = String(error || "invalid JSON").replace(/^Invalid JSON:\s*/, "");
    const reason = message.replace(/\s*in JSON at position.*$/i, "").trim();
    const hints = [
        [/Expected double-quoted property name/i, "a name is missing its quotes, or a comma is missing before it"],
        [/Expected ',' or '}'/i, "an entry is missing a comma after it"],
        [/Expected ':'/i, "a name is missing its colon"],
        [/Unterminated string/i, "a quote is not closed"],
        [/Unexpected token/i, "there is an extra character or a missing quote"]
    ];
    const hint = hints.find(([pattern]) => pattern.test(reason))?.[1];
    return `${reason}${hint ? ` - ${hint}` : ""}`;
}

// checks one shortcut map. returns { shortcuts } or { error }.
function validateGameShortcuts(entries) {
    const shortcuts = {};
    const seen = new Set();
    for (const [name, value] of Object.entries(entries || {})) {
        const key = String(name).trim();
        const lower = key.toLowerCase();
        const id = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
        if (!/^[A-Za-z][A-Za-z0-9 _-]{0,31}$/.test(key)) {
            return { error: `Invalid shortcut name \`${name}\`: start with a letter; up to 32 letters, numbers, spaces, dashes or underscores.` };
        }
        if (seen.has(lower)) {
            return { error: `The shortcut \`${key}\` is listed twice (names ignore case).` };
        }
        if (!parsePlaceId(id)) {
            return { error: `\`${key}\` needs a Roblox place ID or game link.` };
        }
        seen.add(lower);
        shortcuts[key] = id;
    }
    return { shortcuts };
}

// splits one line into its name: value entries, so a forgotten comma between
// entries on the same line still reads. quoted and bare names are accepted.
function splitShortcutEntries(line) {
    const text = String(line).trim()
        .replace(/^[{[]\s*/, "")
        .replace(/\s*[}\]]\s*,?\s*$/, "");
    if (!text) return [];

    const keyPattern = /(?:^|[\s,])(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9 _-]*?))\s*:/g;
    const keys = [];
    for (let match; (match = keyPattern.exec(text)) !== null;) {
        const name = (match[1] ?? match[2] ?? "").trim();
        // a url's scheme is a value, not the next key.
        if (!match[1] && /^(https?|ftp)$/i.test(name)) continue;
        keys.push({ name, start: match.index, end: keyPattern.lastIndex });
    }

    return keys.map((key, index) => {
        const end = index + 1 < keys.length ? keys[index + 1].start : text.length;
        const value = text.slice(key.end, end).trim().replace(/,\s*$/, "");
        return `${key.name}: ${value}`;
    });
}

// reads the shortcuts field as a whole first, then line by line so one broken
// line doesn't hide the entries around it. returns { shortcuts } or
// { error } with the first unreadable line and the entries that still read.
function parseGameShortcuts(text) {
    const raw = String(text || "");
    const whole = parseJsonFragment(raw);
    const wholeResult = !whole.error && whole.value && typeof whole.value === "object" && !Array.isArray(whole.value)
        ? validateGameShortcuts(whole.value)
        : null;
    if (wholeResult && !wholeResult.error) return wholeResult;

    const readable = {};
    const problems = [];
    raw.split(/\r?\n/).forEach((line, index) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed === "{" || trimmed === "}") return;
        // a line may hold several entries: read them one by one so one
        // forgotten comma doesn't discard the rest of the line.
        const entries = splitShortcutEntries(trimmed);
        if (entries.length === 0) {
            problems.push({ line: index + 1, text: trimmed });
            return;
        }
        for (const entry of entries) {
            const parsed = parseJsonFragment(entry);
            if (parsed.error || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
                problems.push({ line: index + 1, text: entry });
                break;
            }
            Object.assign(readable, parsed.value);
        }
    });

    const firstProblem = problems[0];
    const readableNames = Object.keys(readable);

    if (!firstProblem && readableNames.length > 0) {
        const salvaged = validateGameShortcuts(readable);
        // a line-by-line reading that validates wins over a mangled whole parse.
        if (!salvaged.error) return salvaged;
        return wholeResult || salvaged;
    }

    // structurally valid JSON with invalid entries: its error is clearer.
    if (wholeResult) return wholeResult;

    const parts = [
        `Could not read the shortcuts JSON${firstProblem ? ` (line ${firstProblem.line})` : ""}: ${describeJsonError(whole.error)}.`,
        firstProblem ? `The line \`${firstProblem.text.slice(0, 80)}\` is the first that could not be read.` : null,
        readableNames.length > 0
            ? `${readableNames.length} entr${readableNames.length === 1 ? "y" : "ies"} could still be read: ${readableNames.slice(0, 10).map(name => `\`${name}\``).join(", ")}.`
            : null,
        "Each line should look like `name: place ID`; commas between entries are optional."
    ].filter(Boolean);
    return { error: parts.join("\n") };
}

function parseWikiMap(value) {
    const map = {};
    for (const rawLine of String(value || "").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line === "{" || line === "}") continue;
        const match = line.match(/^"?(\d{17,20})"?\s*:\s*"?([^"]+?)"?\s*,?$/);
        if (!match) {
            return { error: `Line \`${line.slice(0, 60)}\` must look like \`123456789012345678: wiki-key,\`.` };
        }
        map[match[1]] = match[2];
    }
    return { map };
}

function getExportableSections(guildId) {
    const saved = getSavedConfig(guildId);
    return Object.entries(EXPORT_SECTIONS)
        .filter(([, section]) => section.keys.some(key => saved[key] !== undefined));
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

// discord's checkbox group limit.
const MAX_CHECKBOX_OPTIONS = 10;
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

function toEntryList(universes) {
    if (universes === undefined || universes === null) return [];
    return Array.isArray(universes) ? universes : [universes];
}

function entryUniverseId(entry) {
    // universeId is the legacy field name; it is migrated to id.
    return String(entry && typeof entry === "object" ? (entry.id || entry.universeId || "") : entry);
}

function entryObject(entry) {
    if (!entry || typeof entry !== "object") return { id: String(entry) };
    const object = { ...entry };
    if (object.id === undefined && object.universeId !== undefined) object.id = object.universeId;
    delete object.universeId;
    return object;
}

// routes the tracker actually has for this server: the distribution, or the
// original channelId/universeId arrays when none was saved yet. shared by the
// visit/update modals so legacy routes stay visible and editable.
function foldLegacyTrackerRoutes(tracker) {
    const distribution = tracker?.distribution;
    const isMap = distribution && typeof distribution === "object" && !Array.isArray(distribution);
    if (isMap && Object.keys(distribution).length > 0) return distribution;

    const universeIds = toEntryList(tracker?.universeId)
        .filter(item => item !== undefined && item !== null && item !== "");
    const channelIds = toEntryList(tracker?.channelId)
        .filter(item => item !== undefined && item !== null && item !== "");
    if (universeIds.length === 0 || channelIds.length === 0) return isMap ? distribution : {};

    // same pairing as getGames in tracker.js: one channel may hold every
    // universe, otherwise entries line up by index.
    const folded = {};
    universeIds.forEach((entry, index) => {
        const channelId = String(channelIds[index] || (channelIds.length === 1 ? channelIds[0] : "") || "");
        if (!channelId) return;
        (folded[channelId] ||= []).push(entry);
    });
    return Object.keys(folded).length > 0 ? folded : (isMap ? distribution : {});
}

function getTrackerDisplayDistribution(guildId) {
    return foldLegacyTrackerRoutes(getTrackerConfig(guildId));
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

// one entry per universe across every route, used to seed a channel that is
// newly selected in a modal.
function trackerUnionEntries(distribution) {
    const union = new Map();
    for (const universes of Object.values(distribution || {})) {
        for (const entry of toEntryList(universes)) {
            const universeId = entryUniverseId(entry);
            if (universeId && !union.has(universeId)) union.set(universeId, entryObject(entry));
        }
    }
    return [...union.values()];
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

// prefill for one aspect of the tracker entries.
function formatTrackerAspect(distribution, aspect) {
    const entries = new Map();
    for (const universes of Object.values(distribution || {})) {
        for (const entry of toEntryList(universes)) {
            const universeId = entryUniverseId(entry);
            if (!universeId || entries.has(universeId)) continue;
            const object = entryObject(entry);
            const out = { id: universeId };
            if (aspect === "visit") {
                if ((object.visitSet ?? object.visit) === false) out.visitSet = false;
                if ((object.visitPing ?? object.ping) === true) out.visitPing = true;
                if (Number(object.frequency) > 0) out.frequency = Number(object.frequency);
            } else {
                if ((object.updateSet ?? object.update) === false) out.updateSet = false;
                if ((object.updatePing ?? object.ping) === false) out.updatePing = false;
            }
            // shown in both modals: it can be set from either one.
            if (object.rootPlaceOnly === true) out.rootPlaceOnly = true;
            entries.set(universeId, Object.keys(out).length === 1 ? universeId : out);
        }
    }
    // multiline so the entries are easy to edit.
    return JSON.stringify([...entries.values()], null, 2);
}

function parseTrackerEntries(raw) {
    let input = [];
    if (raw) {
        try {
            const parsed = JSON.parse(normalizeLooseJson(raw));
            input = Array.isArray(parsed) ? parsed : [parsed];
        } catch {
            // plain comma separated IDs still work.
            input = raw.split(/[,\s]+/).filter(Boolean);
        }
    }

    const entries = [];
    for (const item of input) {
        const object = entryObject(item);
        const universeId = entryUniverseId(object);
        if (!/^\d+$/.test(universeId)) {
            return { error: `Invalid universe \`${String(universeId).slice(0, 40)}\`.` };
        }
        entries.push({ ...object, id: universeId });
    }
    return { entries };
}

// merges one aspect (visit/update) into each selected channel's entries. entries
// left out of the submitted list are disabled for that aspect; the other
// aspect is never touched.
function applyTrackerAspect(knownDistribution, selectedIds, entries, aspect) {
    const submitted = entries.length > 0
        ? new Map(entries.map(entry => [entryUniverseId(entry), entry]))
        : null;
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

function checkboxGroup({ id, options }) {
    return new CheckboxGroupBuilder()
        .setCustomId(id)
        // every option can be chosen (and none).
        .setMinValues(0)
        .setMaxValues(Math.max(1, options.length))
        .setRequired(false)
        .addOptions(
            options.map(option => {
                const builder = new CheckboxGroupOptionBuilder()
                    .setLabel(String(option.label).slice(0, 100))
                    .setValue(option.value)
                    .setDefault(Boolean(option.default));
                if (option.description) builder.setDescription(String(option.description).slice(0, 100));
                return builder;
            })
        );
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

function buildModal(type, guild, { origin = "component" } = {}) {
    const profile = getServerProfile(guild.id);
    const member = guild.members?.me;
    // same fallback as the panel: show what discord already has.
    const nickname = profile.name || member?.nickname || "";
    const enabledWikis = getEnabledWikiKeys(guild.id);
    const catalogue = getServerWikis(guild.id);
    const defaultWiki = getDefaultWikiKey(guild.id);
    const modal = new ModalBuilder().setCustomId(createModalId(type, guild.id, origin));

    if (type === "profile") {
        modal.setTitle("Server profile").addLabelComponents(
            new LabelBuilder().setLabel("Nickname (empty removes it)").setTextInputComponent(
                textInput({ id: "name", value: nickname })
            ),
            new LabelBuilder().setLabel("Bio (empty removes it)").setTextInputComponent(
                textInput({ id: "bio", value: profile.bio, style: TextInputStyle.Paragraph })
            ),
            new LabelBuilder().setLabel("Remove profile picture").setCheckboxComponent(
                new CheckboxBuilder().setCustomId("removePfp")
            ),
            new LabelBuilder().setLabel("Profile picture (optional)").setFileUploadComponent(
                fileUpload({ id: "pfp_file" })
            ),
            new LabelBuilder().setLabel("Banner (optional)").setFileUploadComponent(
                fileUpload({ id: "banner_file" })
            )
        );
    } else if (type === "commands") {
        modal.setTitle("Commands").addLabelComponents(
            new LabelBuilder().setLabel("Enabled commands").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "commands",
                    options: getModalCommands(guild.id).map(name => ({
                        label: `/${name}`,
                        value: name,
                        description: COMMAND_DESCRIPTIONS[name],
                        default: getServerCommandEnabled(guild.id, name)
                    }))
                })
            )
        );
    } else if (type === "features") {
        modal.setTitle("Features").addLabelComponents(
            new LabelBuilder().setLabel("Enabled features").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "features",
                    options: getAvailableFeatures(guild.id).map(name => ({
                        label: FEATURE_LABELS[name] || name,
                        value: name,
                        description: FEATURE_DESCRIPTIONS[name],
                        default: getServerFeature(guild.id, name)
                    }))
                })
            )
        );
    } else if (type === "speedrun") {
        modal.setTitle("Speedrun configuration").addLabelComponents(
            new LabelBuilder().setLabel("Games shown in /speedrun").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "speedrunGames",
                    options: SPEEDRUN_GAMES.map(game => ({
                        label: game.label,
                        value: game.value,
                        description: game.description,
                        default: isSpeedrunGameEnabled(guild.id, game.value)
                    }))
                })
            ),
            new LabelBuilder().setLabel("Button emoji ID (empty = default)").setTextInputComponent(
                textInput({ id: "speedrunEmoji", value: getServerConfig(guild.id).speedrunEmoji || "" })
            )
        );
    } else if (type === "talkwatcher") {
        const talkLabels = [
            new LabelBuilder().setLabel("Talk page watcher channel ID").setDescription("A channel, forum post or thread ID").setTextInputComponent(
                textInput({ id: "talkChannelId", value: getWatcherChannel(guild.id, "talk") || "" })
            ),
            new LabelBuilder().setLabel("Talk check interval (minutes)").setTextInputComponent(
                textInput({ id: "talkIntervalMinutes", value: minutesValue(getWatcherInterval(guild.id, "talk")) })
            )
        ];
        // a select needs at least one option.
        if (Object.keys(catalogue).length > 0) {
            talkLabels.push(
                new LabelBuilder().setLabel("Talk pages to watch").setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId("talkWikis")
                        .setPlaceholder("Wikis (empty = default wiki)")
                        .setMinValues(0)
                        .setMaxValues(Math.min(25, Object.keys(catalogue).length))
                        .setRequired(false)
                        .addOptions(Object.entries(catalogue).slice(0, 25).map(([key, wiki]) => ({
                            label: String(wiki.name).slice(0, 100),
                            value: key,
                            default: getTalkWikis(guild.id).includes(key)
                        })))
                )
            );
        }
        modal.setTitle("Talk watcher").addLabelComponents(talkLabels);
    } else if (type === "deletionwatcher") {
        const deletionRoleId = String(getDeletionRoleId(guild.id) || "").match(/\d+/)?.[0] || "";
        const deletionChannelId = getWatcherChannel(guild.id, "deletion") || "";
        const deletionLabels = [];
        if (Object.keys(catalogue).length > 0) {
            const currentDeletionWiki = resolveWikiKey(guild.id, getDeletionWiki(guild.id));
            deletionLabels.push(
                new LabelBuilder().setLabel("Wiki to watch").setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId("deletionWiki")
                        .setPlaceholder("Pick a wiki")
                        .setMinValues(0)
                        .setMaxValues(1)
                        .setRequired(false)
                        .addOptions(Object.entries(catalogue).slice(0, 25).map(([key, wiki]) => ({
                            label: String(wiki.name).slice(0, 100),
                            value: key,
                            default: key === currentDeletionWiki
                        })))
                )
            );
        }
        deletionLabels.push(
            new LabelBuilder().setLabel("Deletion category").setDescription("Empty = Candidates for deletion").setTextInputComponent(
                textInput({
                    id: "deletionCategory",
                    value: getServerConfig(guild.id).deletionCategory || "",
                    placeholder: formatCategoryName(getDeletionCategory(guild.id))
                })
            ),
            new LabelBuilder().setLabel("Ping role").setDescription("Mentioned silently in deletion notices").setRoleSelectMenuComponent(
                new RoleSelectMenuBuilder()
                    .setCustomId("deletionRole")
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setRequired(false)
                    .setDefaultRoles(...(deletionRoleId ? [deletionRoleId] : []))
            ),
            new LabelBuilder().setLabel("Deletion watcher channel").setDescription("Where deletion notices are posted").setChannelSelectMenuComponent(
                new ChannelSelectMenuBuilder()
                    .setCustomId("deletionChannelId")
                    .setChannelTypes(...DELETION_CHANNEL_TYPES)
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setRequired(false)
                    .setDefaultChannels(...(isSelectableDeletionChannel(guild, deletionChannelId) ? [deletionChannelId] : []))
            ),
            new LabelBuilder().setLabel("Deletion check interval (minutes)").setTextInputComponent(
                textInput({ id: "deletionIntervalMinutes", value: minutesValue(getWatcherInterval(guild.id, "deletion")) })
            )
        );
        modal.setTitle("Deletion watcher").addLabelComponents(deletionLabels);
    } else if (type === "twitterwatcher") {
        const tw = getTwitterWatchConfig(guild.id);
        const channelIds = Array.isArray(tw.channelIds) ? tw.channelIds : [];
        modal.setTitle("Twitter watcher").addLabelComponents(
            new LabelBuilder().setLabel("Target Discord channels").setDescription("Where posts are relayed (up to 25)").setChannelSelectMenuComponent(
                new ChannelSelectMenuBuilder()
                    .setCustomId("twitterChannelIds")
                    .setChannelTypes(
                        ChannelType.GuildText,
                        ChannelType.GuildAnnouncement,
                        ChannelType.AnnouncementThread,
                        ChannelType.PublicThread,
                        ChannelType.PrivateThread
                    )
                    .setMinValues(0)
                    .setMaxValues(MAX_CHANNEL_SELECT_VALUES)
                    .setRequired(false)
                    .setDefaultChannels(...channelIds.slice(0, MAX_CHANNEL_SELECT_VALUES))
            ),
            new LabelBuilder().setLabel("Twitter/X handles").setDescription("Comma-separated handles without @ (e.g. doorswiki, lsplash)").setTextInputComponent(
                textInput({ id: "twitterHandles", value: Array.isArray(tw.handles) ? tw.handles.join(", ") : "" })
            ),
            new LabelBuilder().setLabel("Check interval (minutes)").setTextInputComponent(
                textInput({ id: "twitterIntervalMinutes", value: minutesValue(tw.intervalMs || 600000) })
            ),
            new LabelBuilder().setLabel("Keyword blacklist").setDescription("Comma-separated words or re:patterns to skip (optional)").setTextInputComponent(
                textInput({ id: "twitterKeywordBlacklist", value: Array.isArray(tw.keywordBlacklist) ? tw.keywordBlacklist.join(", ") : "" })
            ),
            new LabelBuilder().setLabel("Skip post types").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "twitterSkipFlags",
                    options: [
                        { label: "Retweets", value: "retweets", description: "Posts that are retweets of another tweet", default: Boolean(tw.skipRetweets) },
                        { label: "Replies", value: "replies", description: "Posts that reply to another tweet", default: Boolean(tw.skipReplies) },
                        { label: "Quotes", value: "quotes", description: "Posts that quote another tweet", default: Boolean(tw.skipQuotes) }
                    ]
                })
            )
        );
    } else if (type === "upload") {
        const upload = getUploadConfig();
        modal.setTitle("Upload").addLabelComponents(
            new LabelBuilder().setLabel("Pending upload expiry (minutes)").setTextInputComponent(
                textInput({ id: "pendingTtlMinutes", value: String(Math.round((upload.pendingTtlMs || 0) / 60000)) })
            ),
            new LabelBuilder().setLabel("Max file size (MB)").setTextInputComponent(
                textInput({ id: "maxFileMb", value: String(Math.round((upload.maxFileBytes || 0) / (1024 * 1024))) })
            ),
            new LabelBuilder().setLabel("Max total size (MB)").setTextInputComponent(
                textInput({ id: "maxTotalMb", value: String(Math.round((upload.maxTotalBytes || 0) / (1024 * 1024))) })
            ),
            new LabelBuilder().setLabel("MediaWiki session reuse (minutes)").setTextInputComponent(
                textInput({ id: "sessionTtlMinutes", value: String(Math.round((upload.sessionTtlMs || 0) / 60000)) })
            )
        );
    } else if (type === "tracker") {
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
    } else if (type === "updatetracker") {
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
    } else if (type === "eventtracker") {
        const event = getEventTrackerConfig(guild.id);
        const roleId = getServerConfig(guild.id).eventTracker?.roleId
            || getServerConfig(guild.id).trackerRoleId
            || "";
        const eventChannels = Object.keys(getEventChannelDistribution(guild.id));
        const visibility = String(event.visibility || "public").toLowerCase() === "private" ? "private" : "public";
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
            new LabelBuilder().setLabel("Advanced").setDescription("intervalMinutes, lookaheadDays, distribution, createDiscordEvents, retries, stagger, maxPages").setTextInputComponent(
                textInput({ id: "advanced", value: formatEventAdvanced(guild.id), style: TextInputStyle.Paragraph })
            )
        );
    } else if (type === "contribs") {
        modal.setTitle("Contribs configuration").addLabelComponents(
            new LabelBuilder().setLabel("Score emoji ID (empty = default)").setTextInputComponent(
                textInput({ id: "contribsEmoji", value: getServerConfig(guild.id).contribsEmoji || "" })
            )
        );
    } else if (type === "cosmetic") {
        modal.setTitle("Cosmetic").addLabelComponents(
            new LabelBuilder().setLabel("Wiki key used for outfit lookups").setTextInputComponent(
                textInput({ id: "cosmeticWiki", value: getServerConfig(guild.id).cosmeticWiki || "untitled-tag-game" })
            )
        );
    } else if (type === "gameshortcuts") {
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
    } else if (type === "wikiconfig") {
        const defaultWikiOptions = (enabledWikis.length ? enabledWikis : Object.keys(catalogue)).slice(0, 25).map(key => {
            const wikiUrl = String(catalogue[key]?.baseUrl || "")
                .replace(/^https?:\/\//i, "")
                .replace(/[[\]]/g, "")
                .replace(/\/+$/, "");
            let description = `Set this wiki as default; ${wikiUrl}`.trim();
            if (description.length > 100) description = `${description.slice(0, 97)}...`;
            return {
                label: String(catalogue[key]?.name || key).slice(0, 100),
                value: key,
                description,
                default: key === defaultWiki
            };
        });
        const labels = [];
        if (defaultWikiOptions.length > 0) {
            labels.push(
                new LabelBuilder().setLabel("Default wiki").setDescription("Save first, then set the default wiki with the newly added wikis.").setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId("defaultWiki")
                        .setPlaceholder("Choose a wiki")
                        .setRequired(false)
                        .addOptions(defaultWikiOptions)
                )
            );
        }
        labels.push(
            new LabelBuilder().setLabel("Wiki map").setDescription("One per line: ID: wiki-name, (quotes and commas optional)").setTextInputComponent(
                textInput({ id: "wikiMap", value: formatWikiMap(getServerWikiMap(guild.id), guild.id) || formatWikiMap(PLACEHOLDER_WIKI_MAP), style: TextInputStyle.Paragraph })
            ),
            new LabelBuilder().setLabel("Wikis (JSON)").setDescription("prefix optional (~5 chars for [[p:page]]); defaults to the lowercased name without spaces").setTextInputComponent(
                textInput({ id: "wikiJson", value: formatWikiCatalogue(guild.id), style: TextInputStyle.Paragraph })
            ),
            new LabelBuilder().setLabel("Remove wikis (comma separated)").setTextInputComponent(
                textInput({ id: "wikiKey" })
            )
        );
        modal.setTitle("Wiki configuration").addLabelComponents(labels);
    } else if (type === "export") {
        const sections = getExportableSections(guild.id);
        const chunks = [];
        for (let index = 0; index < sections.length && chunks.length < 5; index += MAX_CHECKBOX_OPTIONS) {
            chunks.push(sections.slice(index, index + MAX_CHECKBOX_OPTIONS));
        }
        const labels = chunks.map((chunk, index) =>
            new LabelBuilder()
                .setLabel(index === 0 ? "What to include" : `What to include (${index + 1})`)
                .setCheckboxGroupComponent(
                    checkboxGroup({
                        id: index === 0 ? "exportSections" : `exportSections${index}`,
                        options: chunk.map(([key, section]) => ({
                            label: section.label,
                            value: key,
                            description: section.description,
                            default: true
                        }))
                    })
                )
        );
        modal.setTitle("Export configuration").addLabelComponents(labels);
    } else if (type === "userlookup") {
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
        const nonce = String(modal.data?.custom_id || "").split(":").pop();
        if (nonce) {
            const now = Date.now();
            for (const [k, v] of userGroupSnapshots) {
                if (now - v.createdAt > 15 * 60 * 1000) userGroupSnapshots.delete(k);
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
    } else if (type === "permissions") {
        const roles = getInterwikiRoles(guild.id);
        modal.setTitle("Permissions").addComponents(
            new TextDisplayBuilder().setContent(
                "Choose who can use interwiki links such as `[[mh:meta:Main Page]]` or `[[fandom:test:Page]]`. Leave it empty to allow @everyone."
            )
        ).addLabelComponents(
            new LabelBuilder().setLabel("Roles that can use interwiki").setDescription("Empty = @everyone").setRoleSelectMenuComponent(
                new RoleSelectMenuBuilder()
                    .setCustomId("interwikiRoles")
                    .setMinValues(0)
                    .setMaxValues(25)
                    .setRequired(false)
                    .setDefaultRoles(...roles)
            )
        );
    } else if (type === "import") {
        modal.setTitle("Import configuration").addLabelComponents(
            new LabelBuilder().setLabel("Configuration code").setTextInputComponent(
                textInput({
                    id: "code",
                    style: TextInputStyle.Paragraph,
                    required: true,
                    placeholder: "WGC1."
                })
            )
        );
    } else if (type === "appearance") {
        // discord.js 14 has no color picker builder yet, so the modal is sent
        // as raw api data (showModal accepts it). type 28 = color picker,
        // type 18 = label; the picker is optional so it can be cleared.
        const color = getContainerColor(guild.id);
        const picker = {
            type: 28,
            custom_id: "containerColor",
            required: false
        };
        if (color !== null) picker.default = color;
        return {
            custom_id: createModalId(type, guild.id, origin),
            title: "Appearance",
            components: [{
                type: 18,
                label: "Accent color for all container cards",
                description: "Optional. Leave it empty for no color.",
                component: picker
            }]
        };
    } else {
        return null;
    }
    return modal;
}

async function refreshPanel(interaction, note = null) {
    try {
        await interaction.editReply({ components: buildPanelComponents(interaction.guild, note) });
    } catch (error) {
        console.warn("Failed to update the admin panel:", error.rawError ? JSON.stringify(error.rawError) : error.message);
        // never leave the user with a generic discord error.
        await interaction.followUp({
            content: note || "Settings saved, but the panel could not be updated. Run /panel again.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }
}

// works both before and after an interaction has been acknowledged.
function replyError(interaction, content) {
    const payload = { content, flags: MessageFlags.Ephemeral };
    return (interaction.deferred || interaction.replied
        ? interaction.followUp(payload)
        : interaction.reply(payload)).catch(() => { });
}

// shows the submitted shortcuts back when they could not be read, so a typo
// never loses the list. text too long for one message is attached in full.
function replyGameShortcutsError(interaction, raw, note) {
    const text = String(raw ?? "");
    // a fence longer than any run of backticks inside the text keeps it intact.
    const fence = text.includes("```") ? "````" : "```";
    const fixedHeaderSuffix = "\nNothing was saved. Your shortcuts:\n";
    const attachmentSuffix = "\nThe full text is attached.";
    const wrapperOverhead = fixedHeaderSuffix.length + fence.length + "json\n".length + "\n".length + fence.length;
    const maxNoteLen = Math.max(0, 2000 - wrapperOverhead - attachmentSuffix.length - 40);
    const rawNote = String(note ?? "Could not save shortcuts.");
    const boundedNote = rawNote.length <= maxNoteLen
        ? rawNote
        : `${rawNote.slice(0, Math.max(0, maxNoteLen - 1))}…`;
    const header = `${boundedNote}${fixedHeaderSuffix}`;
    const budget = Math.max(0, 2000 - header.length - wrapperOverhead + fixedHeaderSuffix.length - attachmentSuffix.length - 20);
    const shown = text.length <= budget
        ? text
        : budget > 0
            ? `${text.slice(0, budget)}\n… (truncated)`
            : "… (truncated)";
    const content = `${header}${fence}json\n${shown}\n${fence}${shown !== text ? attachmentSuffix : ""}`;
    const payload = {
        content: content.length <= 2000 ? content : content.slice(0, 1997) + "…",
        flags: MessageFlags.Ephemeral
    };
    if (shown !== text) {
        payload.files = [{ attachment: Buffer.from(text, "utf8"), name: "game-shortcuts.txt" }];
    }
    return (interaction.deferred || interaction.replied
        ? interaction.followUp(payload)
        : interaction.reply(payload)).catch(() => { });
}

function replySaveError(interaction) {
    return replyError(interaction, "Could not save your settings. Please try again later.");
}

// human-readable names for the permissions checked in the modals.
const PERMISSION_LABELS = {
    [PermissionFlagsBits.CreateEvents]: "Create Events",
    [PermissionFlagsBits.ManageEvents]: "Manage Events",
    [PermissionFlagsBits.ManageWebhooks]: "Manage Webhooks",
    [PermissionFlagsBits.MentionEveryone]: "Mention Everyone",
    [PermissionFlagsBits.ChangeNickname]: "Change Nickname",
    [PermissionFlagsBits.ManageNicknames]: "Manage Nicknames"
};

async function getMissingBotPermissions(interaction, required) {
    let me = interaction.guild?.members?.me;
    if (!me && interaction.guild?.members?.fetchMe) {
        me = await interaction.guild.members.fetchMe().catch(() => null);
    }
    const permissions = me?.permissions;
    // without a resolvable member, report everything as missing.
    if (!permissions) return required.map(permission => PERMISSION_LABELS[permission] || String(permission));
    return required
        .filter(permission => !permissions.has(permission))
        .map(permission => PERMISSION_LABELS[permission] || String(permission));
}

// reverts the panel to the saved state and explains the missing permissions.
async function denyAction(interaction, missing, extra = null) {
    await refreshPanel(interaction);
    return replyError(interaction, [
        `Missing permissions: ${missing.map(label => `**${label}**`).join(", ")}`,
        extra,
        "Configure this action again."
    ].filter(Boolean).join("\n"));
}

function isPermissionError(error) {
    return error?.code === 50013 || /missing permissions/i.test(String(error?.message || ""));
}

// re-registers the server's slash commands and reports a failure instead of
// only logging it, so the panel never claims commands that discord hasn't got.
async function syncGuildCommandsOrReport(guild) {
    try {
        await syncGuildCommands(guild);
        return null;
    } catch (error) {
        console.warn("Failed to re-register commands:", error.rawError ? JSON.stringify(error.rawError) : error.message);
        return `Could not update this server's slash commands: ${error.message}`;
    }
}

// --- wiki config helpers (shared by the combined modal) ---

function getOptionalStringSelectValues(fields, customId) {
    try {
        return fields.getStringSelectValues(customId) || [];
    } catch {
        return [];
    }
}

function normalizeArticlePath(rawPath) {
    const trimmed = String(rawPath || "").trim().replace(/\$1$/, "");
    if (!trimmed) return "";
    if (trimmed.endsWith("/") || trimmed.includes("?") || trimmed.endsWith("=")) return trimmed;
    return `${trimmed}/`;
}

function resolveWikiKeyInCatalogue(catalogue, value) {
    if (!value) return null;
    const input = String(value).trim();
    if (catalogue[input]) return input;

    const lower = input.toLowerCase();
    const byName = Object.keys(catalogue).filter(key => String(catalogue[key].name || "").toLowerCase() === lower);
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) {
        const exact = byName.filter(key => catalogue[key].name === input);
        return exact.length === 1 ? exact[0] : null;
    }

    return Object.keys(catalogue)
        .find(key => String(catalogue[key].prefix || "").toLowerCase() === lower) || null;
}

function applyWikiMapValue(guildId, value, catalogue = getServerWikis(guildId), { dryRun = false } = {}) {
    const parsed = parseWikiMap(value);
    if (parsed.error) return { error: parsed.error };
    // the barebones example is ignored when submitted unchanged.
    if (JSON.stringify(parsed.map) === JSON.stringify(PLACEHOLDER_WIKI_MAP)) return {};

    const resolved = {};
    const unknown = [];
    for (const [channelId, rawKey] of Object.entries(parsed.map)) {
        const key = resolveWikiKeyInCatalogue(catalogue, rawKey);
        if (!key) unknown.push(rawKey);
        else resolved[channelId] = key;
    }
    if (unknown.length > 0) {
        return { error: `Unknown wiki name(s): ${[...new Set(unknown)].map(key => `\`${key}\``).join(", ")}. Add them with Add wiki first.` };
    }

    if (dryRun) {
        return {
            resolved,
            note: Object.keys(resolved).length > 0 ? "Wiki map saved." : "Wiki map cleared."
        };
    }

    return setWikiMap(guildId, resolved)
        ? { note: Object.keys(resolved).length > 0 ? "Wiki map saved." : "Wiki map cleared." }
        : { error: "Could not save your settings. Please try again later." };
}

// full wiki catalogue as loose json, keyed by wiki name, for manual editing.
function formatWikiCatalogue(guildId) {
    const catalogue = getServerWikis(guildId);
    const entries = Object.entries(catalogue);
    if (entries.length === 0) return ADD_WIKI_PREFILL;

    const out = {};
    const usedNames = new Set();
    for (const [key, wiki] of entries) {
        let label = wiki.name || key;
        // duplicate names fall back to the internal key, which also resolves.
        if (usedNames.has(label.toLowerCase())) label = key;
        usedNames.add(label.toLowerCase());

        out[label] = {
            baseUrl: wiki.baseUrl,
            prefix: wiki.prefix || key,
            ...(wiki.emoji ? { emoji: wiki.emoji } : {})
        };
    }
    return stripOuterBraces(formatLooseJson(out));
}

// resolves the api endpoint and article path from a wiki's base URL using
// siteinfo (api.php always sits next to index.php).
async function discoverWikiEndpoints(baseUrl) {
    const root = String(baseUrl || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(root)) return null;

    for (const apiPath of ["/api.php", "/w/api.php"]) {
        try {
            const res = await safeFetch(`${root}${apiPath}?action=query&meta=siteinfo&siprop=general&format=json&formatversion=2`, {
                headers: { "User-Agent": getBotUserAgent() },
                signal: AbortSignal.timeout(5000),
                validateDestination: true,
                logLabel: "discoverWikiEndpoints"
            });
            if (!res.ok) continue;
            const general = (await res.json()).query?.general;
            if (!general) continue;

            const server = String(general.server || root).replace(/\/+$/, "");
            // api.php is index.php's sibling in $wgScriptPath.
            const script = String(general.script || "");
            const apiScript = script.endsWith("/")
                ? `${script}api.php`
                : script.replace(/index\.php$/i, "api.php");
            if (!/api\.php$/i.test(apiScript)) continue;

            let articlePath = String(general.articlepath || "/").replace(/\$1$/, "");
            if (!articlePath.startsWith("/")) articlePath = `/${articlePath}`;
            if (!articlePath.endsWith("/") && !articlePath.includes("?") && !articlePath.endsWith("=")) {
                articlePath += "/";
            }

            return {
                baseUrl: server,
                apiEndpoint: `${server}${apiScript}`,
                articlePath: `${server}${articlePath}`
            };
        } catch {
            // try the next API path.
        }
    }
    return null;
}

async function applyNewWikis(guildId, raw, setDefault, { dryRun = false } = {}) {
    // the editor is prefilled with the whole catalogue and capped by discord's
    // field length; an unchanged (possibly truncated) value must not be parsed.
    if (raw.trim() === formatWikiCatalogue(guildId).slice(0, 4000).trim()) return {};

    const parsedResult = parseJsonFragment(raw);
    if (parsedResult.error) {
        // give the submitted text back so it isn't lost.
        const preview = raw.length > 1200 ? `${raw.slice(0, 1200)}...` : raw;
        return { error: `${parsedResult.error}\nYour input:\n\`\`\`\n${preview}\n\`\`\`` };
    }

    const parsed = parsedResult.value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { error: "The JSON must be an object of wikiName: { ... }." };
    }
    // drop the example entry when it was submitted unchanged.
    if (JSON.stringify(parsed["example-wiki"]) === JSON.stringify(ADD_WIKI_TEMPLATE["example-wiki"])) {
        delete parsed["example-wiki"];
    }
    const entries = Object.entries(parsed);
    if (entries.length === 0) return {};

    const catalogue = getServerWikis(guildId);
    const usedPrefixes = new Map();
    for (const [key, wiki] of Object.entries(catalogue)) {
        usedPrefixes.set(String(wiki.prefix || "").toLowerCase(), key);
    }

    let requestedDefault = null;
    const prepared = []; // { targetKey, data }
    const preparedNames = new Set();

    for (const [rawKey, wiki] of entries) {
        if (!wiki || typeof wiki !== "object" || Array.isArray(wiki)) {
            return { error: `\`${rawKey}\` must be an object.` };
        }
        // the key is the wiki name; a `name` field is optional and wins.
        const name = typeof wiki.name === "string" && wiki.name.trim() ? wiki.name.trim() : rawKey.trim();
        if (!name) return { error: `\`${rawKey}\` needs a name.` };

        // an existing wiki with the same name is updated, not duplicated.
        const sameName = Object.keys(catalogue)
            .filter(item => String(catalogue[item].name || "").toLowerCase() === name.toLowerCase());
        let targetKey = null;
        if (sameName.length > 1) {
            const exact = sameName.filter(item => catalogue[item].name === name);
            if (exact.length !== 1) {
                return { error: `More than one wiki is named like \`${name}\`; use the exact capitalisation.` };
            }
            targetKey = exact[0];
        } else if (sameName.length === 1) {
            targetKey = sameName[0];
        } else if (catalogue[rawKey]) {
            targetKey = rawKey;
        }

        if (!targetKey) {
            // new wikis get a key derived from their name; users never type keys.
            const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "wiki";
            let candidate = base;
            let index = 2;
            while (catalogue[candidate] || prepared.some(item => item.targetKey === candidate)) {
                candidate = `${base.slice(0, 24)}-${index++}`;
            }
            targetKey = candidate;
        }

        // two wikis can't share a name.
        const nameConflict = Object.keys(catalogue)
            .find(item => item !== targetKey && String(catalogue[item].name || "").toLowerCase() === name.toLowerCase());
        if (nameConflict) {
            return { error: `A wiki named \`${catalogue[nameConflict].name || name}\` already exists.` };
        }
        if (preparedNames.has(name.toLowerCase())) {
            return { error: `A wiki named \`${name}\` appears twice in this submission.` };
        }
        preparedNames.add(name.toLowerCase());

        const existing = catalogue[targetKey];
        const baseUrl = String(wiki.baseUrl || existing?.baseUrl || "").trim().replace(/\/+$/, "");
        if (!isHttpUrl(baseUrl)) {
            return { error: `\`${name}\`: baseUrl must be an http(s) URL.` };
        }

        let prefix;
        if (typeof wiki.prefix === "string" && wiki.prefix.trim()) {
            prefix = wiki.prefix.trim();
        } else if (existing?.prefix) {
            prefix = existing.prefix;
        } else {
            // must match the inline parser's [A-Za-z][A-Za-z0-9_-]* rule.
            prefix = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "");
            if (!/^[a-z]/.test(prefix)) prefix = `w${prefix || targetKey}`;
        }
        const owner = usedPrefixes.get(prefix.toLowerCase());
        if (owner && owner !== targetKey) {
            return { error: `The prefix \`${prefix}\` is already used by another wiki in this server.` };
        }
        usedPrefixes.set(prefix.toLowerCase(), targetKey);

        if (wiki.default === true && !requestedDefault) requestedDefault = targetKey;

        // emoji IDs are numeric, so the loose prefill may hand them over as numbers.
        const emojiInput = wiki.emoji !== undefined && wiki.emoji !== null ? String(wiki.emoji).trim() : "";
        const emoji = emojiInput || existing?.emoji || "";

        // apiEndpoint and articlePath default to the existing values only while
        // the base URL is unchanged; otherwise they would point at the old host.
        const baseChanged = !existing || existing.baseUrl !== baseUrl;
        let apiEndpoint = String(wiki.apiEndpoint || (!baseChanged ? existing?.apiEndpoint : "") || "").trim();
        let articlePath = String(wiki.articlePath || (!baseChanged ? existing?.articlePath : "") || "").trim();
        if (!apiEndpoint || !articlePath) {
            const discovered = await discoverWikiEndpoints(baseUrl);
            if (!discovered) {
                return { error: `Could not find the MediaWiki API for ${baseUrl}. Add apiEndpoint and articlePath manually.` };
            }
            apiEndpoint = apiEndpoint || discovered.apiEndpoint;
            articlePath = articlePath || discovered.articlePath;
        }
        if (!isHttpUrl(apiEndpoint)) {
            return { error: `\`${name}\`: apiEndpoint must be an http(s) URL.` };
        }
        articlePath = normalizeArticlePath(articlePath);
        if (!isHttpUrl(articlePath)) {
            return { error: `\`${name}\`: articlePath must be an http(s) URL.` };
        }

        // untouched entries (the field is prefilled with the whole catalogue)
        // are not rewritten as overrides.
        if (existing &&
            existing.name === name &&
            existing.baseUrl === baseUrl &&
            existing.apiEndpoint === apiEndpoint &&
            existing.articlePath === articlePath &&
            String(existing.prefix || "") === prefix &&
            String(existing.emoji || "") === emoji) {
            continue;
        }

        prepared.push({
            targetKey,
            data: {
                name,
                baseUrl,
                apiEndpoint,
                articlePath,
                prefix,
                ...(emoji ? { emoji } : {})
            }
        });
    }

    if (prepared.length === 0) return {};

    const current = getServerConfig(guildId);
    const customWikis = { ...(current.customWikis || {}) };
    for (const { targetKey, data } of prepared) customWikis[targetKey] = data;

    const targetKeys = prepared.map(item => item.targetKey);
    const patch = { customWikis };
    if (Array.isArray(current.wikis)) {
        patch.wikis = [...new Set([
            ...current.wikis.filter(item => catalogue[item] || customWikis[item]),
            ...targetKeys
        ])];
    }
    if (setDefault && !requestedDefault && targetKeys.length > 0) requestedDefault = targetKeys[0];
    if (requestedDefault) patch.defaultWiki = requestedDefault;

    if (dryRun) {
        return {
            note: `Saved ${targetKeys.length} wiki${targetKeys.length === 1 ? "" : "s"}.`,
            changed: true,
            patch,
            addedCatalogue: customWikis,
            requestedDefault
        };
    }

    // one write, so a failed batch leaves the wiki list unchanged.
    if (!setServerOverrides(guildId, patch)) {
        return { error: "Could not save your settings. Please try again later.", changed: false };
    }
    return { note: `Saved ${targetKeys.length} wiki${targetKeys.length === 1 ? "" : "s"}.`, changed: true };
}

function applyRemovedWikis(guildId, rawValue) {
    const input = String(rawValue || "").trim();
    if (!input) return { error: "At least one wiki is required." };

    // names may contain commas, so a single matching name wins over splitting.
    const keys = resolveWikiKey(guildId, input)
        ? [input]
        : [...new Set(input.split(",").map(key => key.trim()).filter(Boolean))];

    const catalogue = getServerWikis(guildId);
    const alreadyRemoved = getRemovedWikiKeys(guildId);
    const resolvedKeys = [...new Set(keys.map(key => resolveWikiKey(guildId, key) || key))];
    const problems = [];
    for (const key of resolvedKeys) {
        if (alreadyRemoved.includes(key)) problems.push(`\`${catalogue[key]?.name || key}\` is already removed`);
        else if (!catalogue[key]) problems.push(`\`${key}\` does not exist`);
    }
    if (problems.length > 0) {
        return { error: `${problems.join("\n")}\n${formatWikiKeyList(guildId)}` };
    }

    const removed = resolvedKeys.filter(key => removeWiki(guildId, key));
    const failed = resolvedKeys.filter(key => !removed.includes(key));
    if (failed.length > 0) {
        return {
            error: `Could not remove: ${failed.map(key => `\`${key}\``).join(", ")}${removed.length > 0 ? ` (removed ${removed.length} other${removed.length === 1 ? "" : "s"})` : ""}.`,
            changed: removed.length > 0
        };
    }
    return {
        note: `Removed ${removed.length} wiki${removed.length === 1 ? "" : "s"}.`,
        changed: true
    };
}

function buildNoticePayload(text, guildId = null) {
    const container = newContainer(guildId);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

function buildResetConfirm(guildId = null) {
    const container = newContainer(guildId);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        "## Reset configuration\nThis deletes every saved setting for this server and goes back to `config.js` defaults."
    ));
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${RESET_ID}:confirm`).setLabel("Confirm reset").setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`${RESET_ID}:cancel`).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
        )
    );
    return container;
}

async function handleAdminModal(interaction) {
    const rawId = interaction.customId.slice(MODAL_PREFIX.length);
    const separator = rawId.lastIndexOf(":");
    const type = separator === -1 ? rawId : rawId.slice(0, separator);
    const nonce = separator === -1 ? null : rawId.slice(separator + 1);
    const issued = nonce ? issuedModals.get(nonce) : null;

    // A modal opened directly by a slash command has no panel message to edit.
    const fromCommand = issued?.origin === "command";

    if (!fromCommand && !hasAdminAccess(interaction)) {
        return replyError(interaction, "You are not allowed to configure this bot.");
    }

    // reject forms that weren't opened here, or were opened in another server.
    if (nonce && (!issued || issued.type !== type || issued.guildId !== String(interaction.guildId || ""))) {
        return replyError(interaction, "This form is out of date or belongs to another server. Please reopen it from /panel.");
    }
    if (issued) issuedModals.delete(nonce);

    // acknowledge immediately so discord never shows "Bot didn't respond in time".
    // Command modals reply directly instead (there is no message to update).
    if (!fromCommand) await interaction.deferUpdate().catch(() => { });

    const guildId = interaction.guildId;
    const wasConfigured = isServerConfigured(guildId);
    const changed = [];
    let registrationChanged = false;
    let saveOk = true;
    let errorMessage = null;
    let successNote = null;
    let profileRollback = null;

    if (type === "profile") {
        const pfpFile = firstUploadedFile(interaction.fields, "pfp_file");
        const bannerFile = firstUploadedFile(interaction.fields, "banner_file");
        const removePfp = interaction.fields.getCheckbox("removePfp");
        const patch = {
            name: interaction.fields.getTextInputValue("name").trim(),
            bio: interaction.fields.getTextInputValue("bio").trim()
        };
        if (pfpFile) patch.pfp = pfpFile.url;
        else if (removePfp) patch.pfp = "";
        if (bannerFile) patch.banner = bannerFile.url;

        const previousProfile = getServerProfile(guildId);
        if (patch.name !== (previousProfile.name || "")) {
            const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.ChangeNickname]);
            if (missing.length > 0) return denyAction(interaction, missing);
        }

        // restored if discord still rejects the profile update, but only for
        // fields this request wrote that a newer save hasn't replaced.
        profileRollback = {
            previous: {
                name: previousProfile.name,
                bio: previousProfile.bio,
                pfp: previousProfile.pfp,
                banner: previousProfile.banner
            },
            applied: { ...patch }
        };
        saveOk = setServerOverrides(guildId, patch);
        changed.push("name", "bio");
        if (removePfp || pfpFile) changed.push("pfp");
        if (bannerFile) changed.push("banner");
    } else if (type === "commands") {
        const selected = interaction.fields.getCheckboxGroup("commands");
        const commands = {};
        for (const name of getModalCommands(guildId)) commands[name] = selected.includes(name);
        saveOk = setServerOverrides(guildId, { commands });
        registrationChanged = true;
    } else if (type === "features") {
        const selected = interaction.fields.getCheckboxGroup("features");
        const features = {};
        for (const name of getAvailableFeatures(guildId)) features[name] = selected.includes(name);
        saveOk = setServerOverrides(guildId, { features });
        // /upload is only registered while the uploads feature is on.
        registrationChanged = true;
    } else if (type === "speedrun") {
        const selected = interaction.fields.getCheckboxGroup("speedrunGames");
        const available = SPEEDRUN_GAMES.map(game => game.value);
        const emojiId = normalizeEmojiId(interaction.fields.getTextInputValue("speedrunEmoji"));
        if (emojiId && !/^\d{17,20}$/.test(emojiId)) {
            errorMessage = "The emoji must be a custom emoji or its numeric ID.";
        } else {
            saveOk = setServerOverrides(guildId, {
                speedrunGames: available.filter(value => selected.includes(value)),
                speedrunEmoji: emojiId || null
            });
            registrationChanged = true;
        }
    } else if (type === "talkwatcher") {
        const talkChannelId = interaction.fields.getTextInputValue("talkChannelId").trim();
        const talkInterval = Number(interaction.fields.getTextInputValue("talkIntervalMinutes"));
        const talkWikis = getOptionalStringSelectValues(interaction.fields, "talkWikis");
        if (talkChannelId && !/^\d{17,20}$/.test(talkChannelId)) {
            errorMessage = "The channel ID must be a numeric Discord ID (channel, forum post or thread).";
        } else if (!(talkInterval > 0)) {
            errorMessage = "The check interval must be a positive number of minutes.";
        } else if (talkInterval > MAX_INTERVAL_MINUTES) {
            errorMessage = `The check interval must be at most ${MAX_INTERVAL_MINUTES} minutes.`;
        } else if (talkChannelId) {
            // posting to a channel needs a webhook there.
            const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.ManageWebhooks]);
            if (missing.length > 0) return denyAction(interaction, missing);
            saveOk = setServerOverrides(guildId, {
                talkChannelId,
                talkCheckIntervalMs: talkInterval * 60000,
                talkWikis: talkWikis.length > 0 ? talkWikis : null
            });
        } else {
            saveOk = setServerOverrides(guildId, {
                talkChannelId: null,
                talkCheckIntervalMs: talkInterval * 60000,
                talkWikis: talkWikis.length > 0 ? talkWikis : null
            });
        }
    } else if (type === "deletionwatcher") {
        const selectedDeletionChannelId = interaction.fields.getSelectedChannels("deletionChannelId", false)?.first?.()?.id || null;
        // a channel select can't offer every forum post or thread: when the
        // stored channel wasn't shown and nothing else was picked, keep it
        // instead of losing it. when it was shown, an empty select clears it.
        const storedDeletionChannelId = getWatcherChannel(guildId, "deletion") || null;
        const deletionChannelId = resolveDeletionChannelSelection({
            selectedChannelId: selectedDeletionChannelId,
            storedChannelId: storedDeletionChannelId,
            guild: interaction.guild
        });
        const deletionInterval = Number(interaction.fields.getTextInputValue("deletionIntervalMinutes"));
        const deletionWiki = getOptionalStringSelectValues(interaction.fields, "deletionWiki")[0] || null;
        const deletionCategoryInput = interaction.fields.getTextInputValue("deletionCategory").trim();
        // stored canonical: "Category:" prefix and underscores, whichever way
        // it was typed (the prefix and underscores are both optional).
        const deletionCategory = deletionCategoryInput ? normalizeCategoryTitle(deletionCategoryInput) : null;
        const selectedRoles = interaction.fields.getSelectedRoles("deletionRole", false);
        const deletionRoleId = selectedRoles?.first?.()?.id || null;
        if (deletionChannelId && !/^\d{17,20}$/.test(deletionChannelId)) {
            errorMessage = "The channel ID must be a numeric Discord ID (channel, forum post or thread).";
        } else if (!(deletionInterval > 0)) {
            errorMessage = "The check interval must be a positive number of minutes.";
        } else if (deletionInterval > MAX_INTERVAL_MINUTES) {
            errorMessage = `The check interval must be at most ${MAX_INTERVAL_MINUTES} minutes.`;
        } else if (deletionCategory && deletionCategory.length > 255) {
            errorMessage = "The deletion category must be at most 255 characters.";
        } else {
            if (deletionRoleId) {
                // pinging a non-mentionable role needs Mention Everyone.
                const role = interaction.guild?.roles?.cache?.get?.(deletionRoleId);
                if (!role?.mentionable) {
                    const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.MentionEveryone]);
                    if (missing.length > 0) return denyAction(interaction, missing);
                }
            }
            saveOk = setServerOverrides(guildId, {
                deletionChannelId: deletionChannelId || null,
                deletionCheckIntervalMs: deletionInterval * 60000,
                deletionWiki: deletionWiki || null,
                deletionCategory: deletionCategory || null,
                deletionRoleId
            });
        }
    } else if (type === "twitterwatcher") {
        const selectedChannels = interaction.fields.getSelectedChannels("twitterChannelIds", false);
        const channelIds = [...(selectedChannels?.keys?.() || [])].slice(0, MAX_CHANNEL_SELECT_VALUES);
        const twitterHandlesRaw = interaction.fields.getTextInputValue("twitterHandles");
        const twitterInterval = Number(interaction.fields.getTextInputValue("twitterIntervalMinutes"));
        const blacklistRaw = interaction.fields.getTextInputValue("twitterKeywordBlacklist");
        const skipFlags = interaction.fields.getCheckboxGroup("twitterSkipFlags") || [];
        const handles = twitterHandlesRaw
            .split(",")
            .map(s => s.trim().replace(/^@+/, ""))
            .filter(Boolean);
        const keywordBlacklist = blacklistRaw
            .split(",")
            .map(s => s.trim())
            .filter(Boolean);
        const skipSet = new Set(
            skipFlags
                .map(s => String(s).trim().toLowerCase())
                .filter(Boolean)
        );
        const invalidPattern = keywordBlacklist.find(item => {
            if (!item.startsWith("re:")) return false;
            try {
                new RegExp(item.slice(3), "i");
                return false;
            } catch {
                return true;
            }
        });
        if (invalidPattern) {
            errorMessage = `Invalid regex filter \`${invalidPattern.slice(0, 80)}\`.`;
        } else if (!(twitterInterval > 0)) {
            errorMessage = "The check interval must be a positive number of minutes.";
        } else if (twitterInterval > MAX_INTERVAL_MINUTES) {
            errorMessage = `The check interval must be at most ${MAX_INTERVAL_MINUTES} minutes.`;
        } else {
            saveOk = setServerOverrides(guildId, {
                twitterWatch: {
                    channelIds,
                    // the single-channel value is replaced by channelIds.
                    channelId: null,
                    handles,
                    intervalMs: twitterInterval * 60000,
                    keywordBlacklist,
                    skipRetweets: skipSet.has("retweets"),
                    skipReplies: skipSet.has("replies"),
                    skipQuotes: skipSet.has("quotes")
                }
            });
            if (saveOk && interaction.client) ensureTwitterWatchStarted(interaction.client);
        }
    } else if (type === "upload") {
        const pending = Number(interaction.fields.getTextInputValue("pendingTtlMinutes"));
        const maxFile = Number(interaction.fields.getTextInputValue("maxFileMb"));
        const maxTotal = Number(interaction.fields.getTextInputValue("maxTotalMb"));
        const session = Number(interaction.fields.getTextInputValue("sessionTtlMinutes"));
        if ([pending, maxFile, maxTotal, session].some(value => !Number.isFinite(value) || value <= 0)) {
            errorMessage = "All upload values must be positive numbers.";
        } else if (pending * 60000 > MAX_TIMER_MS) {
            // storePending schedules the expiry with setTimeout.
            errorMessage = `The pending upload expiry must be at most ${Math.floor(MAX_TIMER_MS / 60000)} minutes.`;
        } else if (maxFile * 1024 * 1024 > UPLOAD_LIMITS.maxBytes || maxTotal * 1024 * 1024 > UPLOAD_LIMITS.maxBytes) {
            errorMessage = `The upload size limits must be at most ${UPLOAD_LIMITS.maxBytes / (1024 * 1024)} MB.`;
        } else if (maxFile > maxTotal) {
            errorMessage = "The max file size cannot be bigger than the max total size.";
        } else {
            saveOk = setServerOverrides(guildId, {
                upload: {
                    pendingTtlMs: pending * 60000,
                    maxFileBytes: maxFile * 1024 * 1024,
                    maxTotalBytes: maxTotal * 1024 * 1024,
                    sessionTtlMs: session * 60000
                }
            });
        }
    } else if (type === "tracker") {
        const frequency = Number(interaction.fields.getTextInputValue("frequency"));
        const selectedChannels = interaction.fields.getSelectedChannels("channels", false);
        const selectedRoles = interaction.fields.getSelectedRoles("role", false);
        const roleId = selectedRoles?.first?.()?.id || null;
        const selectedIds = [...(selectedChannels?.keys?.() || [])];
        const tracker = getTrackerConfig(guildId);
        const knownDistribution = getOwnedTrackerDistribution(guildId, getTrackerDisplayDistribution(guildId));
        // the universe field is a union capped at the text input length, so an
        // untouched field must never be applied back over per-channel entries.
        const rawUniverses = interaction.fields.getTextInputValue("universes").trim();
        const universesEdited = trackerUniversesEdited(rawUniverses, knownDistribution, "visit");
        const parsed = universesEdited ? parseTrackerEntries(rawUniverses) : { entries: [] };

        if (parsed.error) {
            errorMessage = parsed.error;
        } else if (!(frequency > 0)) {
            errorMessage = "The visit milestone interval must be positive.";
        } else {
            const savedVisitRole = getServerConfig(guildId).visitPingRoleId || null;
            if (roleId && roleId !== savedVisitRole) {
                // pinging a non-mentionable role needs Mention Everyone.
                const role = interaction.guild?.roles?.cache?.get?.(roleId);
                if (!role?.mentionable) {
                    const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.MentionEveryone]);
                    if (missing.length > 0) return denyAction(interaction, missing);
                }
            }

            const trackerPatch = {
                frequency,
                // channels not selected only stop visit posts, their update
                // routes stay untouched.
                visitChannels: mergeAspectChannels(selectedIds, tracker.visitChannels, knownDistribution)
            };
            if (universesEdited) {
                trackerPatch.distribution = applyTrackerAspect(knownDistribution, selectedIds, parsed.entries, "visit");
            } else {
                // a newly selected channel gets the universal entries; every
                // other channel keeps exactly what it had.
                const added = selectedIds.filter(id => knownDistribution[id] === undefined);
                if (added.length > 0) {
                    const seeded = structuredClone(knownDistribution);
                    const union = trackerUnionEntries(knownDistribution);
                    for (const channelId of added) seeded[channelId] = union.map(entry => ({ ...entry }));
                    trackerPatch.distribution = seeded;
                }
            }
            saveOk = setServerOverrides(guildId, { visitPingRoleId: roleId, tracker: trackerPatch });
        }
    } else if (type === "updatetracker") {
        const pingAfterHours = Number(interaction.fields.getTextInputValue("pingAfterHours"));
        const selectedChannels = interaction.fields.getSelectedChannels("channels", false);
        const selectedRoles = interaction.fields.getSelectedRoles("role", false);
        const roleId = selectedRoles?.first?.()?.id || null;
        const selectedIds = [...(selectedChannels?.keys?.() || [])];
        const tracker = getTrackerConfig(guildId);
        const knownDistribution = getOwnedTrackerDistribution(guildId, getTrackerDisplayDistribution(guildId));
        // same rule as the visit modal: only an edited union is applied back.
        const rawUniverses = interaction.fields.getTextInputValue("universes").trim();
        const universesEdited = trackerUniversesEdited(rawUniverses, knownDistribution, "update");
        const parsed = universesEdited ? parseTrackerEntries(rawUniverses) : { entries: [] };

        if (parsed.error) {
            errorMessage = parsed.error;
        } else if (!(pingAfterHours >= 0) || pingAfterHours * 3600000 > MAX_DATE_MS) {
            errorMessage = "Ping-after must be a non-negative number of hours that still fits a date.";
        } else {
            const currentRole = getServerConfig(guildId).trackerRoleId || null;
            if (roleId && roleId !== currentRole) {
                // pinging a non-mentionable role needs Mention Everyone.
                const role = interaction.guild?.roles?.cache?.get?.(roleId);
                if (!role?.mentionable) {
                    const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.MentionEveryone]);
                    if (missing.length > 0) return denyAction(interaction, missing);
                }
            }

            const trackerPatch = {
                updatePingAfterMs: pingAfterHours * 3600000,
                updateChannels: mergeAspectChannels(selectedIds, tracker.updateChannels, knownDistribution)
            };
            if (universesEdited) {
                trackerPatch.distribution = applyTrackerAspect(knownDistribution, selectedIds, parsed.entries, "update");
            } else {
                const added = selectedIds.filter(id => knownDistribution[id] === undefined);
                if (added.length > 0) {
                    const seeded = structuredClone(knownDistribution);
                    const union = trackerUnionEntries(knownDistribution);
                    for (const channelId of added) seeded[channelId] = union.map(entry => ({ ...entry }));
                    trackerPatch.distribution = seeded;
                }
            }
            const patch = { tracker: trackerPatch };
            if (roleId !== currentRole) patch.trackerRoleId = roleId;
            saveOk = setServerOverrides(guildId, patch);
        }
    } else if (type === "eventtracker") {
        const visibility = (interaction.fields.getRadioGroup("visibility") || "").trim().toLowerCase();
        const graceDays = Number(interaction.fields.getTextInputValue("graceDays"));
        const selectedRoles = interaction.fields.getSelectedRoles("role", false);
        const roleId = selectedRoles?.first?.()?.id || null;
        const selectedChannels = interaction.fields.getSelectedChannels("channels", false);
        const selectedIds = [...(selectedChannels?.keys?.() || [])].slice(0, MAX_CHANNEL_SELECT_VALUES);
        const advancedInput = interaction.fields.getTextInputValue("advanced");
        const advancedResult = parseKeyValueLayout(advancedInput);
        const advanced = advancedResult.values || {};
        // the interval moved into Advanced; absent or placeholder keeps the
        // saved value instead of resetting it.
        const intervalProvided = advanced.intervalMinutes !== undefined && advanced.intervalMinutes !== "000";
        const intervalMinutes = intervalProvided ? Number(advanced.intervalMinutes) : null;

        if (!["public", "private"].includes(visibility)) {
            errorMessage = "Visibility must be `public` or `private`.";
        } else if (!(graceDays >= 0)) {
            errorMessage = "Grace may be 0 or more days.";
        } else if (intervalProvided && !(intervalMinutes > 0)) {
            errorMessage = "Interval must be positive.";
        } else if (intervalProvided && intervalMinutes > MAX_INTERVAL_MINUTES) {
            errorMessage = `The check interval must be at most ${MAX_INTERVAL_MINUTES} minutes.`;
        } else if (advancedResult.error) {
            errorMessage = advancedResult.error;
        } else {
            const patch = {
                visibility,
                pastEventGraceDays: graceDays,
                roleId
            };
            if (intervalProvided) patch.intervalMs = intervalMinutes * 60000;

            if (advanced.lookaheadDays !== undefined && advanced.lookaheadDays !== 0 && advanced.lookaheadDays !== "000") {
                const value = Number(advanced.lookaheadDays);
                if (!(value > 0)) errorMessage = "lookaheadDays must be positive.";
                else patch.lookaheadDays = value;
            }

            const advancedDistribution = advanced.distribution;
            const hasAdvancedDistribution = advancedDistribution !== undefined &&
                JSON.stringify(advancedDistribution) !== JSON.stringify(PLACEHOLDER_DISTRIBUTION);

            if (!errorMessage && hasAdvancedDistribution) {
                // an explicit distribution in Advanced wins over the channel select.
                const distribution = advancedDistribution;
                const isEmpty = distribution && typeof distribution === "object" &&
                    !Array.isArray(distribution) && Object.keys(distribution).length === 0;

                if (isEmpty) {
                    patch.distribution = null;
                } else if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) {
                    errorMessage = "distribution must be an object like { \"channelId\": [\"universeId\"] }.";
                } else {
                    const invalid = Object.entries(distribution).find(([channelId, universes]) => {
                        const list = Array.isArray(universes) ? universes : [universes];
                        return !/^\d{17,20}$/.test(channelId) || list.length === 0 || list.some(entry => {
                            const id = entry && typeof entry === "object" ? (entry.id || entry.universeId) : entry;
                            return !/^\d+$/.test(String(id));
                        });
                    });
                    if (invalid) errorMessage = `Invalid distribution entry \`${invalid[0]}\`.`;
                    else patch.distribution = distribution;
                }
            } else if (!errorMessage) {
                // the channel select re-routes the existing event distribution
                // (or the tracker routes it inherits from) without losing the
                // universes already mapped to each channel. an untouched
                // selection saves nothing, so inherited routes stay inherited.
                const base = getEventChannelDistribution(guildId);
                const currentIds = Object.keys(base);
                const unchanged = eventChannelsUnchanged(selectedIds, base);
                if (!unchanged) {
                    const pool = new Map();
                    for (const universes of Object.values(base)) {
                        for (const entry of (Array.isArray(universes) ? universes : [universes])) {
                            const id = String(entry && typeof entry === "object" ? (entry.universeId || entry.id || "") : entry);
                            if (id && !pool.has(id)) pool.set(id, entry);
                        }
                    }
                    const distribution = {};
                    for (const channelId of selectedIds) {
                        const current = base[channelId];
                        const entries = current === undefined
                            ? [...pool.values()]
                            : (Array.isArray(current) ? current : [current]);
                        if (entries.length > 0) distribution[channelId] = entries;
                    }
                    // channels the select can't show keep their routes.
                    for (const channelId of currentIds.slice(MAX_CHANNEL_SELECT_VALUES)) {
                        if (distribution[channelId] === undefined) distribution[channelId] = base[channelId];
                    }
                    // none selected clears the saved routes, so the tracker routes apply again.
                    patch.distribution = Object.keys(distribution).length > 0 ? distribution : null;
                }
            }
            if (!errorMessage && advanced.createDiscordEvents !== undefined) {
                if (typeof advanced.createDiscordEvents !== "boolean") {
                    errorMessage = "createDiscordEvents must be true or false.";
                } else {
                    patch.createDiscordEvents = advanced.createDiscordEvents;
                }
            }
            for (const key of ["fetchRetryAttempts", "requestStaggerMs", "maxPages"]) {
                if (errorMessage || advanced[key] === undefined || advanced[key] === "000") continue;
                const value = Number(advanced[key]);
                if (!Number.isFinite(value) || value < 0) errorMessage = `${key} must be a non-negative number.`;
                else patch[key] = value;
            }
            const advancedRole = advanced.roleID ?? advanced.roleId;
            const rolePlaceholder = advancedRole === undefined || advancedRole === 0 || advancedRole === "000";
            if (!errorMessage && !rolePlaceholder) {
                if (!/^\d{17,20}$/.test(String(advancedRole))) errorMessage = "roleID must be a numeric Discord role ID.";
                else patch.roleId = String(advancedRole);
            }
            if (!errorMessage) {
                // mirroring events as discord scheduled events needs these.
                const willCreate = patch.createDiscordEvents === undefined
                    ? getEventTrackerConfig(guildId).createDiscordEvents === true
                    : patch.createDiscordEvents === true;
                if (willCreate) {
                    const missing = await getMissingBotPermissions(interaction, [
                        PermissionFlagsBits.CreateEvents,
                        PermissionFlagsBits.ManageEvents
                    ]);
                    if (missing.length > 0) {
                        return denyAction(interaction, missing, `Advanced:\n\`\`\`\n${advancedInput.slice(0, 1200)}\n\`\`\``);
                    }
                }
                saveOk = setServerOverrides(guildId, { eventTracker: patch });
            }
        }
    } else if (type === "contribs") {
        const emojiId = normalizeEmojiId(interaction.fields.getTextInputValue("contribsEmoji"));
        if (emojiId && !/^\d{17,20}$/.test(emojiId)) {
            errorMessage = "The emoji must be a custom emoji or its numeric ID.";
        } else {
            saveOk = setServerOverrides(guildId, { contribsEmoji: emojiId || null });
        }
    } else if (type === "cosmetic") {
        const key = interaction.fields.getTextInputValue("cosmeticWiki").trim().toLowerCase();
        if (!getServerWikis(guildId)[key]) {
            errorMessage = `Unknown wiki key \`${key}\`.`;
        } else {
            saveOk = setServerOverrides(guildId, { cosmeticWiki: key });
        }
    } else if (type === "gameshortcuts") {
        // a form opened before the feature was disabled must not apply.
        if (!getServerFeature(guildId, "robloxGame")) {
            return replyError(interaction, "Roblox game cards are disabled in this server.");
        }
        const raw = interaction.fields.getTextInputValue("gameShortcuts").trim();
        const current = getGameShortcuts(guildId);
        if (!raw) {
            // an empty field goes back to the config.js defaults instead of
            // shadowing them with an empty list.
            if (getSavedConfig(guildId).gameShortcuts == null) {
                successNote = "Game shortcuts are already the defaults.";
            } else {
                saveOk = setServerOverrides(guildId, { gameShortcuts: null });
                if (saveOk) {
                    successNote = Object.keys(getGameShortcuts(guildId)).length > 0
                        ? "Game shortcuts reset to the defaults."
                        : "Game shortcuts cleared.";
                }
            }
        } else {
            const result = parseGameShortcuts(raw);
            if (result.error) {
                // show the text back: a typo must never lose the list.
                return replyGameShortcutsError(interaction, raw, result.error);
            }
            // an untouched list saves nothing, so it keeps following the
            // config.js defaults instead of pinning today's copy.
            const unchanged = Object.keys(current).length === Object.keys(result.shortcuts).length &&
                Object.entries(current).every(([name, id]) => result.shortcuts[name] === id);
            if (unchanged) {
                successNote = "Game shortcuts unchanged.";
            } else {
                saveOk = setServerOverrides(guildId, { gameShortcuts: result.shortcuts });
                if (saveOk) {
                    const count = Object.keys(result.shortcuts).length;
                    successNote = count > 0
                        ? `Saved ${count} game shortcut${count === 1 ? "" : "s"}.`
                        : "Game shortcuts cleared.";
                }
            }
        }
    } else if (type === "userlookup") {
        // validate the selections against the options this modal actually showed.
        const snapshot = userGroupSnapshots.get(nonce);
        userGroupSnapshots.delete(nonce);
        if (!snapshot || Date.now() - snapshot.createdAt > 15 * 60 * 1000) {
            return replyError(interaction, "This form has expired. Please reopen User lookup from /panel.");
        }
        const shown = snapshot.groups;

        const selected = [];
        for (let index = 0; index < shown.length; index += MAX_CHECKBOX_OPTIONS) {
            selected.push(...interaction.fields.getCheckboxGroup(`groups${index / MAX_CHECKBOX_OPTIONS}`));
        }

        const existingHidden = getUserLookupConfig(guildId).hiddenGroups;
        saveOk = setServerOverrides(guildId, {
            excludeImplicitGroups: interaction.fields.getCheckbox("excludeImplicit"),
            // keep hidden groups that aren't listed right now.
            hiddenGroups: [
                ...existingHidden.filter(group => !shown.includes(group)),
                ...shown.filter(group => !selected.includes(group))
            ]
        });
    } else if (type === "addwiki") {
        const raw = interaction.fields.getTextInputValue("wikiJson").trim();
        const parsedResult = parseJsonFragment(raw);
        let parsed = parsedResult.value;
        if (parsedResult.error) {
            errorMessage = parsedResult.error;
        }

        if (!errorMessage) {
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                errorMessage = "The JSON must be an object of wikiKey: { ... }.";
            } else {
                // drop the example entry when it was submitted unchanged.
                if (JSON.stringify(parsed["example-wiki"]) === JSON.stringify(ADD_WIKI_TEMPLATE["example-wiki"])) {
                    delete parsed["example-wiki"];
                }
                const entries = Object.entries(parsed);
                if (entries.length === 0) {
                    errorMessage = "The example wiki was left unchanged, so nothing was added. Edit the JSON first.";
                }

                // a "default": true entry, or the checkbox, marks the default wiki.
                let requestedDefault = entries.find(([, wiki]) => wiki && wiki.default === true)?.[0] || null;

                const catalogue = getServerWikis(guildId);
                const usedPrefixes = new Set(
                    Object.values(catalogue).map(wiki => String(wiki.prefix || "").toLowerCase())
                );

                for (const [key, wiki] of entries) {
                    if (errorMessage) break;
                    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(key)) {
                        errorMessage = `Invalid wiki key \`${key}\`: use lowercase letters, numbers or dashes.`;
                        break;
                    }
                    if (WIKIS[key]) {
                        errorMessage = `\`${key}\` is a built-in preset and cannot be changed from /admin.`;
                        break;
                    }
                    if (!wiki || typeof wiki !== "object" || Array.isArray(wiki)) {
                        errorMessage = `\`${key}\` must be an object.`;
                        break;
                    }
                    if (typeof wiki.name !== "string" || !wiki.name.trim()) {
                        errorMessage = `\`${key}\` needs a name.`;
                        break;
                    }
                    const baseUrl = String(wiki.baseUrl || "").trim().replace(/\/+$/, "");
                    const apiEndpoint = String(wiki.apiEndpoint || "").trim();
                    let articlePath = normalizeArticlePath(wiki.articlePath);
                    if (![baseUrl, apiEndpoint, articlePath].every(isHttpUrl)) {
                        errorMessage = `\`${key}\`: baseUrl, apiEndpoint and articlePath must be http(s) URLs.`;
                        break;
                    }
                    const prefix = typeof wiki.prefix === "string" && wiki.prefix.trim()
                        ? wiki.prefix.trim()
                        : key;
                    if (usedPrefixes.has(prefix.toLowerCase())) {
                        errorMessage = `The prefix \`${prefix}\` is already used by another wiki in this server.`;
                        break;
                    }
                    usedPrefixes.add(prefix.toLowerCase());
                    wiki.baseUrl = baseUrl;
                    wiki.apiEndpoint = apiEndpoint;
                    wiki.articlePath = articlePath;
                    wiki.prefix = prefix;
                }

                if (!errorMessage) {
                    let added = 0;
                    const addedKeys = [];
                    for (const [key, wiki] of entries) {
                        if (!setCustomWiki(guildId, key, {
                            name: wiki.name.trim(),
                            baseUrl: wiki.baseUrl,
                            apiEndpoint: wiki.apiEndpoint,
                            articlePath: wiki.articlePath,
                            prefix: wiki.prefix,
                            ...(typeof wiki.emoji === "string" && wiki.emoji.trim() ? { emoji: wiki.emoji.trim() } : {})
                        })) {
                            saveOk = false;
                            break;
                        }
                        added++;
                        addedKeys.push(key);
                    }
                    registrationChanged = added > 0;
                    if (added > 0 && saveOk) successNote = `Added ${added} wiki${added === 1 ? "" : "s"}.`;

                    const setDefault = interaction.fields.getCheckbox("setDefault");
                    if (setDefault && !requestedDefault && addedKeys.length > 0) requestedDefault = addedKeys[0];
                    if (requestedDefault && saveOk) {
                        if (!setServerOverrides(guildId, { defaultWiki: requestedDefault })) saveOk = false;
                    }
                }
            }
        }
    } else if (type === "removewiki") {
        const keys = [...new Set(interaction.fields.getTextInputValue("wikiKey")
            .split(",")
            .map(key => key.trim().toLowerCase())
            .filter(Boolean))];

        if (keys.length === 0) {
            errorMessage = "At least one wiki key is required.";
        } else {
            const catalogue = getServerWikis(guildId);
            const alreadyRemoved = getRemovedWikiKeys(guildId);
            // accept the internal key or the wiki prefix.
            const resolvedKeys = [...new Set(keys.map(key => resolveWikiKey(guildId, key) || key))];
            const problems = [];
            for (const key of resolvedKeys) {
                if (alreadyRemoved.includes(key)) problems.push(`\`${key}\` is already removed`);
                else if (!catalogue[key]) problems.push(`\`${key}\` does not exist`);
            }

            if (problems.length > 0) {
                errorMessage = `${problems.join("\n")}\n${formatWikiKeyList(guildId)}`;
            } else {
                const removed = resolvedKeys.filter(key => removeWiki(guildId, key));
                registrationChanged = removed.length > 0;
                if (removed.length > 0) {
                    successNote = `Removed ${removed.length} wiki${removed.length === 1 ? "" : "s"}.`;
                }
            }
        }
    } else if (type === "wikiconfig") {
        const notes = [];
        const errors = [];
        const proposedCatalogue = { ...getServerWikis(guildId) };
        let newWikisResult = null;
        let removeValue = "";

        // validate all edits against the proposed final catalogue before
        // persisting anything, so an error in any field leaves config untouched.
        const addValue = interaction.fields.getTextInputValue("wikiJson").trim();
        if (addValue && addValue !== ADD_WIKI_PREFILL) {
            newWikisResult = await applyNewWikis(guildId, addValue, false, { dryRun: true });
            if (newWikisResult.error) errors.push(newWikisResult.error);
            else if (newWikisResult.addedCatalogue) {
                Object.assign(proposedCatalogue, newWikisResult.addedCatalogue);
            }
        }

        removeValue = interaction.fields.getTextInputValue("wikiKey").trim();
        if (removeValue && errors.length === 0) {
            const keys = resolveWikiKeyInCatalogue(proposedCatalogue, removeValue)
                ? [removeValue]
                : [...new Set(removeValue.split(",").map(k => k.trim()).filter(Boolean))];
            const alreadyRemoved = getRemovedWikiKeys(guildId);
            const resolvedKeys = [...new Set(keys.map(k => resolveWikiKeyInCatalogue(proposedCatalogue, k) || k))];
            const problems = [];
            for (const key of resolvedKeys) {
                if (alreadyRemoved.includes(key)) problems.push(`\`${key}\` is already removed`);
                else if (!proposedCatalogue[key]) problems.push(`\`${key}\` does not exist`);
            }
            if (problems.length > 0) {
                errors.push(`${problems.join("\n")}\n${formatWikiKeyList(guildId)}`);
            } else {
                for (const key of resolvedKeys) delete proposedCatalogue[key];
            }
        }

        const currentDefault = getDefaultWikiKey(guildId);
        const defaultKey = getOptionalStringSelectValues(interaction.fields, "defaultWiki")[0];
        let nextDefaultWiki = null;
        if (newWikisResult?.requestedDefault && (!defaultKey || defaultKey === currentDefault)) {
            if (!proposedCatalogue[newWikisResult.requestedDefault]) {
                errors.push(`Cannot set \`${newWikisResult.requestedDefault}\` as default: it is not available.`);
            } else {
                nextDefaultWiki = newWikisResult.requestedDefault;
            }
        } else if (defaultKey) {
            if (!proposedCatalogue[defaultKey]) {
                errors.push(`Cannot set \`${defaultKey}\` as default: it is not available.`);
            } else {
                nextDefaultWiki = defaultKey;
            }
        }

        const mapValue = interaction.fields.getTextInputValue("wikiMap").trim();
        const mapChanged = mapValue !== formatWikiMap(getServerWikiMap(guildId), guildId).trim();
        let validatedMap = null;
        if (mapChanged) {
            validatedMap = applyWikiMapValue(guildId, mapValue, proposedCatalogue, { dryRun: true });
            if (validatedMap.error) errors.push(validatedMap.error);
        }

        if (errors.length > 0) {
            errorMessage = errors.join("\n");
        } else {
            if (newWikisResult?.changed && newWikisResult.patch) {
                if (setServerOverrides(guildId, newWikisResult.patch)) {
                    notes.push(newWikisResult.note);
                    registrationChanged = true;
                } else {
                    errors.push("Could not save your settings. Please try again later.");
                }
            }
            if (removeValue && errors.length === 0) {
                const result = applyRemovedWikis(guildId, removeValue);
                if (result.error) errors.push(result.error);
                if (result.note) notes.push(result.note);
                if (result.changed) registrationChanged = true;
            }
            if (nextDefaultWiki && errors.length === 0) {
                if (setServerOverrides(guildId, { defaultWiki: nextDefaultWiki })) {
                    notes.push(`Default wiki set to \`${nextDefaultWiki}\`.`);
                } else {
                    errors.push("Could not save the default wiki.");
                }
            }
            if (validatedMap?.resolved !== undefined && errors.length === 0) {
                if (setWikiMap(guildId, validatedMap.resolved)) {
                    if (validatedMap.note) notes.push(validatedMap.note);
                } else {
                    errors.push("Could not save your settings. Please try again later.");
                }
            }
            if (errors.length > 0) errorMessage = errors.join("\n");
            else successNote = notes.join(" ") || "Wiki configuration saved.";
        }
    } else if (type === "export") {
        const selected = [];
        const sectionCount = getExportableSections(guildId).length;
        for (let index = 0; index * MAX_CHECKBOX_OPTIONS < sectionCount; index++) {
            const groupId = index === 0 ? "exportSections" : `exportSections${index}`;
            try {
                selected.push(...(interaction.fields.getCheckboxGroup(groupId) || []));
            } catch {
                // ignore absent group
            }
        }
        const saved = getSavedConfig(guildId);
        const filtered = {};
        for (const section of selected) {
            for (const key of EXPORT_SECTIONS[section]?.keys || []) {
                if (saved[key] !== undefined) filtered[key] = saved[key];
            }
        }
        if (Object.keys(filtered).length === 0) {
            return replyError(interaction, "Nothing selected has saved settings to export.");
        }
        const code = exportConfig(filtered);
        if (fromCommand) {
            const body = `\`\`\`\n${code}\n\`\`\``;
            const payload = body.length <= 2000
                ? { content: body, flags: MessageFlags.Ephemeral }
                : {
                    content: "The configuration code is too long for a message, so it is attached.",
                    files: [{ attachment: Buffer.from(code, "utf8"), name: "config-export.txt" }],
                    flags: MessageFlags.Ephemeral
                };
            return interaction.reply(payload).catch(error => console.warn("Failed to send the config export:", error.message));
        }
        return interaction.editReply({ components: [buildExportView(interaction.guild, code)] }).catch(() => {});
    } else if (type === "defaultwiki") {
        const key = getOptionalStringSelectValues(interaction.fields, "defaultWiki")[0];
        saveOk = Boolean(key) && setServerOverrides(guildId, { defaultWiki: key });
    } else if (type === "wikimap") {
        const parsed = parseWikiMap(interaction.fields.getTextInputValue("wikiMap"));
        if (parsed.error) {
            errorMessage = parsed.error;
        } else {
            const catalogue = getServerWikis(guildId);
            const unknown = [...new Set(Object.values(parsed.map).filter(key => !catalogue[key]))];
            if (unknown.length > 0) {
                errorMessage = `Unknown wiki key(s): ${unknown.map(key => `\`${key}\``).join(", ")}. Add them with Add wiki first.`;
            } else {
                saveOk = setWikiMap(guildId, parsed.map);
            }
        }
    } else if (type === "permissions") {
        const roles = [...(interaction.fields.getSelectedRoles("interwikiRoles", false)?.keys?.() || [])];
        // @everyone (the guild ID) or an empty selection means everyone; store
        // explicit empty lists so the decision can be exported.
        const everyone = roles.includes(String(guildId));
        saveOk = setServerOverrides(guildId, {
            interwikiRoles: everyone ? [] : roles
        });
    } else if (type === "import") {
        try {
            const imported = importConfig(interaction.fields.getTextInputValue("code"));
            saveOk = setServerOverrides(guildId, imported);
            if (saveOk) {
                registrationChanged = true;
                const count = Object.keys(imported).length;
                successNote = `Configuration imported (${count} setting${count === 1 ? "" : "s"}).`;
                // commands only register when they're enabled in the code.
                if (imported.commands === undefined) {
                    successNote += " The code had no command settings, so this server's defaults apply.";
                }
                for (const key of ["name", "bio", "pfp", "banner"]) {
                    if (key in imported) changed.push(key);
                }
            }
        } catch (error) {
            errorMessage = error.message;
        }
    } else if (type === "appearance") {
        let value = null;
        try {
            value = interaction.fields.getField("containerColor").value;
        } catch {
            // the picker was not part of this submission: treat it as cleared.
        }
        if (value === null || value === undefined) {
            saveOk = setServerOverrides(guildId, { containerColor: null });
            if (saveOk) successNote = "Container color cleared.";
        } else if (!Number.isInteger(value) || value < 0 || value > 0xFFFFFF) {
            errorMessage = "Pick a color between #000000 and #FFFFFF.";
        } else {
            saveOk = setServerOverrides(guildId, { containerColor: value });
            if (saveOk) successNote = `Container color set to #${value.toString(16).padStart(6, "0").toUpperCase()}.`;
        }
    } else {
        return;
    }

    if (errorMessage) {
        return replyError(interaction, errorMessage);
    }

    if (!saveOk) {
        return replySaveError(interaction);
    }

    if (registrationChanged || !wasConfigured) {
        const syncWarning = await syncGuildCommandsOrReport(interaction.guild);
        if (syncWarning) successNote = [successNote, syncWarning].filter(Boolean).join(" ");
    }

    let note = successNote;
    if (changed.length > 0) {
        try {
            await applyServerProfile(interaction.guild, changed);
        } catch (error) {
            console.warn("Failed to apply server profile:", error.message);
            if (type === "profile" && profileRollback && isPermissionError(error)) {
                // discord refused the change: restore the previous values, but
                // never overwrite a newer profile save from another request.
                const currentProfile = getServerProfile(guildId);
                const restore = {};
                for (const key of ["name", "bio", "pfp", "banner"]) {
                    if (profileRollback.applied[key] === undefined) continue;
                    if (String(currentProfile[key] || "") !== String(profileRollback.applied[key] || "")) continue;
                    if (String(profileRollback.previous[key] || "") === String(currentProfile[key] || "")) continue;
                    restore[key] = profileRollback.previous[key];
                }
                const rollbackOk = Object.keys(restore).length === 0 || setServerOverrides(guildId, restore);

                const attempted = [];
                if (changed.includes("name")) attempted.push("nickname");
                if (changed.includes("pfp")) attempted.push("server avatar");
                if (changed.includes("banner")) attempted.push("server banner");
                if (changed.includes("bio")) attempted.push("bio");

                const missing = await getMissingBotPermissions(interaction, [
                    PermissionFlagsBits.ChangeNickname,
                    PermissionFlagsBits.ManageNicknames
                ]);

                await refreshPanel(interaction);
                return replyError(interaction, [
                    `Discord rejected the profile update (${error.message}).`,
                    `Tried to change: ${attempted.join(", ") || "profile"}.`,
                    missing.length > 0
                        ? `The bot is missing: ${missing.map(label => `**${label}**`).join(", ")}.`
                        : "No profile permission looks missing, so Discord may be rate-limiting this change. Try again later.",
                    rollbackOk ? null : "The previous profile values could not be restored, so the saved profile may not match Discord.",
                    "Configure this action again."
                ].filter(Boolean).join("\n"));
            }
            note = `Saved, but Discord rejected the profile update: ${error.message}`;
        }
    }

    // the result is shown under the panel heading instead of replacing it.
    if (type === "profile") {
        return refreshPanel(interaction, note || "✅ Profile updated.");
    }

    return refreshPanel(interaction, note);
}

// returns true when the interaction belonged to the /admin panel.
async function handleAdminInteraction(interaction) {
    if (interaction.isChatInputCommand?.() && (interaction.commandName === "panel" || interaction.commandName === "setup")) {
        await handleAdminCommand(interaction);
        return true;
    }

    if (interaction.isModalSubmit?.() && interaction.customId.startsWith(MODAL_PREFIX)) {
        await handleAdminModal(interaction);
        return true;
    }

    if (interaction.isButton?.() && interaction.customId.startsWith(EDIT_PREFIX)) {
        if (!hasAdminAccess(interaction)) {
            await interaction.reply({ content: "You are not allowed to configure this bot.", flags: MessageFlags.Ephemeral }).catch(() => { });
            return true;
        }
        const type = interaction.customId.slice(EDIT_PREFIX.length);
        // refresh the group list in the background; the modal opens with the
        // cached or fallback options so it never misses the response deadline.
        if (type === "userlookup") loadUserGroups(interaction.guildId).catch(() => {});
        const modal = buildModal(type, interaction.guild);
        if (modal) await interaction.showModal(modal).catch(err => console.warn("Failed to show admin modal:", err.message));
        return true;
    }

    if (interaction.isButton?.() && interaction.customId === EXPORT_ID) {
        if (!hasAdminAccess(interaction)) return true;
        if (getExportableSections(interaction.guildId).length === 0) {
            await interaction.deferUpdate().catch(() => { });
            await refreshPanel(interaction, "Nothing to export yet: change a setting first.");
            return true;
        }
        const modal = buildModal("export", interaction.guild);
        if (modal) {
            await interaction.showModal(modal).catch(error =>
                console.warn("Failed to show the export modal:", error.message)
            );
        }
        return true;
    }

    if (interaction.isButton?.() && interaction.customId === BACK_ID) {
        if (!hasAdminAccess(interaction)) return true;
        await interaction.deferUpdate().catch(() => { });
        await refreshPanel(interaction);
        return true;
    }

    if (interaction.isButton?.() && interaction.customId === RESET_ID) {
        if (!hasAdminAccess(interaction)) return true;
        // keep the panel, then ask for confirmation in an ephemeral follow-up.
        await interaction.deferUpdate().catch(() => { });
        return interaction.followUp({
            components: [buildResetConfirm(interaction.guildId)],
            flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
        }).then(() => true).catch(() => true);
    }

    if (interaction.isButton?.() && interaction.customId === `${RESET_ID}:cancel`) {
        if (!hasAdminAccess(interaction)) return true;
        return interaction.update(buildNoticePayload("Reset cancelled.", interaction.guildId)).then(() => true).catch(() => true);
    }

    if (interaction.isButton?.() && interaction.customId === `${RESET_ID}:confirm`) {
        if (!hasAdminAccess(interaction)) return true;
        // acknowledge this interaction before the remote calls.
        await interaction.deferUpdate().catch(() => { });
        const reset = resetServerOverrides(interaction.guildId);
        if (!reset?.committed) {
            return interaction.followUp({ content: "Could not save your settings. Please try again later.", flags: MessageFlags.Ephemeral }).then(() => true).catch(() => true);
        }
        const notes = ["Reset to config.js defaults."];
        if (!reset.durable) {
            notes.push("⚠️ The reset was saved, but the archive cleanup or backup failed; an older backup may restore the previous settings.");
        }
        const syncWarning = await syncGuildCommandsOrReport(interaction.guild);
        if (syncWarning) notes.push(syncWarning);
        try {
            await applyServerProfile(interaction.guild, ["name", "bio", "pfp", "banner"]);
        } catch (error) {
            console.warn("Failed to apply server profile:", error.message);
            notes.push(`Could not apply the default profile: ${error.message}`);
        }
        // replace the confirmation with the panel built from the reset values.
        return interaction.editReply(buildPanelPayload(interaction.guild, { note: notes.join(" ") })).then(() => true).catch(() => true);
    }

    if (interaction.isStringSelectMenu?.() && [CONFIG_SELECT, MISC_SELECT].includes(interaction.customId)) {
        if (!hasAdminAccess(interaction)) return true;
        const type = interaction.values[0];
        if (!type) {
            // nothing selected: still acknowledge so discord doesn't time out.
            await interaction.deferUpdate().catch(() => {});
            return true;
        }
        // the group list comes from the wiki, but a cold lookup must never delay
        // the modal: fall back to cached/default options after a short wait.
        if (type === "userlookup") {
            await Promise.race([
                loadUserGroups(interaction.guildId),
                new Promise(resolve => {
                    const timer = setTimeout(resolve, 1500);
                    timer.unref?.();
                })
            ]);
        }
        const modal = buildModal(type, interaction.guild);
        if (modal) {
            await interaction.showModal(modal).catch(error =>
                console.warn("Failed to show admin modal:", error.message)
            );
        }
        return true;
    }

    return false;
}

module.exports = {
    handleAdminInteraction,
    buildPanel,
    buildModal,
    parseGameShortcuts,
    replyGameShortcutsError,
    resolveDeletionChannelSelection,
    foldLegacyTrackerRoutes,
    formatTrackerAspect,
    mergeAspectChannels,
    trackerUnionEntries,
    trackerUniversesEdited,
    eventChannelsUnchanged
};
