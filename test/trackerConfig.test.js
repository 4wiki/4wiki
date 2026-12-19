const assert = require("node:assert/strict");
const test = require("node:test");

const { migrateSavedConfig } = require("../functions/serverConfig.js");
const { exportConfig, importConfig } = require("../functions/configTransfer.js");
const { normalizeGame } = require("../functions/tracker.js");
const { formatInlineCode, formatMarkdownLink } = require("../functions/utils.js");
const {
    foldLegacyTrackerRoutes,
    formatTrackerAspect,
    mergeAspectChannels,
    trackerUnionEntries,
    trackerUniversesEdited,
    eventChannelsUnchanged
} = require("../bot/adminPanel.js");

const GUILD = "123456789012345678";
const CHANNEL_A = "111111111111111111";
const CHANNEL_B = "222222222222222222";

test("legacy universe entries are migrated in the tracker and the event tracker", () => {
    const config = {
        [GUILD]: {
            name: "keep me",
            tracker: {
                frequency: 500000,
                distribution: {
                    [CHANNEL_A]: [
                        { universeId: "10", update: false, visit: true, ping: true },
                        { universeId: "11", ping: false }
                    ]
                }
            },
            eventTracker: {
                distribution: {
                    [CHANNEL_B]: [{ universeId: "12", update: false }]
                }
            }
        }
    };

    assert.equal(migrateSavedConfig(config), true);

    const entry = config[GUILD];
    // unrelated settings are untouched.
    assert.equal(entry.name, "keep me");
    assert.equal(entry.tracker.frequency, 500000);

    const [first, second] = entry.tracker.distribution[CHANNEL_A];
    assert.equal(first.id, "10");
    assert.equal(first.universeId, undefined);
    assert.equal(first.updateSet, false);
    assert.equal(first.visitSet, true);
    assert.equal(first.updatePing, true);
    assert.equal(first.visitPing, true);
    assert.equal(first.update, undefined);
    assert.equal(first.visit, undefined);
    // ping stays: the event tracker reads it for shared routes.
    assert.equal(first.ping, true);
    assert.equal(second.id, "11");
    assert.equal(second.updatePing, false);

    assert.equal(entry.eventTracker.distribution[CHANNEL_B][0].id, "12");
    assert.equal(entry.eventTracker.distribution[CHANNEL_B][0].updateSet, false);

    // running again changes nothing.
    assert.equal(migrateSavedConfig(config), false);
});

test("export and import keep every tracker setting", () => {
    const saved = {
        tracker: {
            frequency: 500000,
            updatePingAfterMs: 7200000,
            distribution: {
                [CHANNEL_A]: [
                    { universeId: "10", updateSet: false, visitPing: true, frequency: 1000000, rootPlaceOnly: true },
                    { universeId: "11", ping: false, update: false }
                ]
            },
            visitChannels: [CHANNEL_A],
            updateChannels: [],
            roleId: CHANNEL_B
        },
        eventTracker: {
            visibility: "Private",
            intervalMs: 300000,
            distribution: { [CHANNEL_B]: [{ universeId: "12", visit: true }] }
        },
        visitPingRoleId: "333333333333333333"
    };

    const imported = importConfig(exportConfig(saved));

    assert.equal(imported.visitPingRoleId, "333333333333333333");
    assert.deepEqual(imported.tracker.visitChannels, [CHANNEL_A]);
    // an empty aspect list is a real choice and must survive.
    assert.deepEqual(imported.tracker.updateChannels, []);
    assert.equal(imported.tracker.roleId, CHANNEL_B);

    const [first, second] = imported.tracker.distribution[CHANNEL_A];
    assert.equal(first.id, "10");
    assert.equal(first.universeId, undefined);
    assert.equal(first.rootPlaceOnly, true);
    assert.equal(first.updateSet, false);
    assert.equal(first.visitPing, true);
    assert.equal(first.frequency, 1000000);
    assert.equal(second.id, "11");
    assert.equal(second.ping, false);
    // legacy update/visit fields keep their meaning.
    assert.equal(second.updateSet, false);

    assert.equal(imported.eventTracker.visibility, "private");
    assert.equal(imported.eventTracker.distribution[CHANNEL_B][0].visitSet, true);
});

test("legacy channelId/universeId routes stay visible", () => {
    assert.deepEqual(
        foldLegacyTrackerRoutes({ universeId: ["10", "11"], channelId: [CHANNEL_A] }),
        { [CHANNEL_A]: ["10", "11"] }
    );
    assert.deepEqual(
        foldLegacyTrackerRoutes({ universeId: "10", channelId: CHANNEL_A }),
        { [CHANNEL_A]: ["10"] }
    );
    // a saved distribution wins over the legacy arrays.
    assert.deepEqual(
        foldLegacyTrackerRoutes({ distribution: { [CHANNEL_B]: ["12"] }, universeId: "10", channelId: CHANNEL_A }),
        { [CHANNEL_B]: ["12"] }
    );
});

test("channel lists keep channels past the select cap", () => {
    const distribution = {};
    for (let i = 0; i < 30; i++) distribution[String(i).padStart(18, "0")] = [`${i + 1}`];
    const channels = Object.keys(distribution);
    assert.equal(channels.length, 30);
    const selected = channels.slice(0, 25);

    // a never-restricted aspect keeps every route.
    assert.deepEqual(mergeAspectChannels(selected, undefined, distribution), channels);

    // a saved list keeps its hidden channels but drops a deselected visible one.
    const merged = mergeAspectChannels([selected[0]], [selected[0], selected[1], channels[27]], distribution);
    assert.deepEqual(merged, [selected[0], channels[27]]);

    // matching the visible channels counts as unchanged even with 30 saved.
    assert.equal(eventChannelsUnchanged(selected, distribution), true);
    assert.equal(eventChannelsUnchanged([], distribution), false);
    assert.equal(eventChannelsUnchanged([channels[0], channels[1]], distribution), false);
});

test("the universe union keeps one entry per universe", () => {
    const union = trackerUnionEntries({
        a: ["1", { universeId: "2", ping: false }],
        b: [{ universeId: "1", frequency: 5 }]
    });
    assert.equal(union.length, 2);
    assert.equal(union[0].id, "1");
    assert.equal(union[1].id, "2");
    assert.equal(union[1].ping, false);
});

test("the update aspect shows rootPlaceOnly and the visit aspect leaves it alone", () => {
    const distribution = { a: [{ id: "10", rootPlaceOnly: true, visitPing: true }] };
    assert.deepEqual(JSON.parse(formatTrackerAspect(distribution, "update")), [{ id: "10", rootPlaceOnly: true }]);
    assert.deepEqual(JSON.parse(formatTrackerAspect(distribution, "visit")), [{ id: "10", visitPing: true }]);
});

test("rootPlaceOnly is read from the entry and legacy ids still resolve", () => {
    assert.equal(normalizeGame("123", { id: "10", rootPlaceOnly: true }).rootPlaceOnly, true);
    assert.equal(normalizeGame("123", "10").rootPlaceOnly, false);
    assert.equal(normalizeGame("123", { universeId: "10" }).universeId, "10");
});

test("titles with square brackets are shown as code instead of links", () => {
    assert.equal(formatMarkdownLink("Doors [Update]", "https://example.com"), "`Doors [Update]`");
    assert.equal(formatMarkdownLink("Plain title", "https://example.com"), "[Plain title](<https://example.com>)");
    // backticks in the title get a longer fence instead of breaking the code.
    assert.equal(formatInlineCode("a `b` c"), "``a `b` c``");
});

test("an untouched universe field is never applied back", () => {
    const distribution = {};
    for (let i = 0; i < 400; i++) {
        distribution[String(i).padStart(18, "0")] = [
            { universeId: String(1000000000 + i), visitPing: true, frequency: 1000 }
        ];
    }
    const shown = formatTrackerAspect(distribution, "visit");
    assert.ok(shown.length > 4000);

    // exactly what the text input holds when the field was not edited.
    assert.equal(trackerUniversesEdited(shown.slice(0, 4000), distribution, "visit"), false);
    // a real edit is applied.
    assert.equal(trackerUniversesEdited(shown.replace("visitPing", "visitPing "), distribution, "visit"), true);
});
