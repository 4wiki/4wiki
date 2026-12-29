const crypto = require("crypto");
const {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ColorPickerBuilder,
    ContainerBuilder,
    escapeMarkdown,
    LabelBuilder,
    MessageFlags,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    StringSelectMenuBuilder,
    TextDisplayBuilder
} = require("discord.js");
const { registerPanelModal } = require("../bot/panel/registry.js");
const { checkboxGroup, textInput } = require("../bot/panel/fields.js");
const { getHeatmapConfig, PERIODS } = require("./utils/heatmap/config.js");
const { getHeatmapData } = require("./utils/heatmap/service.js");
const { getGridRange, PERIODS: PERIOD_DETAILS } = require("./utils/heatmap/processContributions.js");
const { renderHeatmapPng } = require("./utils/heatmap/renderHeatmap.js");
const { getWikiLogoImage } = require("./wikiStats.js");
const { getProfilePictureAccent } = require("../bot/avatarAccent.js");
const { getServerWiki, isWikiEnabled } = require("./serverConfig.js");
const { editInlineCard, isInlineCardPublicationCurrent } = require("./inlineCardPublication.js");

const SESSION_TTL_MS = 20 * 60 * 1000;
const MAX_SESSIONS = 500;
const MAX_ACTIVE_HEATMAP_BUILDS = 4;
const sessions = new Map();
let activeHeatmapBuilds = 0;
const PERIOD_LABELS = {
    "30d": "30 days",
    "90d": "90 days",
    "6m": "6 months",
    "1y": "1 year",
    all: "All time"
};
const DEFAULT_ACCENT = "#2da44e";

function pruneSessions(now = Date.now()) {
    for (const [token, session] of sessions) {
        if (now >= session.expiresAt) sessions.delete(token);
    }
    while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
}

function createHeatmapSession({ guildId, wikiKey, wikiConfig = null, username, config, backContainer = null, publication = null }) {
    pruneSessions();
    const token = crypto.randomBytes(6).toString("hex");
    const resolvedWikiConfig = wikiConfig || (wikiKey ? getServerWiki(guildId, wikiKey) : null);
    sessions.set(token, {
        guildId: String(guildId || ""),
        wikiKey: String(wikiKey || ""),
        wikiConfig: resolvedWikiConfig,
        wikiIdentity: String(resolvedWikiConfig?.apiEndpoint || ""),
        username: String(username || ""),
        period: config.defaultPeriod,
        namespaceIds: [],
        namespacePage: 0,
        pageNamespaceIds: [],
        backContainer,
        messageId: null,
        expiresAt: Date.now() + SESSION_TTL_MS,
        busy: false,
        publication
    });
    return token;
}

function setHeatmapBackContainer(token, container) {
    const session = sessions.get(token);
    if (session) session.backContainer = container;
}

function canUseHeatmapOnWiki(guildId, _wikiKey, config = getHeatmapConfig(guildId)) {
    return config.enabled;
}

function getNamespaceName(namespaces, namespaceId) {
    return namespaces.find(namespace => namespace.id === Number(namespaceId))?.name ||
        (Number(namespaceId) === 0 ? "Main" : `Namespace ${namespaceId}`);
}

function getSelectedNamespaceNames(session, namespaces) {
    return session.namespaceIds.map(namespaceId => getNamespaceName(namespaces, namespaceId));
}

function updateNamespaceSelection(session, values) {
    const selectedValues = Array.isArray(values) ? values.map(String) : [];
    const pageIds = session.pageNamespaceIds.map(String);
    const allowed = new Set([...pageIds, "next", "previous"]);
    if (selectedValues.some(value => !allowed.has(value))) return false;

    const selected = new Set(session.namespaceIds);
    for (const namespaceId of session.pageNamespaceIds) selected.delete(namespaceId);
    for (const value of selectedValues) {
        if (pageIds.includes(value)) selected.add(Number(value));
    }
    session.namespaceIds = [...selected].sort((left, right) => left - right);

    if (selectedValues.includes("next")) session.namespacePage++;
    else if (selectedValues.includes("previous")) session.namespacePage = Math.max(0, session.namespacePage - 1);
    return true;
}

function buildHeatmapContainer(session, data, guildId, config, accentColor) {
    const container = new ContainerBuilder();
    const selectedNamespaceNames = getSelectedNamespaceNames(session, data.namespaces);
    const namespaceLabel = selectedNamespaceNames.length
        ? selectedNamespaceNames.join(", ")
        : "All namespaces";
    const cappedNote = data.truncated
        ? data.truncationReason === "history"
            ? `\n-# History capped at ${data.maxHistory.toLocaleString("en-US")} edits.`
            : data.truncationReason === "render_span"
                ? "\n-# All-time display is limited to 100 years; earlier activity may be omitted."
                : "\n-# Some older activity may be missing because history retrieval was limited."
        : "";
    const wikiLabel = escapeMarkdown(data.wikiName || "Wiki");
    const wikiLink = data.wikiUrl ? `[${wikiLabel}](${data.wikiUrl})` : wikiLabel;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `## Contribution heatmap: ${escapeMarkdown(data.username)}\n` +
        `-# ${wikiLink} · ${PERIOD_LABELS[session.period]} · ${namespaceLabel}\n` +
        `**${data.stats.total.toLocaleString("en-US")} edits** · ${data.stats.activeDays.toLocaleString("en-US")} active days · ` +
        `${data.stats.averagePerActiveDay.toFixed(1)} average per active day${cappedNote}`
    ));
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder()
            .setURL("attachment://contribution-heatmap.png")
            .setDescription(`Contribution heatmap for ${data.username}`)
    ));

    const periodRow = new ActionRowBuilder().addComponents(
        ...PERIODS.map(period => new ButtonBuilder()
            .setCustomId(`heatmap:period:${session.token}:${period}`)
            .setLabel(PERIOD_LABELS[period])
            .setStyle(session.period === period ? ButtonStyle.Primary : ButtonStyle.Secondary))
    );
    container.addActionRowComponents(periodRow);

    if (config.namespaceFiltering && data.namespaces.length > 0) {
        const pageSize = 23;
        const pageCount = Math.max(1, Math.ceil(data.namespaces.length / pageSize));
        session.namespacePage = Math.min(session.namespacePage, pageCount - 1);
        const visibleNamespaces = data.namespaces.slice(session.namespacePage * pageSize, (session.namespacePage + 1) * pageSize);
        session.pageNamespaceIds = visibleNamespaces.map(namespace => namespace.id);
        const selectedNamespaceIds = new Set(session.namespaceIds);
        const options = [];
        for (const namespace of visibleNamespaces) {
            const label = namespace.name || (namespace.id === 0 ? "Main" : `Namespace ${namespace.id}`);
            options.push({
                label: `${namespace.id}: ${label}`.slice(0, 100),
                value: String(namespace.id),
                default: selectedNamespaceIds.has(namespace.id)
            });
        }
        if (session.namespacePage > 0) options.push({ label: "Previous namespaces", value: "previous" });
        if (session.namespacePage < pageCount - 1) options.push({ label: "More namespaces", value: "next" });
        container.addActionRowComponents(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`heatmap:namespace:${session.token}`)
                .setPlaceholder("All namespaces · select to filter")
                .setMinValues(0)
                .setMaxValues(options.length)
                .addOptions(options)
        ));
    }

    if (session.backContainer) {
        container.addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`heatmap:back:${session.token}`)
                .setLabel("Back to edit count")
                .setStyle(ButtonStyle.Secondary)
        ));
    }
    const gridRange = getGridRange(data.stats, session.period, data.period.end);
    return {
        container,
        imageOptions: {
            wikiName: data.wikiName || "Wiki",
            username: data.username,
            periodLabel: PERIOD_LABELS[session.period],
            namespaceLabel: selectedNamespaceNames.length ? selectedNamespaceNames.join(", ") : null,
            stats: data.stats,
            ...gridRange,
            theme: "dark",
            accentColor: accentColor || DEFAULT_ACCENT,
            backgroundColor: config.backgroundColor || (config.followProfilePictureAccent ? null : "#0a0a0c"),
            truncated: data.truncated,
            truncationReason: data.truncationReason,
            maxHistory: data.maxHistory,
            logoBuffer: data.logoBuffer
        }
    };
}

async function buildHeatmapPayload(session, wikiConfig, guild, config) {
    if (activeHeatmapBuilds >= MAX_ACTIVE_HEATMAP_BUILDS) {
        const error = new Error("Too many heatmaps are currently being prepared.");
        error.code = "HEATMAP_RETRIEVAL_BUSY";
        throw error;
    }
    activeHeatmapBuilds++;
    try {
        const [dataResult, logoResult] = await Promise.allSettled([
            getHeatmapData(wikiConfig, session.username, {
                period: session.period,
                namespaceIds: session.namespaceIds,
                maxHistory: config.maxHistory,
                guildId: session.guildId
            }),
            getWikiLogoImage(wikiConfig).catch(error => {
                console.warn("Could not load wiki logo for heatmap:", error.message);
                return null;
            })
        ]);
        if (dataResult.status === "rejected") throw dataResult.reason;
        const data = dataResult.value;
        const logoBuffer = logoResult.status === "fulfilled" ? logoResult.value : null;
        data.wikiName = wikiConfig.name;
        data.wikiUrl = wikiConfig.articlePath;
        data.logoBuffer = logoBuffer;
        let accentColor = null;
        if (config.followProfilePictureAccent) {
            accentColor = await getProfilePictureAccent(guild);
        }
        const { container, imageOptions } = buildHeatmapContainer(session, data, session.guildId, config, accentColor);
        const { png } = await renderHeatmapPng(imageOptions);
        return {
            components: [container],
            files: [new AttachmentBuilder(png, { name: "contribution-heatmap.png" })],
            attachments: [],
            allowedMentions: { parse: [] }
        };
    } finally {
        activeHeatmapBuilds--;
    }
}

function makeErrorMessage(error) {
    if (error?.code === "USER_NOT_FOUND") return "That wiki username was not found.";
    if (error?.code === "HEATMAP_RETRIEVAL_BUSY") return "Heatmaps are busy right now. Please try again shortly.";
    if (error?.code === "HEATMAP_RETRIEVAL_BUDGET") {
        return "Heatmap retrieval exceeded its work limit before it could finish. Try a shorter period or fewer namespaces.";
    }
    if (/^invalid(?:user|username)$/i.test(String(error?.code || ""))) return "That wiki username is invalid.";
    if (["maxlag", "ratelimited"].includes(String(error?.code || "").toLowerCase())) {
        return "The wiki is busy or rate-limiting requests. Please try again in a moment.";
    }
    if (/HTTP 429/i.test(String(error?.message))) return "The wiki is rate-limiting requests. Please try again shortly.";
    if (/abort|timeout|timed out/i.test(String(error?.message))) return "The wiki did not respond in time. Please try again.";
    if (/invalid contribution response|malformed contribution data/i.test(String(error?.message))) {
        return "The wiki returned incomplete contribution data. Please try again later.";
    }
    return "Could not load this contribution heatmap. Check that the wiki is available and try again.";
}

function readToken(customId) {
    const match = String(customId || "").match(/^heatmap:(open|period|namespace|back):([a-f0-9]{12})(?::([a-z0-9]+))?$/i);
    return match ? { action: match[1].toLowerCase(), token: match[2], value: match[3] || null } : null;
}

async function handleHeatmapInteraction(interaction) {
    const parsed = readToken(interaction.customId);
    if (!parsed) return false;
    pruneSessions();
    const session = sessions.get(parsed.token);
    if (!session || session.guildId !== String(interaction.guildId || "") ||
        (session.messageId && session.messageId !== interaction.message?.id)) {
        await interaction.reply({
            content: "This heatmap control has expired. Run `/heatmap` or `/editcount` again to open a fresh one.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
        return true;
    }
    if (!isInlineCardPublicationCurrent(session.publication)) {
        await interaction.reply({
            content: "This heatmap control is out of date. Use the controls on the current card.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
        return true;
    }

    const config = getHeatmapConfig(interaction.guildId);
    const wikiKey = session.wikiKey || null;
    if (!canUseHeatmapOnWiki(interaction.guildId, wikiKey, config) ||
        (wikiKey && !isWikiEnabled(interaction.guildId, wikiKey))) {
        await interaction.reply({
            content: "Heatmaps are disabled for this server or wiki.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
        return true;
    }
    const currentWikiConfig = wikiKey ? getServerWiki(interaction.guildId, wikiKey) : session.wikiConfig;
    if (wikiKey && currentWikiConfig?.apiEndpoint !== session.wikiIdentity) {
        await interaction.reply({
            content: "This heatmap control is out of date because the wiki configuration changed. Run `/heatmap` or `/editcount` again.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
        return true;
    }
    const wikiConfig = currentWikiConfig;
    if (!wikiConfig) {
        await interaction.reply({ content: "That wiki is no longer available in this server.", flags: MessageFlags.Ephemeral }).catch(() => {});
        return true;
    }

    if (parsed.action === "back") {
        if (!session.backContainer) return true;
        if (session.busy) {
            await interaction.reply({ content: "This heatmap is already updating.", flags: MessageFlags.Ephemeral }).catch(() => {});
            return true;
        }
        session.busy = true;
        try {
            const acknowledged = await interaction.deferUpdate().then(() => true, () => false);
            if (!acknowledged) return true;
            const finalWikiConfig = wikiKey ? getServerWiki(interaction.guildId, wikiKey) : session.wikiConfig;
            if (wikiKey && finalWikiConfig?.apiEndpoint !== session.wikiIdentity) {
                await interaction.followUp({
                    content: "This heatmap control is out of date because the wiki configuration changed. Run `/heatmap` or `/editcount` again.",
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
                return true;
            }
            const result = await editInlineCard(session.messageId, session.publication, () => interaction.editReply({
                content: "",
                components: [session.backContainer],
                attachments: [],
                allowedMentions: { parse: [] }
            }));
            if (!result.published) {
                await interaction.followUp({
                    content: "This heatmap control is out of date. Use the controls on the current card.",
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
            }
        } catch (error) {
            console.warn("Could not return to the edit-count view:", error.message);
        } finally {
            session.busy = false;
        }
        return true;
    }
    if (session.busy) {
        await interaction.reply({ content: "This heatmap is already updating.", flags: MessageFlags.Ephemeral }).catch(() => {});
        return true;
    }
    const stagedSession = {
        ...session,
        namespaceIds: [...session.namespaceIds],
        pageNamespaceIds: [...session.pageNamespaceIds]
    };
    if (parsed.action === "period") {
        if (!PERIODS.includes(parsed.value)) {
            await interaction.reply({ content: "That heatmap period is not supported.", flags: MessageFlags.Ephemeral }).catch(() => {});
            return true;
        }
        stagedSession.period = parsed.value;
    } else if (parsed.action === "namespace") {
        if (!config.namespaceFiltering) {
            await interaction.reply({ content: "Namespace filtering is disabled for this server.", flags: MessageFlags.Ephemeral }).catch(() => {});
            return true;
        }
        if (!updateNamespaceSelection(stagedSession, interaction.values)) {
            await interaction.reply({ content: "That namespace selection is invalid.", flags: MessageFlags.Ephemeral }).catch(() => {});
            return true;
        }
    }

    session.busy = true;
    const acknowledged = await interaction.deferUpdate().then(() => true, () => false);
    if (!acknowledged) {
        session.busy = false;
        return true;
    }
    try {
        const payload = await buildHeatmapPayload(stagedSession, wikiConfig, interaction.guild, config);
        const currentConfig = getHeatmapConfig(interaction.guildId);
        if (!canUseHeatmapOnWiki(interaction.guildId, wikiKey, currentConfig) ||
            (wikiKey && !isWikiEnabled(interaction.guildId, wikiKey))) {
            await interaction.followUp({
                content: "Heatmaps are disabled for this server or wiki.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
            return true;
        }
        const finalWikiConfig = wikiKey ? getServerWiki(interaction.guildId, wikiKey) : session.wikiConfig;
        if (wikiKey && finalWikiConfig?.apiEndpoint !== session.wikiIdentity) {
            await interaction.followUp({
                content: "This heatmap control is out of date because the wiki configuration changed. Run `/heatmap` or `/editcount` again.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
            return true;
        }
        const result = await editInlineCard(session.messageId, session.publication, () => interaction.editReply(payload));
        if (result.published) {
            session.period = stagedSession.period;
            session.namespaceIds = stagedSession.namespaceIds;
            session.namespacePage = stagedSession.namespacePage;
            session.pageNamespaceIds = stagedSession.pageNamespaceIds;
        } else {
            await interaction.followUp({
                content: "This heatmap control is out of date. Use the controls on the current card.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }
    } catch (error) {
        console.warn("Failed to update contribution heatmap:", error.message);
        await interaction.followUp({
            content: makeErrorMessage(error),
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    } finally {
        session.busy = false;
    }
    return true;
}

async function showHeatmapDirect(interaction, { wikiConfig, wikiKey, username, config, backContainer = null, publication = null }) {
    if (!canUseHeatmapOnWiki(interaction.guildId, wikiKey, config)) {
        throw new Error("Heatmaps are not enabled for this wiki in this server.");
    }
    const token = createHeatmapSession({
        guildId: interaction.guildId,
        wikiKey,
        wikiConfig,
        username,
        config,
        backContainer,
        publication
    });
    const session = sessions.get(token);
    session.token = token;
    const payload = await buildHeatmapPayload(session, wikiConfig, interaction.guild, config);
    return { ...payload, flags: MessageFlags.IsComponentsV2, token };
}

function createEditCountHeatmapButton(guildId, wikiKey, username, config, backContainer = null, wikiConfig = null, publication = null) {
    if (!canUseHeatmapOnWiki(guildId, wikiKey, config)) return null;
    const token = createHeatmapSession({ guildId, wikiKey, wikiConfig, username, config, backContainer, publication });
    const session = sessions.get(token);
    session.token = token;
    return { customId: `heatmap:open:${token}`, token };
}

function attachEditCountBackView(token, container) {
    setHeatmapBackContainer(token, container);
}

function setHeatmapMessageId(token, messageId) {
    const session = sessions.get(token);
    if (session) session.messageId = String(messageId || "");
}

function getPeriodSummary(period) {
    return PERIOD_DETAILS[period]?.label || period;
}

registerPanelModal("heatmap", (guild, { modal }) => {
    const config = getHeatmapConfig(guild.id);
    const colorPicker = new ColorPickerBuilder()
        .setCustomId("heatmapBackground")
        .setRequired(false);
    if (config.backgroundColor) {
        colorPicker.setDefaultColor(Number.parseInt(config.backgroundColor.slice(1), 16));
    }
    const periodSelect = new StringSelectMenuBuilder()
        .setCustomId("heatmapPeriod")
        .setPlaceholder("Choose a default period")
        .setRequired(true)
        .addOptions(PERIODS.map(value => ({
            label: PERIOD_LABELS[value],
            value,
            default: value === config.defaultPeriod
        })));
    modal.setTitle("Contribution heatmaps")
        .addComponents(new TextDisplayBuilder().setContent(
            "Use /heatmap to view a contribution heatmap. /editcount also shows a heatmap button when EditCountNeue is enabled on the selected wiki."
        ))
        .addLabelComponents(
            new LabelBuilder().setLabel("Heatmap options").setDescription("Settings apply only to this server.").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "heatmapFlags",
                    options: [
                        {
                            label: "Allow namespace filtering",
                            value: "namespaceFiltering",
                            default: config.namespaceFiltering,
                            description: "Show a selector to filter by one or more namespaces."
                        },
                        {
                            label: "Follow bot profile picture accent",
                            value: "avatarAccent",
                            default: config.followProfilePictureAccent,
                            description: "Tint the cells and automatic background from the server avatar."
                        },
                    ]
                })
            ),
            new LabelBuilder().setLabel("Default period").setStringSelectMenuComponent(periodSelect),
            new LabelBuilder().setLabel("Background color")
                .setDescription("Leave empty for #0a0a0c; enable profile picture accent for a matching background.")
                .setColorPickerComponent(colorPicker),
            new LabelBuilder().setLabel("Maximum history (100-20,000 edits)").setTextInputComponent(
                textInput({ id: "heatmapMaxHistory", value: String(config.maxHistory), required: true })
            )
        );
    return modal;
});

module.exports = {
    PERIOD_LABELS,
    getHeatmapConfig,
    createEditCountHeatmapButton,
    attachEditCountBackView,
    setHeatmapMessageId,
    showHeatmapDirect,
    handleHeatmapInteraction,
    canUseHeatmapOnWiki,
    makeErrorMessage,
    getPeriodSummary,
    buildHeatmapContainer,
    updateNamespaceSelection,
    SESSION_TTL_MS,
    MAX_SESSIONS,
    MAX_ACTIVE_HEATMAP_BUILDS
};
