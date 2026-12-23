const {
    LabelBuilder,
    RoleSelectMenuBuilder,
    StringSelectMenuBuilder,
    TextDisplayBuilder,
    TextInputStyle
} = require("discord.js");
const { registerPanelModal } = require("./registry.js");
const { textInput } = require("./fields.js");
const {
    getEnabledWikiKeys,
    getServerWikis,
    getDefaultWikiKey,
    getServerWikiMap,
    getInterwikiRoles
} = require("../../functions/serverConfig.js");

// the wiki catalogue editor and interwiki permissions belong to the server
// configuration they change.
registerPanelModal("wikiconfig", (guild, { modal, formatWikiMap, PLACEHOLDER_WIKI_MAP, formatWikiCatalogue }) => {
    const enabledWikis = getEnabledWikiKeys(guild.id);
    const catalogue = getServerWikis(guild.id);
    const defaultWiki = getDefaultWikiKey(guild.id);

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
    return modal;
});

registerPanelModal("permissions", (guild, { modal }) => {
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
    return modal;
});
