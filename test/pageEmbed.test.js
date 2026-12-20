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

test("page embeds show the content without a wiki source line", () => {
    const embed = buildPageEmbed("Fisch", "## Fisch\nA fish.", null, WIKI);
    assert.deepEqual(textContents(embed.toJSON()), ["## Fisch\nA fish."]);
});
