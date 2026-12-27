const assert = require("node:assert/strict");
const test = require("node:test");
const {
    beginInlineCardPublication,
    editInlineCard,
    deleteInlineCard,
    isInlineCardPublicationCurrent
} = require("../functions/inlineCardPublication.js");

test("stale inline card edits are skipped and current edits are serialized", async () => {
    const first = beginInlineCardPublication("source-message");
    let releaseFirstEdit;
    const entered = new Promise(resolve => { releaseFirstEdit = resolve; });
    const firstEdit = editInlineCard("reply-message", first, async () => {
        await entered;
        return "old";
    });

    await new Promise(resolve => setImmediate(resolve));
    const current = beginInlineCardPublication("source-message");
    assert.equal(isInlineCardPublicationCurrent(first), false);

    let currentEditStarted = false;
    const secondEdit = editInlineCard("reply-message", current, async () => {
        currentEditStarted = true;
        return "new";
    });
    assert.equal(currentEditStarted, false);
    releaseFirstEdit();

    const [oldResult, newResult] = await Promise.all([firstEdit, secondEdit]);
    assert.equal(oldResult.published, true);
    assert.equal(newResult.published, true);
    assert.equal(newResult.value, "new");
    assert.equal(currentEditStarted, true);
});

test("an inline card edit that starts after a newer source revision is skipped", async () => {
    const stale = beginInlineCardPublication("another-source");
    const current = beginInlineCardPublication("another-source");
    let edited = false;
    const result = await editInlineCard("another-reply", stale, async () => {
        edited = true;
    });

    assert.equal(result.published, false);
    assert.equal(edited, false);
    assert.equal(isInlineCardPublicationCurrent(current), true);
});

test("a current inline card deletion runs after an already-started component edit", async () => {
    const first = beginInlineCardPublication("deleting-source");
    let releaseEdit;
    const entered = new Promise(resolve => { releaseEdit = resolve; });
    const operations = [];
    const componentEdit = editInlineCard("deleting-reply", first, async () => {
        operations.push("edit");
        await entered;
    });

    await new Promise(resolve => setImmediate(resolve));
    const current = beginInlineCardPublication("deleting-source");
    const deletion = deleteInlineCard("deleting-reply", current, async () => {
        operations.push("delete");
    });
    releaseEdit();

    const [editResult, deleteResult] = await Promise.all([componentEdit, deletion]);
    assert.equal(editResult.published, true);
    assert.equal(deleteResult.published, true);
    assert.deepEqual(operations, ["edit", "delete"]);
});
