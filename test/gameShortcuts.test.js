const assert = require("node:assert/strict");
const test = require("node:test");

const { resolveGameInput } = require("../functions/robloxGame.js");
const { getGameShortcuts } = require("../functions/serverConfig.js");
const { exportConfig, importConfig, sanitizeConfig } = require("../functions/configTransfer.js");
const { buildModal } = require("../bot/adminPanel.js");

const GUILD = { id: "000000000000000000" };

test("config.js GAME_SHORTCUTS is the default list", () => {
    assert.equal(getGameShortcuts(null).crossroads, "1818");
});

test("game shortcuts resolve case-insensitively and keep real ids", () => {
    const shortcuts = { crossroads: "1818", Doors: "https://www.roblox.com/games/123/Doors" };

    assert.equal(resolveGameInput("Crossroads", shortcuts), "1818");
    assert.equal(resolveGameInput("  doors  ", shortcuts), "https://www.roblox.com/games/123/Doors");
    // a literal game: prefix is accepted too.
    assert.equal(resolveGameInput("game:Crossroads", shortcuts), "1818");
    // an input that already is a place id or link always wins.
    assert.equal(resolveGameInput("1818", shortcuts), "1818");
    assert.equal(resolveGameInput("https://www.roblox.com/games/999/Other", shortcuts), "https://www.roblox.com/games/999/Other");
    // unknown names stay as typed.
    assert.equal(resolveGameInput("unknown", shortcuts), "unknown");
    assert.equal(resolveGameInput("", shortcuts), "");
});

test("game shortcuts survive export and import", () => {
    const saved = { gameShortcuts: { crossroads: "1818", test: "10101010" } };
    assert.deepEqual(importConfig(exportConfig(saved)).gameShortcuts, saved.gameShortcuts);
});

test("imported game shortcuts are validated", () => {
    const sanitized = sanitizeConfig({
        gameShortcuts: {
            crossroads: 1818,
            "my game": "https://www.roblox.com/games/42/Game",
            "bad:name": "1",
            broken: "hello"
        }
    });
    assert.deepEqual(sanitized.gameShortcuts, {
        crossroads: "1818",
        "my game": "https://www.roblox.com/games/42/Game"
    });
});

test("the game shortcuts modal is one brace-less json text field", () => {
    const components = buildModal("gameshortcuts", GUILD).toJSON().components;
    assert.equal(components.length, 1);

    const label = components[0];
    assert.equal(label.label, "Shortcuts");
    assert.equal(label.component.type, 4); // text input
    assert.equal(label.component.custom_id, "gameShortcuts");
    assert.equal(label.component.style, 2); // paragraph
    // the default shortcut is shown without the outer braces.
    assert.match(label.component.value, /"crossroads": "1818"/);
    assert.equal(label.component.value.trim().startsWith("{"), false);
    assert.equal(label.component.value.trim().endsWith("}"), false);
    // the braces are added back when the field is parsed.
    assert.match(label.component.placeholder, /"crossroads": 1818/);
    assert.doesNotMatch(label.component.placeholder, /[{}]/);
});
