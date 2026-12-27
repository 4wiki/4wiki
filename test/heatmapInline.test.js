const assert = require("node:assert/strict");
const test = require("node:test");
const config = require("../config.js");
const utils = require("../functions/utils/index.js");
const { getSavedState, setSavedState } = require("../functions/config/store.js");
const { getHeatmapConfig } = require("../functions/utils/heatmap/config.js");
const editCountFunctions = require("../functions/editCountNeue.js");

const originalFetch = utils.fetch;
const originalExtensionStatus = editCountFunctions.getEditCountExtensionStatus;
const originalGetUserEditCounts = editCountFunctions.getUserEditCounts;
let extensionStatus = null;
editCountFunctions.getEditCountExtensionStatus = async () => extensionStatus;
editCountFunctions.getUserEditCounts = async (_wikiConfig, username) => ({
    username,
    total: 56,
    edits: []
});
const requests = [];
utils.fetch = async rawUrl => {
    const url = new URL(rawUrl);
    requests.push(url);
    return {
        ok: true,
        status: 200,
        headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
        json: async () => url.searchParams.get("list") === "users"
            ? { query: { users: [{ name: "Splatched" }] } }
            : url.searchParams.get("list") === "editcount"
                ? { query: { namespaces: [{ id: 0, name: "" }], editcount: [{ user: "Splatched", sum: 56, stat: [] }] } }
                : {
                query: {
                    namespaces: [{ id: 0, name: "" }],
                    usercontribs: [{
                        revid: 1,
                        title: "Main Page",
                        timestamp: new Date().toISOString(),
                        ns: 0
                    }]
                }
            }
    };
};

const { handleInteraction, handleUserRequest } = require("../bot/interactions.js");
const { getServerWiki } = require("../functions/serverConfig.js");

test.after(() => {
    utils.fetch = originalFetch;
    editCountFunctions.getEditCountExtensionStatus = originalExtensionStatus;
    editCountFunctions.getUserEditCounts = originalGetUserEditCounts;
});

test("slash /editcount reports unavailable EditCountNeue without falling back to a heatmap", async () => {
    const guildId = "888888888888888882";
    const wikiKey = Object.keys(config.WIKIS)[0];
    getHeatmapConfig(guildId);
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            features: { editCountNeue: true, heatmaps: true },
            heatmap: {
                enabled: true,
                defaultPeriod: "30d",
                crossWikiSupport: true,
                namespaceFiltering: false,
                maxHistory: 5000,
                followProfilePictureAccent: false
            }
        }
    });

    try {
        requests.length = 0;
        extensionStatus = false;
        const sent = [];
        const interaction = {
            guildId,
            commandName: "editcount",
            options: {
                getString: name => name === "wiki" ? wikiKey : name === "username" ? "Splatched" : null,
                getBoolean: () => false
            },
            isChatInputCommand: () => false,
            isModalSubmit: () => false,
            isButton: () => false,
            isStringSelectMenu: () => false,
            isCommand: () => true,
            isAutocomplete: () => false,
            deferReply: async () => {},
            editReply: async payload => {
                sent.push(payload);
                return { id: "slash-heatmap-message" };
            },
            reply: async payload => {
                sent.push(payload);
                return { id: "slash-heatmap-message" };
            }
        };
        await handleInteraction(interaction);

        assert.equal(sent.length, 1);
        assert.match(sent[0].content, /EditCountNeue is not enabled/);
        assert.equal(sent[0].files, undefined);
        assert.equal(requests.some(url => url.searchParams.get("list") === "usercontribs"), false);
    } finally {
        extensionStatus = null;
        setSavedState(previousState);
    }
});

test("slash /heatmap renders independently of EditCountNeue", async () => {
    const guildId = "888888888888888884";
    const wikiKey = Object.keys(config.WIKIS)[0];
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            features: { heatmaps: true },
            heatmap: {
                defaultPeriod: "30d",
                crossWikiSupport: false,
                namespaceFiltering: false,
                maxHistory: 5000,
                followProfilePictureAccent: false
            }
        }
    });

    try {
        requests.length = 0;
        extensionStatus = false;
        const sent = [];
        const interaction = {
            guildId,
            commandName: "heatmap",
            options: {
                getString: name => name === "wiki" ? `${wikiKey} ` : name === "username" ? "Splatched" : null,
                getBoolean: () => false
            },
            isChatInputCommand: () => false,
            isModalSubmit: () => false,
            isButton: () => false,
            isStringSelectMenu: () => false,
            isCommand: () => true,
            isAutocomplete: () => false,
            deferReply: async () => {},
            editReply: async payload => {
                sent.push(payload);
                return { id: "slash-heatmap-command-message" };
            },
            reply: async payload => {
                sent.push(payload);
                return { id: "slash-heatmap-command-message" };
            }
        };
        await handleInteraction(interaction);

        assert.equal(sent.length, 1);
        assert.ok(requests.some(url => url.searchParams.get("list") === "usercontribs"));
        assert.match(JSON.stringify(sent[0].components), /attachment:\/\/contribution-heatmap\.png/);
        assert.equal(sent[0].files[0].name, "contribution-heatmap.png");
    } finally {
        extensionStatus = null;
        setSavedState(previousState);
    }
});

test("inline [[heatmap:USERNAME]] renders a contribution heatmap", async () => {
    const guildId = "888888888888888885";
    const wikiKey = Object.keys(config.WIKIS)[0];
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            features: { heatmaps: true },
            heatmap: {
                defaultPeriod: "30d",
                crossWikiSupport: true,
                namespaceFiltering: false,
                maxHistory: 5000,
                followProfilePictureAccent: false
            }
        }
    });

    try {
        requests.length = 0;
        extensionStatus = false;
        const sent = [];
        await handleUserRequest(
            getServerWiki(guildId, wikiKey),
            "heatmap:Splatched",
            {
                guildId,
                reply: async payload => {
                    sent.push(payload);
                    return { id: "inline-heatmap-prefix" };
                }
            }
        );

        assert.equal(sent.length, 1);
        assert.ok(requests.some(url => url.searchParams.get("list") === "usercontribs"));
        assert.match(JSON.stringify(sent[0].components), /attachment:\/\/contribution-heatmap\.png/);
        assert.equal(sent[0].files[0].name, "contribution-heatmap.png");
    } finally {
        extensionStatus = null;
        setSavedState(previousState);
    }
});

test("inline Special:EditCount displays the enabled heatmap graph", async () => {
    const guildId = "888888888888888881";
    const wikiKey = Object.keys(config.WIKIS)[0];
    getHeatmapConfig(guildId);
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            features: { heatmaps: true },
            heatmap: {
                defaultPeriod: "30d",
                crossWikiSupport: true,
                namespaceFiltering: false,
                maxHistory: 5000,
                followProfilePictureAccent: false
            }
        }
    });

    try {
        assert.equal(getHeatmapConfig(guildId).enabled, true);
        requests.length = 0;
        extensionStatus = null;
        const sent = [];
        const message = {
            guildId,
            reply: async payload => {
                sent.push(payload);
                return { id: "inline-heatmap-message" };
            }
        };
        await handleUserRequest(
            getServerWiki(guildId, wikiKey),
            "Special:EditCount/Splatched",
            message
        );

        assert.equal(sent.length, 1);
        assert.ok(requests.some(url => url.searchParams.get("list") === "usercontribs"));
        assert.match(JSON.stringify(sent[0].components), /attachment:\/\/contribution-heatmap\.png/);
        assert.equal(sent[0].files[0].name, "contribution-heatmap.png");
    } finally {
        extensionStatus = null;
        setSavedState(previousState);
    }
});

test("inline Special:EditCount keeps the heatmap behind the View page row when EditCountNeue is enabled", async () => {
    const guildId = "888888888888888883";
    const wikiKey = Object.keys(config.WIKIS)[0];
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            features: { editCountNeue: true },
            features: { heatmaps: true, editCountNeue: true },
            heatmap: {
                defaultPeriod: "30d",
                crossWikiSupport: true,
                namespaceFiltering: false,
                maxHistory: 5000,
                followProfilePictureAccent: false
            }
        }
    });

    try {
        extensionStatus = true;
        requests.length = 0;
        const sent = [];
        await handleUserRequest(
            getServerWiki(guildId, wikiKey),
            "Special:EditCount/Splatched",
            {
                guildId,
                reply: async payload => {
                    sent.push(payload);
                    return { id: "inline-editcount-message" };
                }
            }
        );

        assert.equal(sent.length, 1);
        assert.match(JSON.stringify(sent[0].components), /View page/);
        assert.match(JSON.stringify(sent[0].components), /User's heatmap/);
        assert.match(JSON.stringify(sent[0].components), /heatmap:open:/);
        assert.equal(sent[0].files, undefined);
        assert.equal(requests.some(url => url.searchParams.get("list") === "usercontribs"), false);
    } finally {
        extensionStatus = null;
        setSavedState(previousState);
    }
});
