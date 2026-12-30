const assert = require("node:assert/strict");
const test = require("node:test");

const config = require("../config.js");
const ADMIN_PANEL_NOTICE = "Admin panel test notice.";
const configuredNotice = config.ADMIN_PANEL_NOTICE;
config.ADMIN_PANEL_NOTICE = ADMIN_PANEL_NOTICE;
const { buildModal, buildPanel, handleAdminInteraction, resolveDeletionChannelSelection } = require("../bot/adminPanel.js");
config.ADMIN_PANEL_NOTICE = configuredNotice;
const { normalizeCategoryTitle } = require("../functions/serverConfig.js");
const { getSavedState, setSavedState } = require("../functions/config/store.js");
const { exportConfig, importConfig } = require("../functions/configTransfer.js");
const { ChannelType, MessageFlags } = require("discord.js");
const { getRuntimeTrackerChannelIds, getNewTrackerChannelIds } = require("../bot/panel/shared.js");
const { defaultSaveNote } = require("../bot/panel/handlers.js");

// an unknown server: only the config.js defaults apply.
const GUILD = { id: "000000000000000000" };

function labels(type) {
    return buildModal(type, GUILD).toJSON().components;
}

test("/panel puts the configured notice after the panel in one ephemeral response", async () => {
    const replies = [];
    const followUps = [];
    const interaction = {
        commandName: "panel",
        guild: { id: GUILD.id, name: "Test server" },
        user: { id: "test-admin" },
        inGuild: () => true,
        isChatInputCommand: () => true,
        memberPermissions: { has: () => true },
        async reply(payload) {
            replies.push(payload);
            return "panel reply";
        },
        async followUp(payload) {
            followUps.push(payload);
        }
    };

    assert.equal(await handleAdminInteraction(interaction), true);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].flags & MessageFlags.Ephemeral, MessageFlags.Ephemeral);
    assert.equal(followUps.length, 0);

    const panel = replies[0].components[0].toJSON();
    const notice = replies[0].components[1].toJSON();
    assert.equal(notice.type, 17); // container
    assert.equal(notice.components[0].content, ADMIN_PANEL_NOTICE);
    assert.equal(panel.type, 17); // panel container precedes the notice
    const utilityRow = replies[0].components
        .map(component => component.toJSON())
        .find(component => component.type === 1 && component.components.some(button => button.style === 5));
    const helpButton = utilityRow.components.find(button => button.label === "Need help?");
    assert.equal(helpButton.url, "https://4wiki.github.io/docs");
    assert.equal(helpButton.emoji.name, "📰");
});

test("/panel does not send its notice to users without admin access", async () => {
    const followUps = [];
    const interaction = {
        commandName: "panel",
        guild: { id: GUILD.id, name: "Test server" },
        user: { id: "unauthorized-user" },
        inGuild: () => true,
        isChatInputCommand: () => true,
        memberPermissions: { has: () => false },
        async reply() {},
        async followUp(payload) {
            followUps.push(payload);
        }
    };

    assert.equal(await handleAdminInteraction(interaction), true);
    assert.equal(followUps.length, 0);
});

test("event tracker modal keeps five components with visibility as a radio group", () => {
    const components = labels("eventtracker");
    assert.equal(components.length, 5);

    const visibility = components.find(label => label.label === "Visibility").component;
    assert.equal(visibility.type, 21); // radio group
    assert.deepEqual(visibility.options.map(option => option.value), ["public", "private"]);
    assert.equal(visibility.options.find(option => option.default).value, "public");
});

test("heatmap settings are separate from feature enablement and include a color picker", () => {
    const components = labels("heatmap");
    const flags = components.find(label => label.label === "Heatmap options").component.options;
    assert.equal(flags.find(option => option.value === "avatarAccent").default, false);
    assert.equal(flags.some(option => option.value === "crossWiki"), false);
    assert.ok(flags.every(option => option.description));
    assert.equal(flags.some(option => option.value === "enabled"), false);
    assert.equal(components.find(label => label.label === "Default period").component.options
        .find(option => option.default).value, "30d");
    assert.equal(components.some(label => label.label === "Default theme"), false);
    assert.equal(components.find(label => label.label === "Background color").component.type, 28);
    assert.equal(components.find(label => label.label === "Background color").component.required, false);
    assert.equal(components.find(label => label.label === "Background color").component.default, undefined);

    const featureOptions = labels("features")
        .filter(label => label.component.type === 22)
        .flatMap(label => label.component.options);
    assert.equal(featureOptions.find(option => option.value === "heatmaps").default, true);

    const miscRow = buildPanel({ ...GUILD, name: "Test server" }).toJSON().components
        .find(component => component.type === 1 &&
            component.components.some(child => child.custom_id === "admin:select:misc"));
    const menu = miscRow.components.find(child => child.custom_id === "admin:select:misc");
    assert.ok(menu.options.some(option => option.value === "heatmap"));
});

test("heatmap color picker is prefilled from saved color and remains clearable", () => {
    const previousState = structuredClone(getSavedState());
    const serverState = previousState[GUILD.id] || {};
    setSavedState({
        ...previousState,
        [GUILD.id]: { ...serverState, heatmap: { ...serverState.heatmap, backgroundColor: "#123456" } }
    });
    try {
        const colorPicker = labels("heatmap").find(label => label.label === "Background color").component;
        assert.match(JSON.stringify(colorPicker), /1193046/);
    } finally {
        setSavedState(previousState);
    }

    const clearedColorPicker = labels("heatmap").find(label => label.label === "Background color").component;
    assert.equal(clearedColorPicker.default, undefined);
});

test("event tracker modal has a multi-channel select and the interval in Advanced", () => {
    const components = labels("eventtracker");

    const channels = components.find(label => label.label === "Channels").component;
    assert.equal(channels.type, 8); // channel select
    assert.equal(channels.max_values, 25);
    // defaults come from the tracker routes it inherits when nothing is saved.
    assert.ok(channels.default_values.length > 0);

    const advanced = components.find(label => label.label === "Advanced").component;
    assert.match(advanced.value, /intervalMinutes: 5/);
    assert.doesNotMatch(advanced.value, /fetchRetryAttempts|requestStaggerMs/);
    // the old standalone interval field is gone.
    assert.equal(components.some(label => label.label.startsWith("Check interval")), false);
});

test("frozen tracker channels include legacy routes, preserve ownership, and exclude new opposite-aspect destinations", () => {
    const routes = new Map([
        ["operator-channel", { ownerGuildId: null }],
        ["owned-channel", { ownerGuildId: "guild-a" }],
        ["new-channel", { ownerGuildId: "guild-a" }],
        ["foreign-channel", { ownerGuildId: "guild-b" }]
    ]);
    assert.deepEqual(
        getRuntimeTrackerChannelIds(
            "guild-a",
            routes,
            { "legacy-channel": ["10"], "foreign-channel": ["11"] },
            ["new-channel"]
        ),
        ["operator-channel", "owned-channel", "legacy-channel"]
    );
});

test("tracker fallback excludes only newly selected destinations, not existing runtime routes", () => {
    const routes = new Map([
        ["operator-channel", { ownerGuildId: null }],
        ["owned-channel", { ownerGuildId: "guild-a" }],
        ["foreign-channel", { ownerGuildId: "guild-b" }]
    ]);
    assert.deepEqual(
        getNewTrackerChannelIds(
            "guild-a",
            ["owned-channel", "new-channel", "foreign-channel"],
            routes,
            {}
        ),
        ["new-channel", "foreign-channel"]
    );
});

test("visit and update tracker channel selects allow more than five channels", () => {
    for (const type of ["tracker", "updatetracker"]) {
        const channels = labels(type).find(label => label.label === "Channels").component;
        assert.equal(channels.type, 8);
        assert.equal(channels.max_values, 25);
    }
});

test("the deletion watcher is configurable per server: wiki, category, ping role, channel and interval", () => {
    const components = labels("deletionwatcher");
    assert.equal(components.length, 5);
    // the modal lists the fields in this order.
    assert.deepEqual(components.map(label => label.label), [
        "Wiki to watch",
        "Deletion category",
        "Ping role",
        "Deletion watcher channel",
        "Deletion check interval (minutes)"
    ]);

    const categoryLabel = components.find(label => label.label === "Deletion category");
    const category = categoryLabel.component;
    assert.equal(category.type, 4); // text input
    // the placeholder shows the friendly default without forcing a value.
    assert.equal(category.value, undefined);
    assert.equal(category.placeholder, "Candidates for deletion");
    assert.doesNotMatch(categoryLabel.description ?? "", /Category:/);

    const role = components.find(label => label.label === "Ping role").component;
    assert.equal(role.type, 6); // role select

    const channel = components.find(label => label.label === "Deletion watcher channel").component;
    assert.equal(channel.type, 8); // channel select
});

test("legacy deletion channels survive the channel select when it cannot show them", () => {
    const guild = {
        channels: {
            cache: new Map([
                ["111111111111111111", { id: "111111111111111111", type: ChannelType.GuildText }],
                ["222222222222222222", { id: "222222222222222222", type: ChannelType.GuildVoice }]
            ])
        }
    };

    // a pick always wins.
    assert.equal(resolveDeletionChannelSelection({
        selectedChannelId: "333333333333333333",
        storedChannelId: "111111111111111111",
        guild
    }), "333333333333333333");

    // the stored channel was offered, so an empty select clears it.
    assert.equal(resolveDeletionChannelSelection({ storedChannelId: "111111111111111111", guild }), null);

    // a forum post, thread or deleted channel the select can't offer is kept.
    assert.equal(resolveDeletionChannelSelection({ storedChannelId: "444444444444444444", guild }), "444444444444444444");
    assert.equal(resolveDeletionChannelSelection({ storedChannelId: "222222222222222222", guild }), "222222222222222222");

    assert.equal(resolveDeletionChannelSelection({}), null);
});

test("deletion category titles accept the prefix and spaces or underscores, and store the wiki form", () => {
    assert.equal(normalizeCategoryTitle("Candidates for deletion"), "Category:Candidates_for_deletion");
    assert.equal(normalizeCategoryTitle("Category:Candidates_for_deletion"), "Category:Candidates_for_deletion");
    assert.equal(normalizeCategoryTitle("Candidates_for_deletion"), "Category:Candidates_for_deletion");
    assert.equal(normalizeCategoryTitle("category: Files for deletion"), "Category:Files_for_deletion");
    assert.equal(normalizeCategoryTitle("Files__for   deletion"), "Category:Files_for_deletion");
    assert.equal(normalizeCategoryTitle(""), "Category:Candidates_for_deletion");
    assert.equal(normalizeCategoryTitle(null, "Category:Fallback"), "Category:Fallback");
});

test("voice messages are enabled by default in the features modal", () => {
    const checkboxGroup = labels("features").find(component => component.component?.type === 22)?.component;
    const voiceMessages = checkboxGroup.options.find(option => option.value === "voiceMessages");
    assert.ok(voiceMessages, "voice messages should be listed with the features");
    assert.equal(voiceMessages.default, true);
});

test("profile modal offers separate profile picture and banner removal options", () => {
    const removeGroup = labels("profile").find(component =>
        component.label === "Remove profile picture or banner"
    ).component;

    assert.deepEqual(removeGroup.options.map(option => option.value), ["pfp", "banner"]);
});

test("panel summarizes commands and features and places edit buttons above feature settings", () => {
    const panel = buildPanel({ ...GUILD, name: "Test server" }).toJSON();
    const contents = panel.components
        .filter(component => component.type === 10)
        .map(component => component.content)
        .join("\n");

    assert.match(contents, /\*\*Commands:\*\* \d+ enabled/);
    assert.match(contents, /\*\*Features:\*\* \d+ enabled/);
    assert.match(contents, /^- \*\*Nickname:/m);
    assert.match(contents, /^- \*\*Bio:/m);
    assert.doesNotMatch(contents, /^- `\/[^`]+`$/m);

    const buttonRowIndex = panel.components.findIndex(component =>
        component.type === 1 &&
        component.components.some(child => child.label === "Profile")
    );
    const buttonRow = panel.components[buttonRowIndex];
    assert.notEqual(buttonRowIndex, -1);
    assert.deepEqual(buttonRow.components.map(button => button.label), [
        "Profile",
        "Wiki configuration",
        "Customise features",
        "Commands"
    ]);
    const selectIndex = panel.components.findIndex(component =>
        component.type === 1 &&
        component.components.some(child => child.placeholder === "More features bundled here...")
    );
    if (selectIndex !== -1) assert.ok(buttonRowIndex < selectIndex);
});

test("successful admin saves have a command, feature, or settings confirmation", () => {
    assert.match(defaultSaveNote("commands", GUILD.id), /^Enabled \d+ commands?\.$/);
    assert.match(defaultSaveNote("features", GUILD.id), /^Enabled \d+ features?\.$/);
    assert.equal(defaultSaveNote("contribs", GUILD.id), "Contribution scores saved.");
});

test("the permissions modal has no user select anymore", () => {
    const components = labels("permissions");
    const labelsOnly = components.filter(component => component.component);
    assert.equal(labelsOnly.length, 1);
    assert.equal(labelsOnly[0].label, "Roles that can use interwiki");
    assert.equal(labelsOnly[0].component.type, 6); // role select
    assert.equal(components.some(component => component.component?.type === 5), false); // user select
});

test("export and import keep the deletion category and ping role", () => {
    const imported = importConfig(exportConfig({
        deletionCategory: "Category:Pages for deletion",
        deletionRoleId: "123456789012345678"
    }));
    assert.equal(imported.deletionCategory, "Category:Pages for deletion");
    assert.equal(imported.deletionRoleId, "123456789012345678");
});

test("the upload server's feature picker continues after Discord's ten-option limit", () => {
    const { UPLOAD } = require("../config.js");
    const groups = buildModal("features", { id: UPLOAD.guildId }).toJSON().components.map(label => label.component);
    assert.deepEqual(groups.map(group => group.custom_id), ["features", "features1"]);
    assert.equal(groups[0].options.length, 10);
    assert.ok(groups[1].options.length > 0 && groups[1].options.length <= 10);

    const options = groups.flatMap(group => group.options);
    assert.equal(new Set(options.map(option => option.value)).size, options.length);
    assert.ok(options.some(option => option.value === "editCountNeue"));
    assert.ok(groups[1].options.some(option => option.value === "uploads"));
    assert.ok(options.some(option => option.value === "talkWatch"));
    for (const feature of ["robloxGame", "visitTracker", "updateTracker", "eventTracker"]) {
        assert.match(options.find(option => option.value === feature)?.description ?? "", /Roblox/);
    }
    assert.ok(!labels("features").flatMap(label => label.component.options)
        .some(option => option.value === "uploads" || option.value === "talkWatch"));
});
