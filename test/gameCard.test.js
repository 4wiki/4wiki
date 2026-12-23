const assert = require("node:assert/strict");
const test = require("node:test");

const { buildGameMessage } = require("../functions/robloxGame.js");

const GAME = {
    placeId: "1",
    universeId: "2",
    name: "Test game",
    creator: null,
    iconUrl: null,
    thumbnailUrl: null,
    gameUrl: "https://www.roblox.com/games/1",
    subplaces: 0,
    places: [],
    rootPlaceId: "1",
    created: null,
    updated: null
};

function cardComponents(description) {
    const message = buildGameMessage({ ...GAME, description });
    return message.components[0].toJSON().components;
}

test("a short game description stays a text display", () => {
    const components = cardComponents("x".repeat(300));
    assert.equal(components.some(component => component.type === 24), false);
    assert.ok(components.some(component => component.type === 10 && component.content.includes("x".repeat(300))));
});

test("a game description over 300 characters becomes a collapsible", () => {
    const components = cardComponents("x".repeat(301));
    const collapsibleIndex = components.findIndex(component => component.type === 24);
    assert.ok(collapsibleIndex >= 0);
    const collapsible = components[collapsibleIndex];

    // a separator with large spacing and no divider line sits right before it.
    const separator = components[collapsibleIndex - 1];
    assert.equal(separator.type, 14);
    assert.equal(separator.spacing, 2);
    assert.equal(separator.divider, false);

    const item = collapsible.items[0];
    assert.equal(item.label, "Game description");
    assert.equal(item.expanded, false);
    assert.ok(item.components.length >= 1);
    assert.ok(item.components.every(component => component.type === 10));
    assert.match(item.components.map(component => component.content).join(""), /x{301}/);
});
