const assert = require("node:assert/strict");
const test = require("node:test");

const { findSyntaxMatch, findSyntaxMatches } = require("../bot/messageParser.js");

for (const [label, input] of [
    ["both colons survive", "[[mh:<apple:123>:Fruit|label]]"],
    ["only the left colon survives", "[[mh:<:apple:123>Fruit|label]]"],
    ["only the right colon survives", "[[mh<a:apple:123>:Fruit|label]]"],
    ["neither colon survives", "[[mh<apple:123>Fruit|label]]"]
]) {
    test(`emoji wiki link: ${label}`, () => {
        const match = findSyntaxMatch(input);
        assert.ok(match);
        assert.deepEqual(match.slice(3, 5), ["mh", "apple:Fruit"]);
    });
}

test("emoji expansion keeps template prefixes and ignores examples inside code", () => {
    const message = "`[[mh<apple:123>Hidden]]`\n"
        + "```md\n{{mh:<a:apple:456>:Hidden}}\n```\n"
        + "{{mh:<:apple:123>Infobox|arg}} and [[Ordinary page]]";

    const matches = findSyntaxMatches(message);
    assert.deepEqual(matches.map(match => match[0]), ["{{mh:apple:Infobox|arg}}", "[[Ordinary page]]"]);
    assert.deepEqual(matches[0].slice(1, 3), ["mh", "apple:Infobox"]);
    assert.equal(findSyntaxMatch("`[[mh<apple:123>Hidden]]`"), null);
});

test("inline heatmap syntax is parsed as a heatmap request", () => {
    const match = findSyntaxMatch("[[heatmap:User_Name|User heatmap]]");

    assert.ok(match);
    assert.equal(match[3], "heatmap");
    assert.equal(match[4], "User_Name");
});

test("triple opening brackets are not parsed as an inline wiki link", () => {
    assert.equal(findSyntaxMatch("[[[this]]"), null);
    assert.deepEqual(
        findSyntaxMatches("[[[this]] and [[Valid page]]").map(match => match[0]),
        ["[[Valid page]]"]
    );
});
