const assert = require("node:assert/strict");
const test = require("node:test");

const config = require("../config.js");
const configExample = require("../config_example.js");
const { buildDmCommands, buildGuildCommands, getWikiChoicesFor } = require("../bot/commands.js");
const { getServerCommandEnabled, getServerConfig } = require("../functions/serverConfig.js");
const { getSavedState, setSavedState } = require("../functions/config/store.js");
const { exportConfig, importConfig, sanitizeConfig } = require("../functions/configTransfer.js");
const { handleContribScoresRequest } = require("../functions/contribs.js");
const { getModalCommands } = require("../bot/panel/shared.js");
const { getHeatmapConfig } = require("../functions/utils/heatmap/config.js");

test("ADMIN_USER_IDS example default is empty without constraining deployment configuration", () => {
    assert.ok(Array.isArray(config.ADMIN_USER_IDS));
    assert.deepEqual(configExample.ADMIN_USER_IDS, []);
});

test("deployment-disabled commands are not registered in private contexts", () => {
    const privateCommandNames = new Set(buildDmCommands().map(command => command.name));
    for (const name of Object.keys(config.COMMANDS)) {
        if (!getServerCommandEnabled(null, name)) {
            assert.equal(privateCommandNames.has(name), false, `/${name} should stay disabled`);
        }
    }
    assert.equal(privateCommandNames.has("parse"), getServerCommandEnabled(null, "parse"));
});

test("user-installed commands are available in guild contexts and parse accepts URL overrides", () => {
    const hadParseDefault = Object.hasOwn(config.editMe.default.commands, "parse");
    const previousParse = config.editMe.default.commands.parse;
    try {
        delete config.editMe.default.commands.parse;
        assert.equal(getServerCommandEnabled(null, "parse"), true);
        const parse = buildDmCommands().find(command => command.name === "parse");
        assert.ok(parse);
        assert.deepEqual(parse.contexts, [0, 1, 2]);
        assert.deepEqual(parse.integrationTypes, [0, 1]);

        for (const subcommandName of ["page", "file"]) {
            const subcommand = parse.options.find(option => option.name === subcommandName);
            const url = subcommand.options.find(option => option.name === "url");
            assert.equal(url?.autocomplete, true);
        }
    } finally {
        if (hadParseDefault) config.editMe.default.commands.parse = previousParse;
        else delete config.editMe.default.commands.parse;
    }
});

test("editcount and heatmap commands are gated by their separate features", () => {
    const guildId = "999999999999999997";
    const previousState = structuredClone(getSavedState());
    try {
        setSavedState({
            ...getSavedState(),
            [guildId]: {
                defaultWiki: "wikipedia-en"
            }
        });
        assert.equal(getServerCommandEnabled(guildId, "editcount"), false);
        assert.ok(!getModalCommands(guildId).includes("editcount"));
        let guildCommands = buildGuildCommands(guildId);
        assert.ok(guildCommands.some(command => command.name === "stats"));
        assert.ok(guildCommands.some(command => command.name === "docs"));
        assert.ok(!guildCommands.some(command => command.name === "editcount"));

        setSavedState({
            ...getSavedState(),
            [guildId]: {
                ...getSavedState()[guildId],
                heatmap: { enabled: true }
            }
        });
        assert.equal(getHeatmapConfig(guildId).enabled, true);
        assert.equal(getServerCommandEnabled(guildId, "editcount"), false);
        assert.ok(!getModalCommands(guildId).includes("editcount"));
        assert.ok(!buildGuildCommands(guildId).some(command => command.name === "editcount"));

        setSavedState({
            ...getSavedState(),
            [guildId]: {
                ...getSavedState()[guildId],
                features: { heatmaps: false }
            }
        });
        assert.equal(getHeatmapConfig(guildId).enabled, false);
        setSavedState({
            ...getSavedState(),
            [guildId]: {
                ...getSavedState()[guildId],
                features: { heatmaps: true }
            }
        });
        assert.equal(getHeatmapConfig(guildId).enabled, true);
        assert.equal(getServerCommandEnabled(guildId, "heatmap"), true);
        assert.ok(getModalCommands(guildId).includes("heatmap"));
        guildCommands = buildGuildCommands(guildId);
        const heatmap = guildCommands.find(command => command.name === "heatmap");
        assert.ok(heatmap);
        const otherWiki = "heatmap-choice-wiki";
        setSavedState({
            ...getSavedState(),
            [guildId]: {
                ...getSavedState()[guildId],
                wikis: ["wikipedia-en", otherWiki],
                customWikis: {
                    [otherWiki]: {
                        name: "Heatmap Choice Wiki",
                        baseUrl: "https://heatmap-choice.example",
                        apiEndpoint: "https://heatmap-choice.example/w/api.php",
                        articlePath: "https://heatmap-choice.example/wiki/"
                    }
                },
                heatmap: { crossWikiSupport: false }
            }
        });
        assert.ok(getWikiChoicesFor(guildId, "heatmap").some(choice => choice.value === otherWiki));
        assert.equal(heatmap.options.find(option => option.name === "username")?.autocomplete, true);
        assert.equal(heatmap.options.find(option => option.name === "ephemeral")?.required, false);
        assert.ok(!guildCommands.some(command => command.name === "editcount"));

        setSavedState({
            ...getSavedState(),
            [guildId]: {
                ...getSavedState()[guildId],
                features: { heatmaps: true, editCountNeue: true }
            }
        });
        assert.equal(getServerCommandEnabled(guildId, "editcount"), true);
        assert.ok(buildGuildCommands(guildId).some(command => command.name === "editcount"));
    } finally {
        setSavedState(previousState);
    }
});

test("saved guild command enables override global command defaults, and explicit editMe defaults remain effective", () => {
    const guildId = "999999999999999998";
    const previousCommands = config.COMMANDS.random;
    const previousState = structuredClone(getSavedState());
    const hadParseDefault = Object.hasOwn(config.editMe.default.commands, "parse");
    const previousParse = config.editMe.default.commands.parse;
    try {
        getServerConfig(guildId);
        setSavedState({
            ...getSavedState(),
            [guildId]: { commands: { random: true } }
        });
        config.COMMANDS.random = false;
        assert.equal(getServerCommandEnabled(guildId, "random"), true);
        assert.equal(buildGuildCommands(guildId).some(command => command.name === "random"), true);

        config.editMe.default.commands.parse = true;
        assert.equal(getServerCommandEnabled(null, "parse"), true);
        assert.equal(buildDmCommands().some(command => command.name === "parse"), true);
    } finally {
        config.COMMANDS.random = previousCommands;
        if (hadParseDefault) config.editMe.default.commands.parse = previousParse;
        else delete config.editMe.default.commands.parse;
        setSavedState(previousState);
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
