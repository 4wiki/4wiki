const { CheckboxBuilder, LabelBuilder, MessageFlags, ModalBuilder, TextInputStyle } = require("discord.js");

const { ADMIN_PANEL_NOTICE } = require("../config.js");
const { resetServerOverrides, getServerProfile, applyServerProfile, getContainerColor } = require("../functions/serverConfig.js");

const { registerPanelModal, getPanelModal } = require("./panel/registry.js");
const { EDIT_PREFIX, MODAL_PREFIX, RESET_ID, EXPORT_ID, BACK_ID, CONFIG_SELECT, MISC_SELECT, createModalId } = require("./panel/ids.js");
const { formatGameShortcuts, formatWikiMap, formatWikiCatalogue, parseGameShortcuts, foldLegacyTrackerRoutes, getTrackerDisplayDistribution, trackerUnionEntries, formatTrackerAspect } = require("./panel/parsers.js");
const { textInput, fileUpload } = require("./panel/fields.js");
const { getModalCommands, getAvailableFeatures, hasAdminAccess, getEventChannelDistribution, formatEventAdvanced, getExportableSections, exportGroupId, loadUserGroups, getUserGroupOptions, minutesValue, getAspectChannels, mergeAspectChannels, trackerUniversesEdited, eventChannelsUnchanged, isSelectableDeletionChannel, resolveDeletionChannelSelection, PLACEHOLDER_WIKI_MAP, DELETION_CHANNEL_TYPES, FEATURE_LABELS, FEATURE_DESCRIPTIONS, userGroupSnapshots, SPEEDRUN_GAMES } = require("./panel/shared.js");
const { buildPanel, buildPanelPayload, refreshPanel } = require("./panel/render.js");
const { replyGameShortcutsError, syncGuildCommandsOrReport, buildNoticePayload, buildResetConfirm, handleAdminModal } = require("./panel/handlers.js");
// registers every feature-owned modal editor.
require("./panel/register.js");

async function handleAdminCommand(interaction) {
    if (!interaction.inGuild()) {
        return interaction.reply({
            content: "This command can only be used in a server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }
    // either Manage Server or the ADMIN_USER_IDS allowlist grants access.
    if (!hasAdminAccess(interaction)) {
        return interaction.reply({
            content: "You do not have permission to use this command.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }

    try {
        const reply = await interaction.reply(buildPanelPayload(interaction.guild));
        const notice = typeof ADMIN_PANEL_NOTICE === "string" ? ADMIN_PANEL_NOTICE.trim() : "";
        if (notice) {
            await interaction.followUp({
                content: notice,
                flags: MessageFlags.Ephemeral
            }).catch(error => console.warn("Failed to send admin panel notice:", error.message));
        }
        return reply;
    } catch (error) {
        console.error("Failed to open the admin panel:", error);
        return interaction.reply({
            content: "Could not open the admin panel. Please try again later.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }
}

// the panel's own editors: server profile and appearance.
registerPanelModal("profile", (guild, { modal }) => {
    const profile = getServerProfile(guild.id);
    const member = guild.members?.me;
    // same fallback as the panel: show what discord already has.
    const nickname = profile.name || member?.nickname || "";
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
    return modal;
});

registerPanelModal("appearance", (guild, { modalId }) => {
    // discord.js 14 has no color picker builder yet, so the modal is sent as
    // raw api data (showModal accepts it). type 28 = color picker,
    // type 18 = label; the picker is optional so it can be cleared.
    const color = getContainerColor(guild.id);
    const picker = {
        type: 28,
        custom_id: "containerColor",
        required: false
    };
    if (color !== null) picker.default = color;
    return {
        custom_id: modalId,
        title: "Appearance",
        components: [{
            type: 18,
            label: "Accent color for all container cards",
            description: "Optional. Leave it empty for no color.",
            component: picker
        }]
    };
});

// the toolkit every modal module receives. the domain helpers stay here
// because the modal submit handlers below use the same ones.
const MODAL_TOOLS = {
    getModalCommands,
    getAvailableFeatures,
    FEATURE_LABELS,
    FEATURE_DESCRIPTIONS,
    SPEEDRUN_GAMES,
    minutesValue,
    formatWikiMap,
    PLACEHOLDER_WIKI_MAP,
    formatWikiCatalogue,
    formatEventAdvanced,
    getEventChannelDistribution,
    formatTrackerAspect,
    getTrackerDisplayDistribution,
    getAspectChannels,
    DELETION_CHANNEL_TYPES,
    isSelectableDeletionChannel,
    getUserGroupOptions,
    userGroupSnapshots,
    getExportableSections,
    exportGroupId,
    formatGameShortcuts
};

// builds the modal registered for `type`, if any.
function buildModal(type, guild, { origin = "component" } = {}) {
    const build = getPanelModal(type);
    if (!build) return null;
    const modalId = createModalId(type, guild.id, origin);
    const modal = new ModalBuilder().setCustomId(modalId);
    return build(guild, { ...MODAL_TOOLS, modal, modalId, origin });
}

// works both before and after an interaction has been acknowledged.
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
