const { LabelBuilder, StringSelectMenuBuilder, TextDisplayBuilder } = require("discord.js");
const { registerPanelModal } = require("../../bot/panel/registry.js");
const { checkboxGroup, textInput } = require("../../bot/panel/fields.js");
const { getHeatmapConfig, PERIODS } = require("./config.js");

const PERIOD_LABELS = {
    "30d": "30 days",
    "90d": "90 days",
    "6m": "6 months",
    "1y": "1 year",
    all: "All time"
};

registerPanelModal("heatmap", (guild, { modal }) => {
    const config = getHeatmapConfig(guild.id);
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
            "User lookup is always on: anyone allowed to use /editcount can view the selected wiki username's heatmap."
        ))
        .addLabelComponents(
        new LabelBuilder().setLabel("Heatmap options").setDescription("Settings apply only to this server.").setCheckboxGroupComponent(
            checkboxGroup({
                id: "heatmapFlags",
                options: [
                    { label: "Enable heatmaps", value: "enabled", default: config.enabled },
                    { label: "Cross-wiki support", value: "crossWiki", default: config.crossWikiSupport },
                    { label: "Allow namespace filtering", value: "namespaceFiltering", default: config.namespaceFiltering },
                    { label: "Follow bot profile picture accent", value: "avatarAccent", default: config.followProfilePictureAccent }
                ]
            })
        ),
        new LabelBuilder().setLabel("Default period").setStringSelectMenuComponent(periodSelect),
        new LabelBuilder().setLabel("Maximum history (100-20,000 revisions)").setTextInputComponent(
            textInput({ id: "heatmapMaxHistory", value: String(config.maxHistory), required: true })
        )
    );
    return modal;
});

module.exports = { PERIOD_LABELS };
