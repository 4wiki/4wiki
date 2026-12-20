const assert = require("node:assert/strict");
const test = require("node:test");

const { buildPageEmbed } = require("../bot/interactions.js");

const WIKI = {
    name: "Fischipedia",
    baseUrl: "https://fischipedia.org",
    articlePath: "https://fischipedia.org/wiki/"
};

function textContents(node, found = []) {
    if (!node || typeof node !== "object") return found;
    if (Array.isArray(node)) {
        for (const item of node) textContents(item, found);
        return found;
    }
    if (node.type === 10) found.push(node.content);
    for (const value of Object.values(node)) textContents(value, found);
    return found;
}

test("page embeds prepend the wiki name as a subtext line", () => {
    const embed = buildPageEmbed("Fisch", "## Fisch\nA fish.", null, WIKI);
    assert.deepEqual(textContents(embed.toJSON()), ["-# Fischipedia\n## Fisch\nA fish."]);
});

test("the wiki emoji is included when it is a unicode emoji", () => {
    const embed = buildPageEmbed("Fisch", "## Fisch", null, { ...WIKI, emoji: "🎣" });
    assert.deepEqual(textContents(embed.toJSON()), ["-# 🎣 Fischipedia\n## Fisch"]);
});

test("custom wiki emojis are resolved for the section builder text", () => {
    const client = {
        emojis: { cache: new Map([["123456789012345678", { name: "fisch", animated: true }]]) }
    };
    const embed = buildPageEmbed(
        "Fisch",
        "## Fisch\nA fish.",
        "https://example.com/fisch.png",
        { ...WIKI, emoji: "123456789012345678" },
        null,
        null,
        null,
        client
    );
    assert.deepEqual(textContents(embed.toJSON()), ["-# <a:fisch:123456789012345678> Fischipedia\n## Fisch\nA fish."]);
});

test("an emoji that cannot be shown in text is left out", () => {
    // a custom emoji id without a client (or a cached emoji) has no name.
    const embed = buildPageEmbed("Fisch", "## Fisch", null, { ...WIKI, emoji: "123456789012345678" });
    assert.deepEqual(textContents(embed.toJSON()), ["-# Fischipedia\n## Fisch"]);
});
