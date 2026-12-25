const assert = require("node:assert/strict");
const test = require("node:test");

const serverConfig = require("../functions/serverConfig.js");
const { getGameShortcuts, resolveGameShortcutList } = serverConfig;
const { exportConfig, importConfig, sanitizeConfig } = require("../functions/configTransfer.js");

// roblox game cards are off by default; turn the feature on for this file
// before robloxGame and adminPanel capture the function.
const realGetServerFeature = serverConfig.getServerFeature;
serverConfig.getServerFeature = (guildId, feature) =>
    feature === "robloxGame" ? true : realGetServerFeature(guildId, feature);

const { resolveGameInput } = require("../functions/robloxGame.js");
const { buildModal, parseGameShortcuts, replyGameShortcutsError } = require("../bot/adminPanel.js");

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

test("a shortcut reset survives export and import", () => {
    // null resets the server's list to the config.js defaults.
    assert.equal(importConfig(exportConfig({ gameShortcuts: null })).gameShortcuts, null);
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
    // the default shortcut is shown without the outer braces or value quotes.
    // the list order isn't guaranteed, so match the line anywhere.
    assert.match(label.component.value, /^"crossroads": 1818/m);
    assert.equal(label.component.value.trim().startsWith("{"), false);
    assert.equal(label.component.value.trim().endsWith("}"), false);
    // no line keeps the json indentation: every entry starts at column 0.
    for (const line of label.component.value.split("\n")) {
        assert.equal(line, line.trimStart());
    }
    // the braces are added back when the field is parsed.
    assert.match(label.component.placeholder, /"crossroads": 1818/);
    assert.doesNotMatch(label.component.placeholder, /[{}]/);
});

test("every config.js default shortcut is prefilled in the modal", () => {
    const components = buildModal("gameshortcuts", GUILD).toJSON().components;
    const lines = components[0].component.value.split("\n");
    for (const name of Object.keys(getGameShortcuts(null))) {
        assert.ok(
            lines.some(line => line.startsWith(`"${name}": `)),
            `${name} is missing from the prefill`
        );
    }
});

test("an empty saved list falls back to the config.js defaults", () => {
    const defaults = { crossroads: "1818" };
    assert.deepEqual(resolveGameShortcutList({}, defaults), defaults);
    assert.deepEqual(resolveGameShortcutList(null, defaults), defaults);
    assert.deepEqual(resolveGameShortcutList(undefined, defaults), defaults);
    // a saved list with entries still wins over the defaults.
    assert.deepEqual(resolveGameShortcutList({ mine: "42" }, defaults), { mine: "42" });
});

test("game shortcut parsing wraps brace-less entries", () => {
    const result = parseGameShortcuts('"crossroads": 1818,\n"test": 10101010');
    assert.deepEqual(result.shortcuts, { crossroads: "1818", test: "10101010" });
});

test("a missing comma between shortcut lines is forgiven", () => {
    const result = parseGameShortcuts('"crossroads": 1818\n"test": 10101010');
    assert.deepEqual(result.shortcuts, { crossroads: "1818", test: "10101010" });
});

test("a missing comma on one line is forgiven too", () => {
    const result = parseGameShortcuts('"a": "1818" "b": "https://www.roblox.com/games/42/Game"');
    assert.deepEqual(result.shortcuts, {
        a: "1818",
        b: "https://www.roblox.com/games/42/Game"
    });
    // bare names and values work the same way.
    assert.deepEqual(parseGameShortcuts("a: 1818 b: 42").shortcuts, { a: "1818", b: "42" });
});

test("game shortcut parsing keeps readable entries when one line is broken", () => {
    const result = parseGameShortcuts('"crossroads": 1818,\n"test": 10101010\nbroken line');
    assert.match(result.error, /line 3/);
    assert.match(result.error, /broken line/);
    // the entries around the broken line are reported back.
    assert.match(result.error, /crossroads/);
    assert.match(result.error, /test/);
});

test("game shortcut parsing reports duplicates and bad ids", () => {
    assert.match(parseGameShortcuts('"Crossroads": 1818,\n"crossroads": 1819').error, /twice/);
    assert.match(parseGameShortcuts('"crossroads": hello').error, /place ID or game link/);
});

test("the shortcut error reply keeps the submitted text", async () => {
    const calls = [];
    const interaction = {
        deferred: true,
        followUp: async payload => { calls.push(payload); return payload; }
    };
    const raw = '"crossroads": 1818,\nbroken';
    await replyGameShortcutsError(interaction, raw, "line 2 could not be read.");
    assert.equal(calls.length, 1);
    assert.match(calls[0].content, /line 2 could not be read/);
    assert.match(calls[0].content, /broken/);
    assert.ok(calls[0].content.length <= 2000);
    // short text fits in the message, so nothing is attached.
    assert.equal(calls[0].files, undefined);
});

test("long shortcut text is attached in full", async () => {
    const calls = [];
    const interaction = {
        deferred: true,
        followUp: async payload => { calls.push(payload); return payload; }
    };
    const raw = Array.from({ length: 300 }, (_, index) => `"game${index}": ${1000 + index}`).join(",\n");
    await replyGameShortcutsError(interaction, raw, "Could not read the shortcuts JSON.");
    assert.ok(calls[0].content.length <= 2000);
    assert.match(calls[0].content, /truncated/);
    assert.equal(calls[0].files.length, 1);
    assert.equal(calls[0].files[0].attachment.toString("utf8"), raw);
});
