const assert = require("node:assert/strict");
const test = require("node:test");
const {
    beginInlineCardPublication,
    cancelInlineCardPublication,
    editInlineCard,
    deleteInlineCard,
    finishInlineCardPublication,
    isInlineCardPublicationCurrent,
    setInlineCardPublication,
    advanceInlineCardPublication,
    getInlineCardPublication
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

test("a source revision never repeats after its entry is evicted", () => {
    const original = beginInlineCardPublication("source-a");
    finishInlineCardPublication(original);
    for (let index = 0; index < 1000; index++) {
        const unrelated = beginInlineCardPublication(`unrelated-${index}`);
        finishInlineCardPublication(unrelated);
    }

    const updated = beginInlineCardPublication("source-a");
    assert.equal(isInlineCardPublicationCurrent(original), false);
    assert.equal(isInlineCardPublicationCurrent(updated), true);
    finishInlineCardPublication(updated);
});

test("pending source revisions survive unrelated revision churn", () => {
    const pending = beginInlineCardPublication("pending-source");
    for (let index = 0; index < 1000; index++) {
        const unrelated = beginInlineCardPublication(`pending-unrelated-${index}`);
        finishInlineCardPublication(unrelated);
    }

    assert.equal(isInlineCardPublicationCurrent(pending), true);
    finishInlineCardPublication(pending);
});

test("an older card publication cannot replace a newer published revision", async () => {
    const older = beginInlineCardPublication("racing-card-source");
    finishInlineCardPublication(older);
    const newer = beginInlineCardPublication("racing-card-source");

    setInlineCardPublication("newer-reply", newer);
    setInlineCardPublication("older-reply", older);

    assert.equal(cancelInlineCardPublication(newer), true);
    assert.equal(isInlineCardPublicationCurrent(newer), true);
    assert.equal(cancelInlineCardPublication(older), false);
    finishInlineCardPublication(newer);
    finishInlineCardPublication(older);
});

test("cancelling an unpublished revision restores the prior card generation", () => {
    const displayed = beginInlineCardPublication("cancel-source");
    setInlineCardPublication("cancel-reply", displayed);
    finishInlineCardPublication(displayed);
    const replacement = beginInlineCardPublication("cancel-source");
    const newerReplacement = beginInlineCardPublication("cancel-source");
    assert.equal(isInlineCardPublicationCurrent(displayed), false);

    assert.equal(cancelInlineCardPublication(newerReplacement), true);
    assert.equal(isInlineCardPublicationCurrent(displayed), true);
    assert.equal(cancelInlineCardPublication(replacement), false);
    finishInlineCardPublication(newerReplacement);
    finishInlineCardPublication(replacement);
});

test("advancing a source publication updates sibling cards", () => {
    const original = beginInlineCardPublication("sibling-source");
    setInlineCardPublication("first-sibling", original);
    setInlineCardPublication("second-sibling", original);

    const updated = beginInlineCardPublication("sibling-source");
    advanceInlineCardPublication("first-sibling", updated);

    assert.equal(getInlineCardPublication("first-sibling"), updated);
    assert.equal(getInlineCardPublication("second-sibling"), updated);
    finishInlineCardPublication(original);
    finishInlineCardPublication(updated);
});

test("cancelling a replacement restores a card revision published while it was pending", async () => {
    const displayed = beginInlineCardPublication("racing-cancel-source");
    setInlineCardPublication("racing-cancel-reply", displayed);
    finishInlineCardPublication(displayed);
    const firstReplacement = beginInlineCardPublication("racing-cancel-source");
    let releaseWrite;
    const writeStarted = new Promise(resolve => {
        releaseWrite = resolve;
    });
    const write = editInlineCard("racing-cancel-reply", firstReplacement, async () => {
        await writeStarted;
    });
    await new Promise(resolve => setImmediate(resolve));

    const failedReplacement = beginInlineCardPublication("racing-cancel-source");
    releaseWrite();
    await write;
    assert.equal(cancelInlineCardPublication(failedReplacement), true);
    assert.equal(isInlineCardPublicationCurrent(firstReplacement), true);
    finishInlineCardPublication(failedReplacement);
    finishInlineCardPublication(firstReplacement);
});
