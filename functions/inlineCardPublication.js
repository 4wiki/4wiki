const revisions = new Map();
const publishedRevisions = new Map();
const editQueues = new Map();
const cardPublications = new Map();
const activePublications = new Map();
const MAX_TRACKED_REVISIONS = 1000;
let nextRevision = 0n;

function beginInlineCardPublication(sourceMessageId) {
    const sourceId = String(sourceMessageId || "");
    const revision = ++nextRevision;
    revisions.delete(sourceId);
    revisions.set(sourceId, revision);
    activePublications.set(sourceId, (activePublications.get(sourceId) || 0) + 1);
    while (revisions.size > MAX_TRACKED_REVISIONS) {
        const evictableSource = [...revisions.keys()].find(key => !activePublications.has(key));
        if (evictableSource === undefined) break;
        revisions.delete(evictableSource);
        publishedRevisions.delete(evictableSource);
    }
    return { sourceMessageId: sourceId, revision };
}

function cancelInlineCardPublication(publication) {
    if (!publication || !isInlineCardPublicationCurrent(publication)) return false;
    const sourceId = String(publication.sourceMessageId);
    const publishedRevision = publishedRevisions.get(sourceId);
    if (publishedRevision === undefined) revisions.delete(sourceId);
    else revisions.set(sourceId, publishedRevision);
    return true;
}

function finishInlineCardPublication(publication) {
    if (!publication) return;
    const sourceId = String(publication.sourceMessageId);
    const activeCount = activePublications.get(sourceId) || 0;
    if (activeCount <= 1) activePublications.delete(sourceId);
    else activePublications.set(sourceId, activeCount - 1);
    while (revisions.size > MAX_TRACKED_REVISIONS) {
        const evictableSource = [...revisions.keys()].find(key => !activePublications.has(key));
        if (evictableSource === undefined) break;
        revisions.delete(evictableSource);
        publishedRevisions.delete(evictableSource);
    }
}

function isInlineCardPublicationCurrent(publication) {
    return !publication ||
        revisions.get(String(publication.sourceMessageId)) === publication.revision;
}

function recordPublishedRevision(sourceMessageId, revision) {
    const sourceId = String(sourceMessageId);
    const publishedRevision = publishedRevisions.get(sourceId);
    if (publishedRevision === undefined || revision >= publishedRevision) {
        publishedRevisions.set(sourceId, revision);
    }
}

async function publishInlineCardOperation(messageId, publication, write) {
    if (!publication) return { published: true, value: await write() };
    const key = String(messageId || "");
    const previous = editQueues.get(key) || Promise.resolve();
    const queuedOperation = previous.catch(() => {}).then(async () => {
        if (!isInlineCardPublicationCurrent(publication)) return { published: false, value: null };
        const value = await write();
        recordPublishedRevision(publication.sourceMessageId, publication.revision);
        return { published: true, value };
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

function setInlineCardPublication(messageId, publication) {
    if (!publication) return;
    const key = String(messageId || "");
    cardPublications.delete(key);
    cardPublications.set(key, publication);
    recordPublishedRevision(publication.sourceMessageId, publication.revision);
    while (cardPublications.size > MAX_TRACKED_REVISIONS) {
        cardPublications.delete(cardPublications.keys().next().value);
    }
}

function advanceInlineCardPublication(messageId, publication) {
    if (!publication) return;
    const sourceId = publication.sourceMessageId;
    for (const [cardId, cardPublication] of cardPublications) {
        if (cardPublication?.sourceMessageId === sourceId) {
            cardPublications.set(cardId, publication);
        }
    }
    setInlineCardPublication(messageId, publication);
}

function getInlineCardPublication(messageId) {
    return cardPublications.get(String(messageId || "")) || null;
}

module.exports = {
    beginInlineCardPublication,
    cancelInlineCardPublication,
    finishInlineCardPublication,
    isInlineCardPublicationCurrent,
    editInlineCard,
    deleteInlineCard,
    setInlineCardPublication,
    advanceInlineCardPublication,
    getInlineCardPublication
};
