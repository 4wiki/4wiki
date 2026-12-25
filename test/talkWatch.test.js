const assert = require("node:assert/strict");
const test = require("node:test");

const {
    buildRecentChangesParams,
    extractSectionWikitext,
    isNewTopic,
    extractAddedWikitext,
    parseSignatureTimestamp,
    readRevisionText,
    sectionNameFromSummary,
    sectionNameFromRevision
} = require("../functions/watchers/talkWatch.js");

test("talk watcher recognizes new topics but gives reply tags precedence", () => {
    const comment = "/* Tips &amp; tricks */ new section";
    assert.equal(isNewTopic({ tags: ["discussiontools-newtopic"] }), true);
    assert.equal(isNewTopic({ comment }), true);
    assert.equal(isNewTopic({ comment, tags: ["discussiontools-newtopic", "discussiontools-reply"] }), false);
    assert.equal(isNewTopic({ comment: "/* Tips */ fixed a typo" }), false);
    assert.equal(sectionNameFromSummary({ comment }), "Tips & tricks");
    assert.equal(sectionNameFromSummary({ comment: "/* Tips */ fixed a typo" }), null);
});

test("talk watcher scans forward from its checkpoint, including custom talk namespaces", () => {
    const params = buildRecentChangesParams([1, 101], Date.parse("2026-11-20T01:13:00Z"));
    assert.equal(params.get("rcnamespace"), "1|101");
    assert.equal(params.get("rcstart"), "2026-11-20T01:13:00.000Z");
    assert.equal(params.get("rcdir"), "newer");
    assert.equal(params.has("rcend"), false);
});

test("tagged topics can derive their heading from the creating revision", () => {
    assert.equal(sectionNameFromRevision("== New topic ==\nOpening post\n=== Details ===\nNested content"), "New topic");
    assert.equal(sectionNameFromRevision("No section heading"), null);
});

test("revision text distinguishes an empty parent from unavailable content", () => {
    assert.deepEqual(readRevisionText({ slots: { main: { "*": "" } } }), {
        wikitext: "",
        textAvailable: true
    });
    assert.deepEqual(readRevisionText({ texthidden: "", slots: { main: {} } }), {
        wikitext: null,
        textAvailable: false
    });
    assert.deepEqual(readRevisionText({ slots: { main: { texthidden: "" } } }), {
        wikitext: null,
        textAvailable: false
    });
    assert.deepEqual(readRevisionText({ slots: { main: {} } }), {
        wikitext: null,
        textAvailable: false
    });
});

test("topic extraction prefers exact headings and stops at the next peer heading", () => {
    const wikitext = [
        "== AB ==",
        "Different topic",
        "== A-B ==",
        "Opening post",
        "=== Details ===",
        "Nested content",
        "== Next topic ==",
        "Unrelated post"
    ].join("\r\n");

    assert.equal(extractSectionWikitext(wikitext, "A-B"), "Opening post\n=== Details ===\nNested content");
    assert.equal(extractSectionWikitext(wikitext, "Unknown topic"), null);
});

test("titleless new topics are isolated from the prior revision content", () => {
    const previous = "Existing topic\nExisting reply";
    const current = "Existing topic\nExisting reply\nNew opening post\n-- User 12:00, January 1, 2026 (UTC)";
    assert.equal(
        extractAddedWikitext(previous, current),
        "New opening post\n-- User 12:00, January 1, 2026 (UTC)"
    );
    assert.equal(extractAddedWikitext("Existing topic\nExisting reply", "Existing topic\nEdited reply"), null);
});

test("signature timestamps account for meridiem and time zones and fall back to the revision", () => {
    const fallback = "2026-11-20T05:00:00Z";
    assert.equal(parseSignatureTimestamp("1:13 PM, November 20, 2026 (UTC+02:30)", fallback),
        Date.parse("2026-11-20T10:43:00Z") / 1000);
    assert.equal(parseSignatureTimestamp("unrecognized signature", fallback), Date.parse(fallback) / 1000);
    assert.equal(parseSignatureTimestamp("", "invalid revision"), null);
});
