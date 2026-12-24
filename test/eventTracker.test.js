const assert = require("node:assert/strict");
const test = require("node:test");

const {
    scheduledEventsCache,
    getEventBatch,
    getGames,
    formatTimeShift,
    announcementEntry,
    eventFromAnnouncement,
    buildEventComponents,
    buildDiscordEventEditPatch,
    detectUserModifiedFields,
    discordEventLockedFields,
    discordEventSnapshot,
    getGuildEventMap,
    readEventMapping,
    writeEventMapping,
    reconcileDiscordEvents
} = require("../functions/eventTracker.js");
const { GuildScheduledEventStatus } = require("discord.js");

function stubRobloxImages() {
    const original = globalThis.fetch;
    globalThis.fetch = async (url) => {
        const target = String(url);
        if (target.startsWith("https://thumbnails.roblox.com/v1/")) {
            const mediaId = new URL(target).searchParams.get("assetIds") || "icon";
            return {
                ok: true,
                status: 200,
                statusText: "OK",
                json: async () => ({
                    data: [{ state: "Completed", imageUrl: `https://rbxcdn.test/${mediaId}.png` }]
                })
            };
        }
        if (target.startsWith("https://rbxcdn.test/")) {
            const bytes = Buffer.from(`image-bytes:${target}`);
            return {
                ok: true,
                status: 200,
                statusText: "OK",
                headers: { get: (key) => (key.toLowerCase() === "content-type" ? "image/png" : null) },
                arrayBuffer: async () => Uint8Array.from(bytes).buffer
            };
        }
        return original(url);
    };
    return () => { globalThis.fetch = original; };
}

test("explicit guild event routes replace same-guild operator fallback routes", () => {
    const client = {
        channels: {
            cache: new Map([
                ["operator-same", { guildId: "guild-a" }],
                ["operator-other", { guildId: "guild-b" }]
            ])
        }
    };
    const games = getGames(client, {
        eventRoutes: new Map([["guild-event", { universes: ["3"], ownerGuildId: "guild-a" }]]),
        trackerRoutes: new Map([
            ["operator-same", { universes: ["1"], ownerGuildId: null }],
            ["operator-other", { universes: ["2"], ownerGuildId: null }]
        ])
    });
    assert.deepEqual(games.map(game => [game.channelId, game.universeId]), [
        ["operator-other", "2"],
        ["guild-event", "3"]
    ]);
});

test("event responses must have an array data field before replacing the snapshot", () => {
    assert.deepEqual(getEventBatch({ data: [] }), []);
    assert.throws(() => getEventBatch({}), /data must be an array/);
    assert.throws(() => getEventBatch({ data: {} }), /data must be an array/);
});

function makeDiscordEvent(overrides = {}) {
    const start = Date.now() - 60 * 60 * 1000;
    return {
        id: "discord-event-1",
        name: "Roblox event",
        description: "Old description",
        status: GuildScheduledEventStatus.Active,
        scheduledStartTimestamp: start,
        scheduledEndTimestamp: start + 3 * 60 * 60 * 1000,
        entityMetadata: { location: "https://www.roblox.com/events/123" },
        image: "old-cover-hash",
        ...overrides
    };
}

function makeGuild(discordEvent, auditEntries = []) {
    const edits = [];
    const creates = [];
    const events = new Map(discordEvent ? [[discordEvent.id, discordEvent]] : []);
    const guild = {
        id: "guild-1",
        client: { user: { id: "bot-1" } },
        scheduledEvents: {
            async fetch() { return new Map(events); },
            async create(options) {
                const created = {
                    id: "created-event-1",
                    name: options.name,
                    description: options.description,
                    status: GuildScheduledEventStatus.Scheduled,
                    scheduledStartTimestamp: options.scheduledStartTime.getTime(),
                    scheduledEndTimestamp: options.scheduledEndTime.getTime(),
                    entityMetadata: { location: options.entityMetadata.location },
                    image: options.image ? "created-cover-hash" : null
                };
                creates.push(options);
                events.set(created.id, created);
                return created;
            },
            async edit(id, patch) {
                edits.push({ id, patch });
                const current = events.get(id);
                const updated = {
                    ...current,
                    name: patch.name !== undefined ? patch.name : current.name,
                    description: patch.description !== undefined ? patch.description : current.description,
                    scheduledStartTimestamp: patch.scheduledStartTime
                        ? patch.scheduledStartTime.getTime()
                        : current.scheduledStartTimestamp,
                    scheduledEndTimestamp: patch.scheduledEndTime
                        ? patch.scheduledEndTime.getTime()
                        : current.scheduledEndTimestamp,
                    entityMetadata: patch.entityMetadata
                        ? { ...current.entityMetadata, ...patch.entityMetadata }
                        : current.entityMetadata,
                    image: patch.image ? `hash:${Buffer.from(patch.image).toString("base64").slice(-16)}` : current.image
                };
                events.set(id, updated);
                return updated;
            }
        },
        async fetchAuditLogs() {
            return { entries: new Map(auditEntries.map((entry, i) => [i, entry])) };
        }
    };
    return { guild, edits, creates, events };
}

function robloxEvent(overrides = {}) {
    const start = Date.now() - 60 * 60 * 1000;
    return {
        id: "123",
        title: "Roblox event",
        subtitle: "Tagline",
        description: "New description",
        eventTime: {
            startUtc: new Date(start).toISOString(),
            endUtc: new Date(start + 3 * 60 * 60 * 1000).toISOString()
        },
        thumbnails: [{ rank: 0, mediaId: "media-new" }],
        ...overrides
    };
}

function componentText(components) {
    const json = components.map(c => c.toJSON?.()).filter(Boolean);
    const all = json.flatMap(c => [c, ...(c.components ?? [])]);
    const node = all.find(c => c?.type === 10 && c.content?.includes("Starts"));
    return node ? node.content : JSON.stringify(json);
}

test("formatTimeShift reports minutes and days, earlier or later", () => {
    const base = "2026-12-24T12:00:00Z";
    assert.equal(formatTimeShift(base, "2026-12-24T11:30:00Z"), "(30 minutes earlier)");
    assert.equal(formatTimeShift(base, "2026-12-24T12:15:00Z"), "(15 minutes later)");
    assert.equal(formatTimeShift(base, "2026-12-24T12:01:00Z"), "(1 minute later)");
    assert.equal(formatTimeShift(base, "2026-12-24T12:00:20Z"), "(1 minute later)");
    assert.equal(formatTimeShift(base, "2026-12-26T12:00:00Z"), "(2 days later)");
    assert.equal(formatTimeShift(base, "2026-12-23T12:00:00Z"), "(1 day earlier)");
    assert.equal(formatTimeShift(base, base), "");
    assert.equal(formatTimeShift(null, base), "");
});

test("Event updated cards append the shift after each changed unix timestamp", () => {
    const previousStartUtc = "2026-12-24T12:00:00Z";
    const startUtc = "2026-12-24T12:45:00Z";
    const previousEndUtc = "2026-12-24T15:00:00Z";
    const endUtc = "2026-12-24T14:00:00Z";
    const robloxEvent = {
        id: "123",
        title: "Rescheduled event",
        subtitle: "Tagline",
        description: "Details",
        eventTime: { startUtc, endUtc }
    };
    const entry = announcementEntry(
        robloxEvent,
        "Event updated",
        null,
        false,
        "999",
        { startUtc: previousStartUtc, endUtc: previousEndUtc }
    );
    const components = buildEventComponents(eventFromAnnouncement(entry), entry.status, null, null);
    const text = componentText(components);
    const startStamp = `<t:${Math.floor(new Date(startUtc).getTime() / 1000)}:R>`;
    const endStamp = `<t:${Math.floor(new Date(endUtc).getTime() / 1000)}:R>`;
    assert.match(text, new RegExp(`${startStamp} \\(45 minutes later\\)`));
    assert.match(text, new RegExp(`${endStamp} \\(60 minutes earlier\\)`));

    // New event cards have no previous timestamp to compare against.
    const fresh = announcementEntry(robloxEvent, "New event", null, false, "999");
    assert.equal(componentText(buildEventComponents(eventFromAnnouncement(fresh), fresh.status, null, null)).includes("earlier"), false);
});

test("buildDiscordEventEditPatch allows description and cover edits on active events but not past start times", () => {
    const discordEvent = makeDiscordEvent();
    const options = {
        name: "Updated name",
        description: "New tagline",
        scheduledStartTime: new Date(discordEvent.scheduledStartTimestamp),
        scheduledEndTime: new Date(discordEvent.scheduledEndTimestamp + 60 * 60 * 1000),
        entityMetadata: { location: discordEvent.entityMetadata.location }
    };
    const patch = buildDiscordEventEditPatch(discordEvent, options, new Set(), Date.now());
    assert.deepEqual(patch, {
        name: "Updated name",
        description: "New tagline",
        scheduledEndTime: options.scheduledEndTime
    });

    // If Roblox moved the start into the future, the active event can be corrected.
    const futureStart = new Date(Date.now() + 60 * 60 * 1000);
    const movedPatch = buildDiscordEventEditPatch(
        discordEvent,
        { ...options, scheduledStartTime: futureStart },
        new Set()
    );
    assert.deepEqual(movedPatch.scheduledStartTime, futureStart);
});

test("detectUserModifiedFields locks only the fields changed on Discord", () => {
    const discordEvent = makeDiscordEvent({
        description: "User wrote this",
        image: "user-uploaded-cover"
    });
    const mapped = {
        id: discordEvent.id,
        image: "media-old",
        synced: {
            name: discordEvent.name,
            description: "Old description",
            startMs: discordEvent.scheduledStartTimestamp,
            endMs: discordEvent.scheduledEndTimestamp,
            location: discordEvent.entityMetadata.location,
            imageHash: "old-cover-hash"
        },
        locked: []
    };
    assert.deepEqual(detectUserModifiedFields(discordEvent, mapped), ["description", "image"]);
    const locked = discordEventLockedFields(discordEvent, mapped, new Set(["name"]));
    assert.deepEqual([...locked].sort(), ["description", "image", "name"]);
});

test("reconcileDiscordEvents updates an active event's tagline and cover from Roblox", async () => {
    const restoreFetch = stubRobloxImages();
    scheduledEventsCache.clear();
    try {
        const discordEvent = makeDiscordEvent({ description: "Old tagline", image: "old-cover" });
        const { guild, edits } = makeGuild(discordEvent);
        const mapping = {};
        const event = robloxEvent({ description: "New tagline", thumbnails: [{ rank: 0, mediaId: "media-new" }] });

        await reconcileDiscordEvents(guild, [event], mapping, "999");

        assert.equal(edits.length, 1);
        assert.equal(edits[0].patch.description, "New tagline");
        assert.match(edits[0].patch.image, /^data:image\/png;base64,/);
        assert.equal(edits[0].patch.scheduledStartTime, undefined);

        const saved = readEventMapping(mapping, event.id);
        assert.equal(saved.image, "https://rbxcdn.test/media-new.png");
        assert.equal(saved.synced.description, "New tagline");
        assert.equal(saved.imageHash, `hash:${Buffer.from(edits[0].patch.image).toString("base64").slice(-16)}`);

        // A second poll with the same Roblox data does not edit again.
        await reconcileDiscordEvents(guild, [event], mapping, "999");
        assert.equal(edits.length, 1);
    } finally {
        restoreFetch();
    }
});

test("reconcileDiscordEvents never overwrites fields a user modified on Discord", async () => {
    const restoreFetch = stubRobloxImages();
    scheduledEventsCache.clear();
    try {
        const start = Date.now() - 60 * 60 * 1000;
        const discordEvent = makeDiscordEvent({
            name: "Name set by a moderator",
            description: "Description set by a moderator",
            image: "moderator-cover",
            scheduledStartTimestamp: start,
            scheduledEndTimestamp: start + 4 * 60 * 60 * 1000,
            status: GuildScheduledEventStatus.Scheduled
        });
        const { guild, edits } = makeGuild(discordEvent);
        const mapping = {};
        const event = robloxEvent({ thumbnails: [{ rank: 0, mediaId: "media-new" }] });
        // First poll adopts the existing Discord event and records its baseline.
        await reconcileDiscordEvents(guild, [event], mapping, "999");
        // No edits expected: the Roblox event matches the adopted baseline except dates/image.

        const botBaseline = makeDiscordEvent({
            name: "Name set by a moderator",
            description: "Bot description",
            image: "bot-cover",
            scheduledStartTimestamp: start,
            scheduledEndTimestamp: start + 4 * 60 * 60 * 1000,
            status: GuildScheduledEventStatus.Scheduled
        });
        writeEventMapping(mapping, event.id, discordEvent.id, "media-new", {
            synced: discordEventSnapshot(botBaseline),
            imageHash: "bot-cover",
            locked: []
        });

        // A moderator changes the cover and description; Roblox also changes
        // the title and end time. Only the unlocked fields may be edited.
        const modifiedOnDiscord = {
            ...botBaseline,
            description: "Another manual tagline",
            image: "another-manual-cover"
        };
        guild.scheduledEvents.fetch = async () => new Map([[modifiedOnDiscord.id, modifiedOnDiscord]]);
        const nextEvent = robloxEvent({
            title: "Brand new Roblox title",
            thumbnails: [{ rank: 0, mediaId: "media-even-newer" }],
            eventTime: {
                startUtc: new Date(start).toISOString(),
                endUtc: new Date(start + 5 * 60 * 60 * 1000).toISOString()
            }
        });
        await reconcileDiscordEvents(guild, [nextEvent], mapping, "999");

        const lastPatch = edits.at(-1)?.patch;
        assert.ok(lastPatch, "should still sync unlocked fields");
        assert.equal(lastPatch.name, "Brand new Roblox title");
        assert.equal(lastPatch.description, undefined);
        assert.equal(lastPatch.image, undefined);
        assert.ok(lastPatch.scheduledEndTime);
        const finalMapping = readEventMapping(mapping, event.id);
        assert.ok(finalMapping.locked.includes("description"));
        assert.ok(finalMapping.locked.includes("image"));
    } finally {
        restoreFetch();
    }
});

test("reconcileDiscordEvents respects audit-log edits made before snapshot tracking", async () => {
    const restoreFetch = stubRobloxImages();
    scheduledEventsCache.clear();
    try {
        const start = Date.now() - 60 * 60 * 1000;
        const discordEvent = makeDiscordEvent({
            status: GuildScheduledEventStatus.Scheduled,
            description: "Manual",
            scheduledStartTimestamp: start,
            scheduledEndTimestamp: start + 3 * 60 * 60 * 1000
        });
        const auditEntries = [
            {
                targetId: discordEvent.id,
                executorId: "human-1",
                changes: [{ key: "description" }, { key: "image_hash" }]
            }
        ];
        const { guild, edits } = makeGuild(discordEvent, auditEntries);
        const mapping = {};
        const event = robloxEvent({
            description: "Roblox new description",
            eventTime: {
                startUtc: new Date(start).toISOString(),
                endUtc: new Date(start + 3 * 60 * 60 * 1000).toISOString()
            }
        });

        await reconcileDiscordEvents(guild, [event], mapping, "999");
        assert.equal(edits.length, 0);
        const saved = readEventMapping(mapping, event.id);
        assert.ok(saved.locked.includes("description"));
        assert.ok(saved.locked.includes("image"));
    } finally {
        restoreFetch();
    }
});

test("getGuildEventMap and writeEventMapping keep legacy state readable", () => {
    const record = { discordEvents: { "123": "discord-event-1" } };
    const map = getGuildEventMap(record, "guild-1");
    assert.deepEqual(readEventMapping(map, "123"), {
        id: "discord-event-1",
        image: null,
        imageHash: null,
        synced: null,
        locked: []
    });
    writeEventMapping(map, "123", "discord-event-1", "image-key", { locked: ["image"] });
    assert.equal(readEventMapping(map, "123").locked[0], "image");
});
