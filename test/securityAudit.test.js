const assert = require("node:assert/strict");
const test = require("node:test");

const config = require("../config.js");
const configExample = require("../config_example.js");
const { buildDmCommands } = require("../bot/commands.js");
const { exportConfig, importConfig, sanitizeConfig } = require("../functions/configTransfer.js");
const { handleContribScoresRequest } = require("../functions/contribs.js");

test("ADMIN_USER_IDS example default is empty without constraining deployment configuration", () => {
    assert.ok(Array.isArray(config.ADMIN_USER_IDS));
    assert.deepEqual(configExample.ADMIN_USER_IDS, []);
});

test("deployment-disabled commands are not registered in private contexts", () => {
    const privateCommandNames = new Set(buildDmCommands().map(command => command.name));
    for (const [name, enabled] of Object.entries(config.COMMANDS)) {
        if (enabled === false) assert.equal(privateCommandNames.has(name), false, `/${name} should stay disabled`);
    }
});

test("configTransfer preserves empty distribution, frequency bounds, requestStaggerMs, and query articlePath", () => {
    const sanitized = sanitizeConfig({
        tracker: {
            frequency: 1000,
            distribution: {}
        },
        eventTracker: {
            requestStaggerMs: 5000,
            distribution: {}
        },
        customWikis: {
            mywiki: {
                name: "My Wiki",
                baseUrl: "https://example.com",
                apiEndpoint: "https://example.com/api.php",
                articlePath: "https://example.com/index.php?title=$1"
            }
        }
    });

    assert.equal(sanitized.tracker.frequency, 1000);
    assert.deepEqual(sanitized.tracker.distribution, {});
    assert.equal(sanitized.eventTracker.requestStaggerMs, undefined);
    assert.deepEqual(sanitized.eventTracker.distribution, {});
    assert.equal(sanitized.customWikis.mywiki.articlePath, "https://example.com/index.php?title=");

    const roundTrip = importConfig(exportConfig(sanitized));
    assert.equal(roundTrip.tracker.frequency, 1000);
    assert.equal(roundTrip.eventTracker.requestStaggerMs, undefined);
});

test("handleContribScoresRequest defers before support check and respects already-deferred interactions", async () => {
    const calls = [];
    const interaction = {
        deferred: true,
        replied: false,
        guildId: "123456789012345678",
        options: { getString: () => null, getBoolean: () => false },
        deferReply: async () => { calls.push("deferReply"); },
        reply: async () => { calls.push("reply"); },
        editReply: async (payload) => { calls.push(["editReply", payload.content]); }
    };

    await handleContribScoresRequest(interaction, {
        toggleContribScore: true,
        WIKIS: {},
        buildPageEmbed: () => ({}),
        botToAuthorMap: new Map(),
        pruneMap: () => {},
        category: "7",
        wikiConfig: null
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "editReply");
    assert.match(calls[0][1], /Unknown wiki/);
});
