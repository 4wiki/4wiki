const assert = require("node:assert/strict");
const test = require("node:test");

const { buildModal } = require("../bot/adminPanel.js");
const { normalizeCategoryTitle } = require("../functions/serverConfig.js");
const { exportConfig, importConfig } = require("../functions/configTransfer.js");

// an unknown server: only the config.js defaults apply.
const GUILD = { id: "000000000000000000" };

function labels(type) {
    return buildModal(type, GUILD).toJSON().components;
}

test("event tracker modal keeps five components with visibility as a radio group", () => {
    const components = labels("eventtracker");
    assert.equal(components.length, 5);

    const visibility = components.find(label => label.label === "Visibility").component;
    assert.equal(visibility.type, 21); // radio group
    assert.deepEqual(visibility.options.map(option => option.value), ["public", "private"]);
    assert.equal(visibility.options.find(option => option.default).value, "public");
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
    // the old standalone interval field is gone.
    assert.equal(components.some(label => label.label.startsWith("Check interval")), false);
});

test("visit and update tracker channel selects allow more than five channels", () => {
    for (const type of ["tracker", "updatetracker"]) {
        const channels = labels(type).find(label => label.label === "Channels").component;
        assert.equal(channels.type, 8);
        assert.equal(channels.max_values, 25);
    }
});

test("the deletion watcher is configurable per server: channel, interval, category, ping role and wiki", () => {
    const components = labels("deletionwatcher");
    assert.equal(components.length, 5);

    const category = components.find(label => label.label === "Deletion category").component;
    assert.equal(category.type, 4); // text input
    // the placeholder shows the effective default without forcing a value.
    assert.equal(category.value, undefined);
    assert.equal(category.placeholder, "Category:Candidates_for_deletion");

    const role = components.find(label => label.label === "Ping role").component;
    assert.equal(role.type, 6); // role select

    assert.equal(components.some(label => label.label === "Wiki to watch"), true);
});

test("the permissions modal has no user select anymore", () => {
    const components = labels("permissions");
    const labelsOnly = components.filter(component => component.component);
    assert.equal(labelsOnly.length, 1);
    assert.equal(labelsOnly[0].label, "Roles that can use interwiki");
    assert.equal(labelsOnly[0].component.type, 6); // role select
    assert.equal(components.some(component => component.component?.type === 5), false); // user select
});

test("deletion category titles are normalized to the Category namespace", () => {
    assert.equal(normalizeCategoryTitle("Candidates for deletion"), "Category:Candidates for deletion");
    assert.equal(normalizeCategoryTitle("Category:Candidates_for_deletion"), "Category:Candidates for deletion");
    assert.equal(normalizeCategoryTitle("category: Files for deletion"), "Category:Files for deletion");
    assert.equal(normalizeCategoryTitle(""), "Category:Candidates_for_deletion");
    assert.equal(normalizeCategoryTitle(null, "Category:Fallback"), "Category:Fallback");
});

test("export and import keep the deletion category and ping role", () => {
    const imported = importConfig(exportConfig({
        deletionCategory: "Category:Pages for deletion",
        deletionRoleId: "123456789012345678"
    }));
    assert.equal(imported.deletionCategory, "Category:Pages for deletion");
    assert.equal(imported.deletionRoleId, "123456789012345678");
});
