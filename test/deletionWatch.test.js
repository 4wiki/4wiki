const assert = require("node:assert/strict");
const test = require("node:test");

const {
    isSameSource,
    stateSource,
    normalizeRolePing,
    buildHeader,
    strikeDeletedCandidates
} = require("../functions/watchers/deletionWatch.js");

const WIKI = { apiEndpoint: "https://example.com/w/api.php" };

test("legacy deletion state only matches the category it was collected from", () => {
    const legacy = { wikiKey: WIKI.apiEndpoint, members: ["File:A.png"] };

    // old files stored just the api endpoint, when the category was fixed.
    assert.equal(isSameSource(legacy, stateSource(WIKI, "Category:Candidates_for_deletion")), true);
    assert.equal(isSameSource(legacy, stateSource(WIKI, "Category:Files for deletion")), false);
    assert.equal(isSameSource(legacy, stateSource({ apiEndpoint: "https://other.example/w/api.php" }, "Category:Candidates_for_deletion")), false);

    // new files store wiki and category together.
    const source = stateSource(WIKI, "Category:Files for deletion");
    assert.equal(isSameSource({ wikiKey: source }, source), true);
    assert.equal(isSameSource({ wikiKey: source }, stateSource(WIKI, "Category:Candidates_for_deletion")), false);
    assert.equal(isSameSource(null, source), false);
});

test("deletion state matches the same category written with spaces or underscores", () => {
    const spaced = stateSource(WIKI, "Category:Files for deletion");
    const underscored = stateSource(WIKI, "Category:Files_for_deletion");

    assert.equal(isSameSource({ wikiKey: spaced }, underscored), true);
    assert.equal(isSameSource({ wikiKey: underscored }, spaced), true);
    assert.equal(isSameSource({ wikiKey: spaced }, stateSource(WIKI, "Category:Candidates for deletion")), false);
});

test("the deletion ping accepts ids, mentions and nothing", () => {
    assert.equal(normalizeRolePing("1570491422321148044"), "<@&1570491422321148044>");
    assert.equal(normalizeRolePing("<@&1570491422321148044>"), "<@&1570491422321148044>");
    assert.equal(normalizeRolePing(""), null);
    assert.equal(normalizeRolePing(null), null);

    assert.equal(buildHeader(null), "## New pages for deletion");
    assert.equal(buildHeader("<@&1>"), "## New pages for deletion\n-# <@&1>");
});

test("strike edits never ping mentions left in old messages", async () => {
    const unitText = "[File:A.png](<https://example.com/wiki/File:A.png>)";
    const edits = [];
    const fetched = {
        // an old notice can still hold mention text, even with no ping role set now.
        content: `* **${unitText}** [(delete)](<https://example.com/wiki/File:A.png?action=delete>) @everyone`,
        edit: async options => { edits.push(options); }
    };
    const target = {
        id: "123456789012345678",
        messages: { fetch: async () => fetched }
    };
    const messages = [{
        id: "223456789012345678",
        channelId: target.id,
        units: [{ title: "File:A.png", text: unitText, struck: false }]
    }];

    const updated = await strikeDeletedCandidates(
        target,
        messages,
        new Set(),
        null,
        WIKI,
        "Category:Candidates_for_deletion"
    );

    assert.equal(edits.length, 1);
    assert.deepEqual(edits[0].allowedMentions, { parse: [] });
    assert.match(edits[0].content, /\|\|~~\[File:A\.png\]/);
    // fully struck messages are dropped from tracking.
    assert.deepEqual(updated, []);
});
