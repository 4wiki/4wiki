const assert = require("node:assert/strict");
const test = require("node:test");

const {
    getMessageOwnerId,
    getPageReplyAllowedMentions
} = require("../bot/interactions.js");

test("message ownership can be recovered from current and legacy interaction metadata", () => {
    assert.equal(getMessageOwnerId({ interactionMetadata: { user: { id: "123" } } }), "123");
    assert.equal(getMessageOwnerId({ interaction: { user: { id: "456" } } }), "456");
    assert.equal(getMessageOwnerId({}), null);
});

test("edited page replies may mention their replied-to author without allowing other mentions", () => {
    assert.deepEqual(getPageReplyAllowedMentions(false), { parse: [], repliedUser: false });
    assert.deepEqual(getPageReplyAllowedMentions(true), { parse: [], repliedUser: true });
});
