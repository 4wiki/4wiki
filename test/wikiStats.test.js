const assert = require("node:assert/strict");
const test = require("node:test");
const { buildWikiStatsContainer } = require("../functions/wikiStats.js");

test("wiki statistics display version, language, creation date, and activity counts", () => {
    const container = buildWikiStatsContainer({
        siteName: "Example Wiki",
        version: "1.45.0",
        language: "en",
        createdAt: 1_600_000_000,
        mainPage: "Main Page",
        articles: 1200,
        edits: 45000,
        activeUsers: 87
    });
    const [text] = container.toJSON().components;
    assert.match(text.content, /MediaWiki:\*\* 1\.45\.0/);
    assert.match(text.content, /Language:\*\* en/);
    assert.match(text.content, /<t:1600000000:D>/);
    assert.match(text.content, /Articles:\*\* 1,200/);
    assert.match(text.content, /Total edits:\*\* 45,000/);
    assert.match(text.content, /Active users:\*\* 87/);
});
