// Panel rendering: the panel view, its utility rows and the refresh helper.
const { getAvailableCommands, getAvailableFeatures } = require("./shared.js");
const { EDIT_PREFIX, RESET_ID, EXPORT_ID, BACK_ID, CONFIG_SELECT, MISC_SELECT } = require("./ids.js");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, StringSelectMenuBuilder, TextDisplayBuilder } = require("discord.js");

const { ADMIN_PANEL_NOTICE } = require("../../config.js");
const { getServerCommandEnabled, getServerFeature, getEnabledWikiKeys, getDefaultWikiKey, getServerProfile, getServerWikis, getServerWikiMap, isServerConfigured } = require("../../functions/serverConfig.js");
const { newContainer } = require("../../functions/container.js");

const { getVersion } = require("../version.js");

function buildPanel(guild, note = null) {
    const savedProfile = getServerProfile(guild.id);
    const member = guild.members?.me;
    // fall back to what discord already has when the data file lost it.
    const profile = {
        ...savedProfile,
        name: savedProfile.name || member?.nickname || "",
        pfp: savedProfile.pfp || member?.avatarURL?.({ size: 256 }) || "",
        banner: savedProfile.banner || member?.bannerURL?.({ size: 1024 }) || ""
    };
    const enabledWikis = getEnabledWikiKeys(guild.id);
    const defaultWiki = getDefaultWikiKey(guild.id);
    const catalogue = getServerWikis(guild.id);
    const wikiMap = getServerWikiMap(guild.id);
    const wikiMapCount = Object.keys(wikiMap).length;

    const enabledCommandCount = getAvailableCommands(guild.id)
        .filter(name => getServerCommandEnabled(guild.id, name))
        .length;
    const enabledFeatureCount = getAvailableFeatures(guild.id)
        .filter(name => getServerFeature(guild.id, name))
        .length;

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

    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        [
            `- **Nickname:** ${profile.name || "*not set*"}`,
            `- **Bio:** ${profile.bio || "*not set*"}`
        ].join("\n")
    ));

    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        [
            `- **Default wiki:** ${defaultWiki ? catalogue[defaultWiki]?.name : "*channel mapping / global default*"}`,
            `- **Enabled wikis:** ${enabledWikis.map(key => catalogue[key]?.name).join(", ") || "*none*"}`,
            `- **Wiki map:** ${wikiMapCount} ${wikiMapCount === 1 ? "channel" : "channels"}`
        ].join("\n")
    ));

    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `**Features:** ${enabledFeatureCount} enabled`
    ));

    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `**Commands:** ${enabledCommandCount} enabled`
    ));

    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}profile`).setLabel("Profile").setEmoji("👤").setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}wikiconfig`).setLabel("Wiki configuration").setEmoji("🗺️").setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}features`).setLabel("Customise features").setEmoji("🧩").setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}commands`).setLabel("Commands").setEmoji("⌨️").setStyle(ButtonStyle.Secondary)
        )
    );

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
    const miscOptions = [
        { label: "Permissions", value: "permissions", description: "Configure permissions for specific actions", emoji: "🔐" },
        { label: "User lookup", value: "userlookup", description: "Configure user profile settings", emoji: "🔎" },
        { label: "Heatmaps", value: "heatmap", description: "Configure contribution heatmaps", emoji: "🟩" },
        { label: "Appearance", value: "appearance", description: "Set the accent color of the bot's cards", emoji: "🎨" }
    ];
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(MISC_SELECT)
                .setPlaceholder("Miscellaneous bot settings...")
                .setMinValues(1)
                .setMaxValues(1)
                .setRequired(false)
                .addOptions(miscOptions.map(option => ({
                    label: option.label.slice(0, 100),
                    value: option.value,
                    description: option.description.slice(0, 100),
                    emoji: { name: option.emoji }
                })))
        )
    );

    return container;
}

function buildPanelPayload(guild, { ephemeral = true, note = null, notice = ADMIN_PANEL_NOTICE } = {}) {
    const noticeText = typeof notice === "string" ? notice.trim() : "";
    const components = buildPanelComponents(guild, note);
    if (noticeText) {
        const noticeContainer = newContainer(guild.id);
        noticeContainer.addTextDisplayComponents(new TextDisplayBuilder().setContent(noticeText));
        components.splice(1, 0, noticeContainer);
    }

    return {
        components,
        flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0)
    };
}

// the reset/import/export row always comes last, outside the container.
function buildUtilityRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(RESET_ID).setLabel("Reset to config.js").setEmoji("↩️").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`${EDIT_PREFIX}import`).setLabel("Import config").setEmoji("📥").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(EXPORT_ID).setLabel("Export config").setEmoji("📤").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setLabel("Need help?").setStyle(ButtonStyle.Link).setURL("https://4wiki.github.io/docs").setEmoji("📰")
    );
}

// the panel container plus a version line after it.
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

module.exports = {
    buildPanel,
    buildPanelPayload,
    buildExportView,
    refreshPanel
};
