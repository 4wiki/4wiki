const assert = require("node:assert/strict");
const test = require("node:test");
const { createCanvas, loadImage } = require("@napi-rs/canvas");
const config = require("../config.js");
const { getSavedState, setSavedState } = require("../functions/config/store.js");
const utils = require("../functions/utils/index.js");
const { getHeatmapConfig } = require("../functions/utils/heatmap/config.js");
const editCountFunctions = require("../functions/editCountNeue.js");

const originalFetch = utils.fetch;
const originalExtensionStatus = editCountFunctions.getEditCountExtensionStatus;
const originalGetUserEditCounts = editCountFunctions.getUserEditCounts;
let extensionStatus = null;
let responseGate = null;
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
        json: async () => {
            if (responseGate) await responseGate;
            const list = url.searchParams.get("list");
            if (list === "logevents") return { query: { logevents: [] } };
            if (list === "users") return { query: { users: [{ name: "Splatched" }] } };
            if (list === "editcount") {
                return {
                    query: {
                        namespaces: [{ id: 0, name: "" }],
                        editcount: [{ user: "Splatched", sum: 56, stat: [] }]
                    }
                };
            }
            return {
                query: {
                    namespaces: [{ id: 0, name: "" }],
                    usercontribs: [{
                        revid: 1,
                        title: "Main Page",
                        timestamp: new Date().toISOString(),
                        ns: 0
                    }]
                }
            };
        }
    };
};

const { handleInteraction, handleUserRequest } = require("../bot/interactions.js");
const { getServerWiki } = require("../functions/serverConfig.js");

test.after(() => {
    utils.fetch = originalFetch;
    editCountFunctions.getEditCountExtensionStatus = originalExtensionStatus;
    editCountFunctions.getUserEditCounts = originalGetUserEditCounts;
    responseGate = null;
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
                namespaceFiltering: false,
                maxHistory: 8000,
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
                namespaceFiltering: false,
                maxHistory: 8000,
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
        const image = await loadImage(sent[0].files[0].attachment);
        const canvas = createCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        assert.deepEqual([...context.getImageData(0, 0, 1, 1).data.slice(0, 3)], [10, 10, 12]);
    } finally {
        extensionStatus = null;
        setSavedState(previousState);
    }
});

test("heatmap control rechecks enablement before publishing a completed update", async () => {
    const guildId = "888888888888888879";
    const wikiKey = Object.keys(config.WIKIS)[0];
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            features: { heatmaps: true },
            heatmap: {
                defaultPeriod: "30d",
                namespaceFiltering: false,
                maxHistory: 8000,
                followProfilePictureAccent: false
            }
        }
    });

    let releaseResponses = null;
    try {
        requests.length = 0;
        const { getServerWiki } = require("../functions/serverConfig.js");
        const { showHeatmapDirect, handleHeatmapInteraction } = require("../functions/heatmap.js");
        const wikiConfig = getServerWiki(guildId, wikiKey);
        const initial = await showHeatmapDirect({ guildId }, {
            wikiConfig,
            wikiKey,
            username: "DisableDuringBuild",
            config: getHeatmapConfig(guildId)
        });
        responseGate = new Promise(resolve => { releaseResponses = resolve; });
        let editCount = 0;
        const followUps = [];
        const update = handleHeatmapInteraction({
            customId: `heatmap:period:${initial.token}:90d`,
            guildId,
            message: { id: "heatmap-disable-message" },
            isButton: () => true,
            isStringSelectMenu: () => false,
            values: [],
            deferUpdate: async () => {},
            editReply: async () => {
                editCount++;
                return { id: "heatmap-disable-message" };
            },
            followUp: async payload => followUps.push(payload),
            reply: async () => {}
        });
        for (let attempt = 0; attempt < 20 &&
            requests.filter(url => url.searchParams.get("list") === "users").length < 2;
            attempt++) {
            await new Promise(resolve => setImmediate(resolve));
        }
        setSavedState({
            ...getSavedState(),
            [guildId]: {
                ...getSavedState()[guildId],
                features: { heatmaps: false }
            }
        });
        releaseResponses();
        await update;

        assert.equal(editCount, 0);
        assert.match(followUps[0].content, /disabled/i);
    } finally {
        releaseResponses?.();
        responseGate = null;
        setSavedState(previousState);
    }
});

test("heatmap username autocomplete does not query a disabled wiki", async () => {
    const guildId = "888888888888888880";
    const defaultWiki = Object.keys(config.WIKIS)[0];
    const otherWiki = "unauthorized-public-wiki";
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki,
            wikis: [defaultWiki],
            customWikis: {
                [otherWiki]: {
                    name: "Other Wiki",
                    baseUrl: "https://other.example",
                    apiEndpoint: "https://other.example/w/api.php",
                    articlePath: "https://other.example/wiki/"
                }
            },
            features: { heatmaps: true },
            heatmap: {}
        }
    });

    try {
        requests.length = 0;
        const responses = [];
        await handleInteraction({
            guildId,
            commandName: "heatmap",
            options: {
                getFocused: () => ({ name: "username", value: "private-prefix" }),
                getString: name => name === "wiki" ? otherWiki : null
            },
            isAutocomplete: () => true,
            isCommand: () => false,
            isChatInputCommand: () => false,
            isButton: () => false,
            isStringSelectMenu: () => false,
            isModalSubmit: () => false,
            respond: async choices => responses.push(choices)
        });

        assert.deepEqual(responses, [[]]);
        assert.equal(requests.length, 0);
    } finally {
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
                namespaceFiltering: false,
                maxHistory: 8000,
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
                namespaceFiltering: false,
                maxHistory: 8000,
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

test("inline EditCount heatmap follows the resolved URL when it has no catalogue key", async () => {
    const guildId = "888888888888888887";
    const wikiKey = Object.keys(config.WIKIS)[0];
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            features: { heatmaps: true, editCountNeue: true },
            heatmap: {
                defaultPeriod: "30d",
                namespaceFiltering: false,
                maxHistory: 8000,
                followProfilePictureAccent: false
            }
        }
    });

    try {
        extensionStatus = true;
        requests.length = 0;
        const sent = [];
        const remoteWiki = {
            name: "Remote Wiki",
            apiEndpoint: "https://remote.example/w/api.php",
            articlePath: "https://remote.example/wiki/"
        };
        await handleUserRequest(remoteWiki, "Special:EditCount/Splatched", {
            guildId,
            reply: async payload => {
                sent.push(payload);
                return { id: "inline-remote-editcount" };
            }
        });

        const container = sent[0].components[0].toJSON();
        const heatmapButton = container.components
            .flatMap(row => row.components || [])
            .find(component => component.label === "User's heatmap");
        assert.ok(heatmapButton);
        const interaction = {
            customId: heatmapButton.custom_id,
            guildId,
            message: { id: "inline-remote-editcount" },
            isChatInputCommand: () => false,
            isModalSubmit: () => false,
            isButton: () => true,
            isStringSelectMenu: () => false,
            isCommand: () => false,
            isAutocomplete: () => false,
            deferUpdate: async () => {},
            editReply: async () => ({ id: "inline-remote-editcount" }),
            reply: async () => {},
            followUp: async () => {}
        };
        await handleInteraction(interaction);
        assert.ok(requests.some(url => url.origin === "https://remote.example" && url.searchParams.get("list") === "usercontribs"));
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
                namespaceFiltering: false,
                maxHistory: 8000,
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

test("inline EditCount back view uses the emoji-free container Discord accepted", async () => {
    const guildId = "888888888888888886";
    const wikiKey = Object.keys(config.WIKIS)[0];
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            features: { heatmaps: true, editCountNeue: true },
            heatmap: {
                defaultPeriod: "30d",
                namespaceFiltering: false,
                maxHistory: 8000,
                followProfilePictureAccent: false
            }
        }
    });

    try {
        extensionStatus = true;
        requests.length = 0;
        const sent = [];
        const wikiConfig = {
            ...getServerWiki(guildId, wikiKey),
            emoji: "<:heatmapRetry:123456789012345678>"
        };
        let failedEmojiAttempt = false;
        await handleUserRequest(wikiConfig, "Special:EditCount/Splatched", {
            guildId,
            reply: async payload => {
                sent.push(payload);
                if (!failedEmojiAttempt) {
                    failedEmojiAttempt = true;
                    throw Object.assign(new Error("invalid component emoji"), {
                        code: 50035,
                        rawError: { errors: { components: "COMPONENT_INVALID_EMOJI" } }
                    });
                }
                return { id: "inline-editcount-retry-message" };
            }
        });

        assert.equal(sent.length, 2);
        const acceptedContainer = sent[1].components[0];
        const openButton = acceptedContainer.components
            .flatMap(row => row.components || [])
            .find(component => component.label === "User's heatmap");
        assert.ok(openButton);
        let heatmapPayload;
        const componentInteraction = customId => ({
            customId,
            guildId,
            message: { id: "inline-editcount-retry-message" },
            isChatInputCommand: () => false,
            isModalSubmit: () => false,
            isButton: () => true,
            isStringSelectMenu: () => false,
            isCommand: () => false,
            isAutocomplete: () => false,
            deferUpdate: async () => {},
            editReply: async payload => {
                heatmapPayload = payload;
                return { id: "inline-editcount-retry-message" };
            },
            reply: async () => {},
            followUp: async () => {}
        });

        await handleInteraction(componentInteraction(openButton.custom_id));
        const heatmapContainer = heatmapPayload.components[0].toJSON();
        const backButton = heatmapContainer.components
            .flatMap(row => row.components || [])
            .find(component => component.label === "Back to edit count");
        assert.ok(backButton);

        await handleInteraction(componentInteraction(backButton.custom_id));
        assert.deepEqual(heatmapPayload.components[0], acceptedContainer);
    } finally {
        extensionStatus = null;
        setSavedState(previousState);
    }
});
