const assert = require("node:assert/strict");
const test = require("node:test");
const { buildWikiStatsContainer } = require("../functions/wikiStats.js");

test("wiki statistics display version, language, creation date, and activity counts", () => {
    const container = buildWikiStatsContainer({
        siteName: "Example Wiki",
        logoUrl: "https://example.org/logo.png",
        version: "1.45.0",
        language: "en",
        createdAt: 1_600_000_000,
        mainPage: "Main Page",
        articles: 1200,
        edits: 45000,
        activeUsers: 87
    });
    const [section] = container.toJSON().components;
    assert.equal(section.type, 9);
    assert.equal(section.accessory.media.url, "https://example.org/logo.png");
    const [text] = section.components;
    assert.match(text.content, /MediaWiki:\*\* 1\.45\.0/);
    assert.match(text.content, /Language:\*\* en/);
    assert.match(text.content, /<t:1600000000:D>/);
    assert.match(text.content, /Articles:\*\* 1,200/);
    assert.match(text.content, /Total edits:\*\* 45,000/);
    assert.match(text.content, /Active users:\*\* 87/);
});

test("wiki statistics render without a thumbnail when no secure logo URL exists", () => {
    const container = buildWikiStatsContainer({
        siteName: "Example Wiki",
        version: "Unknown",
        language: "Unknown",
        articles: 0,
        edits: 0,
        activeUsers: 0
    });
    assert.equal(container.toJSON().components[0].type, 10);
});
