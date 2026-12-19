const assert = require("node:assert/strict");
const test = require("node:test");

const { buildModal } = require("../bot/adminPanel.js");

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
