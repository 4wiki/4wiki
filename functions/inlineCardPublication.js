const revisions = new Map();
const editQueues = new Map();
const MAX_TRACKED_REVISIONS = 1000;

function beginInlineCardPublication(sourceMessageId) {
    const sourceId = String(sourceMessageId || "");
    const revision = (revisions.get(sourceId) || 0) + 1;
    revisions.delete(sourceId);
    revisions.set(sourceId, revision);
    while (revisions.size > MAX_TRACKED_REVISIONS) {
        revisions.delete(revisions.keys().next().value);
    }
    return { sourceMessageId: sourceId, revision };
}

function isInlineCardPublicationCurrent(publication) {
    return !publication ||
        revisions.get(String(publication.sourceMessageId)) === publication.revision;
}

async function publishInlineCardOperation(messageId, publication, write) {
    if (!publication) return { published: true, value: await write() };
    const key = String(messageId || "");
    const previous = editQueues.get(key) || Promise.resolve();
    const queuedOperation = previous.catch(() => {}).then(async () => {
        if (!isInlineCardPublicationCurrent(publication)) return { published: false, value: null };
        return { published: true, value: await write() };
    });
    editQueues.set(key, queuedOperation);
    try {
        return await queuedOperation;
    } finally {
        if (editQueues.get(key) === queuedOperation) editQueues.delete(key);
    }
}

function editInlineCard(messageId, publication, edit) {
    return publishInlineCardOperation(messageId, publication, edit);
}

function deleteInlineCard(messageId, publication, remove) {
    return publishInlineCardOperation(messageId, publication, remove);
}

module.exports = {
    beginInlineCardPublication,
    isInlineCardPublicationCurrent,
    editInlineCard,
    deleteInlineCard
};
