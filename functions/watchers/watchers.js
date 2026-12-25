// Shared Discord helpers for the watchers (deletion, talk pages, Twitter).

// unlock and unarchive a forum post if it was closed, so notifications can
// keep flowing.
async function ensureOpen(thread, label = "watcher") {
    try {
        if (thread.locked) await thread.setLocked(false);
        if (thread.archived) await thread.setArchived(false);
    } catch (err) {
        console.error(`${label}: failed to unlock/open forum post:`, err.message);
    }
}

// finds the post called `title` among the forum's active or archived posts,
// creating it when necessary. a stored post id is preferred.
async function resolveForumPost(client, forumChannel, {
    preferredId = null,
    title,
    starterMessage,
    label = "watcher"
} = {}) {
    if (preferredId) {
        try {
            const thread = await client.channels.fetch(preferredId);
            if (thread && thread.parentId === forumChannel.id) {
                await ensureOpen(thread, label);
                return thread;
            }
        } catch (err) {
            console.warn(`${label}: stored forum post not found, searching for it:`, err.message);
        }
    }

    const findIn = result => {
        // discord.js may return a Collection or a { threads } wrapper.
        const collection = result?.threads ?? result;
        return collection?.find?.(thread => thread.name === title) || null;
    };

    let found = null;
    try {
        found = findIn(await forumChannel.threads.fetchActive());
    } catch (err) {
        console.warn(`${label}: failed to fetch active forum posts:`, err.message);
    }

    if (!found) {
        try {
            found = findIn(await forumChannel.threads.fetchArchived({ limit: 50 }));
        } catch (err) {
            console.warn(`${label}: failed to fetch archived forum posts:`, err.message);
        }
    }

    if (found) {
        await ensureOpen(found, label);
        return found;
    }

    try {
        return await forumChannel.threads.create({
            name: title,
            message: { content: starterMessage }
        });
    } catch (err) {
        console.error(`${label}: failed to create forum post:`, err.message);
        return null;
    }
}

module.exports = { ensureOpen, resolveForumPost };
