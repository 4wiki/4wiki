const assert = require("node:assert/strict");
const test = require("node:test");
const { createCanvas, GlobalFonts, loadImage } = require("@napi-rs/canvas");
const utils = require("../functions/utils/index.js");

const originalFetch = utils.fetch;
let apiHandler = async () => ({});
const requests = [];
function makeAvatarPng(color) {
    const canvas = createCanvas(8, 8);
    const context = canvas.getContext("2d");
    context.fillStyle = color;
    context.fillRect(0, 0, 8, 8);
    return canvas.toBuffer("image/png");
}
const serverAvatarPng = makeAvatarPng("#ff0000");
const defaultAvatarPng = makeAvatarPng("#0000ff");
utils.fetch = async rawUrl => {
    const url = new URL(rawUrl);
    requests.push(url);
    return {
        ok: true,
        status: 200,
        headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
        arrayBuffer: async () => url.pathname.includes("server-heatmap")
            ? serverAvatarPng
            : defaultAvatarPng,
        json: async () => apiHandler(url)
    };
};

const { getPeriodRange, processContributions } = require("../functions/utils/heatmap/processContributions.js");
const { fetchContributions, getNamespaceMap } = require("../functions/utils/heatmap/fetchContributions.js");
const { getHeatmapData, clearHeatmapCache } = require("../functions/utils/heatmap/service.js");
const { DEFAULT_HEATMAP_CONFIG, getHeatmapConfig } = require("../functions/utils/heatmap/config.js");
const {
    getIntensity,
    makePalette,
    renderHeatmapPng,
    wrapRichText,
    buildHeatmapCaption,
    makeStatsSegments
} = require("../functions/utils/heatmap/renderHeatmap.js");
const {
    createEditCountHeatmapButton,
    makeErrorMessage,
    buildHeatmapContainer,
    updateNamespaceSelection
} = require("../functions/heatmap.js");
const { getProfilePictureAccent } = require("../bot/avatarAccent.js");
const { buildEditCountContainer } = require("../functions/editCountNeue.js");
const { exportConfig, importConfig } = require("../functions/configTransfer.js");

test.after(() => {
    utils.fetch = originalFetch;
    clearHeatmapCache();
});

function wiki(apiEndpoint = "https://wiki.example/w/api.php") {
    return { name: "Example Wiki", apiEndpoint, articlePath: "https://wiki.example/wiki/" };
}

function emptyApi(url) {
    if (url.searchParams.get("list") === "users") {
        return { query: { users: [{ name: url.searchParams.get("ususers") }] } };
    }
    return {
        query: {
            namespaces: [
                { id: 0, name: "" },
                { id: 1, name: "Talk" }
            ],
            usercontribs: []
        }
    };
}

test("contribution totals group timestamps by UTC day and namespace", () => {
    const contributions = [
        { timestamp: "2025-01-01T23:59:59Z", ns: 0 },
        { timestamp: "2025-01-02T00:00:00Z", ns: 0 },
        { timestamp: "2025-01-02T00:01:00Z", ns: 1 },
        { timestamp: "2024-12-31T23:59:59Z", ns: 0 }
    ];
    const stats = processContributions(contributions, {
        startDate: "2025-01-01",
        endDate: "2025-01-02",
        namespaceId: 0
    });
    assert.deepEqual({ ...stats.daily }, {
        "2025-01-01": 1,
        "2025-01-02": 1
    });
    assert.equal(stats.total, 2);
    assert.equal(stats.activeDays, 2);
    assert.equal(stats.averagePerActiveDay, 1);
    assert.equal(stats.highestDay, 1);
});

test("talk namespaces are excluded from contribution data and namespace choices", () => {
    const stats = processContributions([
        { timestamp: "2025-01-01T00:00:00Z", ns: 0 },
        { timestamp: "2025-01-02T00:00:00Z", ns: 1 },
        { timestamp: "2025-01-03T00:00:00Z", ns: 2 },
        { timestamp: "2025-01-04T00:00:00Z", ns: 3 },
        { timestamp: "2025-01-05T00:00:00Z", ns: 100 },
        { timestamp: "2025-01-06T00:00:00Z", ns: -1 },
        { timestamp: "2025-01-07T00:00:00Z", ns: -2 }
    ], { startDate: "2025-01-01", endDate: "2025-01-07" });

    assert.deepEqual({ ...stats.daily }, {
        "2025-01-01": 1,
        "2025-01-03": 1,
        "2025-01-05": 1
    });
    assert.equal(processContributions([
        { timestamp: "2025-01-02T00:00:00Z", ns: 1 }
    ], { startDate: "2025-01-01", endDate: "2025-01-05", namespaceId: 1 }).total, 0);
    assert.deepEqual(
        getNamespaceMap([
            { id: 0, name: "Main" },
            { id: 1, name: "Talk" },
            { id: 2, name: "User" },
            { id: 3, name: "User talk" },
            { id: -1, name: "Special" },
            { id: -2, name: "Media" }
        ]).map(namespace => namespace.id),
        [0, 2]
    );
});

test("multiple namespace filters are applied together and system namespaces are excluded", () => {
    const stats = processContributions([
        { timestamp: "2025-01-01T00:00:00Z", ns: 0 },
        { timestamp: "2025-01-02T00:00:00Z", ns: 1 },
        { timestamp: "2025-01-03T00:00:00Z", ns: 2 },
        { timestamp: "2025-01-04T00:00:00Z", ns: 4 },
        { timestamp: "2025-01-05T00:00:00Z", ns: -1 },
        { timestamp: "2025-01-06T00:00:00Z", ns: -2 }
    ], {
        startDate: "2025-01-01",
        endDate: "2025-01-06",
        namespaceIds: [0, 2]
    });

    assert.deepEqual({ ...stats.daily }, {
        "2025-01-01": 1,
        "2025-01-03": 1
    });
});

test("zero contributions produce zero-valued statistics", () => {
    const stats = processContributions([], { startDate: "2025-01-01", endDate: "2025-01-30" });
    assert.equal(stats.total, 0);
    assert.equal(stats.activeDays, 0);
    assert.equal(stats.averagePerActiveDay, 0);
    assert.equal(stats.highestDay, 0);
});

test("period boundaries use UTC dates and include the current calendar day", () => {
    const now = new Date("2024-12-31T23:30:00Z");
    const thirtyDays = getPeriodRange("30d", now);
    assert.equal(thirtyDays.startDate, "2024-12-02");
    assert.equal(thirtyDays.endDate, "2024-12-31");
    assert.equal(getPeriodRange("90d", now).startDate, "2024-10-03");
    assert.equal(getPeriodRange("6m", now).startDate, "2024-06-30");
    assert.equal(getPeriodRange("1y", now).startDate, "2024-01-02");
    assert.equal(getPeriodRange("all", now).startDate, null);
});

test("date grouping remains UTC when the process timezone changes", () => {
    const previousTimezone = process.env.TZ;
    try {
        process.env.TZ = "Pacific/Honolulu";
        const stats = processContributions([
            { timestamp: "2025-01-01T00:15:00+02:00", ns: 0 }
        ], { startDate: "2024-12-31", endDate: "2025-01-01" });
        assert.deepEqual({ ...stats.daily }, { "2024-12-31": 1 });
    } finally {
        if (previousTimezone === undefined) delete process.env.TZ;
        else process.env.TZ = previousTimezone;
    }
});

test("usercontribs continuation tokens fetch subsequent pages", async () => {
    requests.length = 0;
    apiHandler = url => {
        if (url.searchParams.get("list") === "users") {
            return { query: { users: [{ name: "Example" }] } };
        }
        if (!url.searchParams.has("uccontinue")) {
            return {
                query: {
                    namespaces: [{ id: 0, name: "" }],
                    usercontribs: [
                        { revid: 1, title: "Page A", timestamp: "2025-01-02T00:00:00Z", ns: 0 },
                        { revid: 2, title: "Page B", timestamp: "2025-01-01T00:00:00Z", ns: 0 }
                    ]
                },
                continue: { continue: "-||", uccontinue: "token-2" }
            };
        }
        return {
            query: {
                namespaces: [{ id: 0, name: "" }],
                usercontribs: [{ revid: 3, title: "Page C", timestamp: "2024-12-31T00:00:00Z", ns: 0 }]
            }
        };
    };
    const result = await fetchContributions(wiki(), "Example", {
        period: "all",
        maxHistory: 10,
        now: new Date("2025-01-02T12:00:00Z")
    });
    const contributionRequests = requests.filter(url => url.searchParams.get("list") === "usercontribs");
    assert.equal(result.contributions.length, 3);
    assert.equal(contributionRequests.length, 2);
    assert.equal(contributionRequests[1].searchParams.get("uccontinue"), "token-2");
});

test("multiple namespace filters fetch and merge each selected namespace", async () => {
    requests.length = 0;
    apiHandler = url => {
        if (url.searchParams.get("list") === "users") {
            return { query: { users: [{ name: "Example" }] } };
        }
        const ns = Number(url.searchParams.get("ucnamespace"));
        return {
            query: {
                namespaces: [
                    { id: 0, name: "Main" },
                    { id: 2, name: "User" }
                ],
                usercontribs: [{
                    revid: ns + 1,
                    title: `Namespace ${ns}`,
                    timestamp: ns === 0 ? "2025-01-02T00:00:00Z" : "2025-01-03T00:00:00Z",
                    ns
                }]
            }
        };
    };
    const result = await fetchContributions(wiki(), "Example", {
        period: "all",
        namespaceIds: [2, 0],
        maxHistory: 10,
        now: new Date("2025-01-04T00:00:00Z")
    });
    const contributionRequests = requests.filter(url => url.searchParams.get("list") === "usercontribs");

    assert.deepEqual(contributionRequests.map(url => url.searchParams.get("ucnamespace")).sort(), ["0", "2"]);
    assert.deepEqual(result.contributions.map(item => item.ns), [2, 0]);
    assert.equal(result.truncated, false);
});

test("missing users are distinguished from valid users with no contributions", async () => {
    apiHandler = url => {
        if (url.searchParams.get("list") === "users") {
            return { query: { users: [{ name: "Missing", missing: true }] } };
        }
        return emptyApi(url);
    };
    await assert.rejects(
        fetchContributions(wiki(), "Missing", { now: new Date("2025-01-02T00:00:00Z") }),
        error => error.code === "USER_NOT_FOUND"
    );

    apiHandler = emptyApi;
    const result = await fetchContributions(wiki(), "Quiet", { now: new Date("2025-01-02T00:00:00Z") });
    assert.equal(result.username, "Quiet");
    assert.deepEqual(result.contributions, []);
});

test("contribution retrieval stops at the configured maximum history", async () => {
    apiHandler = url => {
        if (url.searchParams.get("list") === "users") {
            return { query: { users: [{ name: "BusyUser" }] } };
        }
        return {
            query: {
                namespaces: [{ id: 0, name: "" }],
                usercontribs: [
                    { revid: 1, title: "Page A", timestamp: "2025-01-02T00:00:00Z", ns: 0 },
                    { revid: 2, title: "Page B", timestamp: "2025-01-01T00:00:00Z", ns: 0 }
                ]
            },
            continue: { continue: "-||", uccontinue: "more" }
        };
    };
    const result = await fetchContributions(wiki(), "BusyUser", {
        period: "all",
        maxHistory: 1,
        now: new Date("2025-01-02T12:00:00Z")
    });
    assert.equal(result.contributions.length, 1);
    assert.equal(result.truncated, true);
});

test("talk and system namespace edits do not consume the contribution history cap", async () => {
    apiHandler = url => {
        if (url.searchParams.get("list") === "users") {
            return { query: { users: [{ name: "MixedUser" }] } };
        }
        return {
            query: {
                namespaces: [
                    { id: 0, name: "Main" },
                    { id: 1, name: "Talk" },
                    { id: -2, name: "Media" },
                    { id: -1, name: "Special" }
                ],
                usercontribs: [
                    { revid: 1, title: "Talk:Topic", timestamp: "2025-01-02T00:00:00Z", ns: 1 },
                    { revid: 2, title: "Media:File.png", timestamp: "2025-01-02T00:01:00Z", ns: -2 },
                    { revid: 3, title: "Special:Preferences", timestamp: "2025-01-02T00:02:00Z", ns: -1 },
                    { revid: 4, title: "Main Page", timestamp: "2025-01-01T00:00:00Z", ns: 0 }
                ]
            }
        };
    };

    const result = await fetchContributions(wiki(), "MixedUser", {
        period: "all",
        maxHistory: 1,
        now: new Date("2025-01-02T12:00:00Z")
    });
    assert.deepEqual(result.contributions.map(contribution => contribution.ns), [0]);
    assert.equal(result.truncated, false);
});

test("heatmap cache separates guilds, wikis, users and namespace filters", async () => {
    clearHeatmapCache();
    requests.length = 0;
    apiHandler = url => {
        if (url.searchParams.get("list") === "users") {
            return { query: { users: [{ name: url.searchParams.get("ususers") }] } };
        }
        const ns = Number(url.searchParams.get("ucnamespace") || 0);
        return {
            query: {
                namespaces: [{ id: 0, name: "" }, { id: 1, name: "Talk" }],
                usercontribs: [{ revid: 1, title: "Page", timestamp: "2025-01-01T10:00:00Z", ns }]
            }
        };
    };
    const now = new Date("2025-01-01T12:00:00Z");
    const options = { period: "30d", maxHistory: 100, guildId: "guild-a", now };
    const baseWiki = wiki();
    await Promise.all([
        getHeatmapData(baseWiki, "User", options),
        getHeatmapData(baseWiki, "User", options)
    ]);
    const firstRequestCount = requests.length;
    assert.equal(requests.length, firstRequestCount);

    await getHeatmapData(wiki("https://other.example/w/api.php"), "User", options);
    await getHeatmapData(baseWiki, "OtherUser", options);
    await getHeatmapData(baseWiki, "User", { ...options, namespaceId: 1 });
    const beforeMultipleNamespaces = requests.length;
    await getHeatmapData(baseWiki, "User", { ...options, namespaceIds: [0, 2] });
    const afterMultipleNamespaces = requests.length;
    assert.equal(afterMultipleNamespaces - beforeMultipleNamespaces, 3);
    await getHeatmapData(baseWiki, "User", { ...options, namespaceIds: [2, 0] });
    assert.equal(requests.length, afterMultipleNamespaces);
    await getHeatmapData(baseWiki, "User", { ...options, guildId: "guild-b" });
    assert.equal(requests.length, firstRequestCount + 2 + 2 + 2 + 3 + 2);
});

test("heatmaps are enabled by default and /editcount can show its heatmap button", () => {
    const config = getHeatmapConfig(null);
    assert.equal(DEFAULT_HEATMAP_CONFIG.enabled, true);
    assert.equal(config.enabled, true);
    assert.equal(config.followProfilePictureAccent, false);
    assert.match(
        createEditCountHeatmapButton("guild", "wiki", "User", config).customId,
        /^heatmap:open:[a-f0-9]{12}$/
    );
    assert.match(
        createEditCountHeatmapButton("guild", "wiki", "User", { ...config, enabled: true }).customId,
        /^heatmap:open:[a-f0-9]{12}$/
    );
    assert.match(makeErrorMessage({ code: "ratelimited" }), /rate-limiting/);
});

test("heatmap settings survive configuration export and import", () => {
    const config = {
        heatmap: {
            enabled: true,
            defaultPeriod: "6m",
            crossWikiSupport: false,
            namespaceFiltering: true,
            maxHistory: 12000,
            followProfilePictureAccent: true,
            backgroundColor: "#123abc"
        }
    };
    const configWithRemovedTheme = {
        heatmap: {
            ...config.heatmap,
            defaultTheme: "light"
        }
    };
    assert.deepEqual(importConfig(exportConfig(configWithRemovedTheme)), config);
});

test("heatmap intensity and EditCount button remain predictable", () => {
    assert.deepEqual([0, 1, 3, 6, 11].map(getIntensity), [0, 1, 2, 3, 4]);

    const editCount = buildEditCountContainer(
        { username: "Example", total: 0, edits: [] },
        wiki(),
        "guild",
        { heatmapCustomId: "heatmap:open:0123456789ab" }
    ).toJSON().components;
    assert.equal(editCount[1].components[1].label, "User's heatmap");
    assert.equal(editCount[1].components[1].custom_id, "heatmap:open:0123456789ab");
});

test("Canvas heatmap renders a detailed high-resolution PNG", async () => {
    assert.equal(GlobalFonts.has("Google Sans Flex"), true);
    const { png, width, height } = await renderHeatmapPng({
        wikiName: "Example Wiki",
        username: "Example",
        periodLabel: "30 days",
        stats: {
            daily: { "2025-01-01": 1 },
            total: 1,
            activeDays: 1,
            averagePerActiveDay: 1,
            highestDay: 1
        },
        startDate: "2025-01-01",
        endDate: "2025-01-30",
        theme: "dark",
        accentColor: "#a23f8d"
    });
    assert.ok(width > 0 && height > 0);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

    const image = await loadImage(png);
    assert.equal(image.width, width * 2);
    assert.equal(image.height, height * 2);
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const cellColor = context.getImageData(46, 350, 1, 1).data;
    assert.deepEqual(
        [...cellColor.slice(0, 3)],
        makePalette("dark", "#a23f8d").levels[1].match(/[0-9a-f]{2}/gi).map(value => parseInt(value, 16))
    );
    const legendContext = createCanvas(1, 1).getContext("2d");
    legendContext.font = '11px "Google Sans Flex", Arial, sans-serif';
    const legendStartX = 16 + Math.ceil(legendContext.measureText("Edits").width) + 8;
    const legendColor = context.getImageData((legendStartX + 7) * 2, (262 + 7) * 2, 1, 1).data;
    assert.deepEqual(
        [...legendColor.slice(0, 3)],
        makePalette("dark", "#a23f8d").levels[0].match(/[0-9a-f]{2}/gi).map(value => parseInt(value, 16))
    );
});

test("heatmap captions name the user and bold only their numeric statistics", () => {
    assert.equal(
        buildHeatmapCaption("Fischipedia", "Example", "30 days", "User, Project"),
        "@Example in Fischipedia · 30 days · User, Project"
    );
    const segments = makeStatsSegments({
        total: 1234,
        activeDays: 42,
        averagePerActiveDay: 29.4
    });
    const context = createCanvas(1, 1).getContext("2d");
    const lines = wrapRichText(context, segments, 1000);
    assert.deepEqual(lines[0].filter(segment => segment.bold).map(segment => segment.text), ["1,234", "42", "29.4"]);
    assert.notEqual(makePalette("dark", "#ff0000").background, makePalette("dark", "#0000ff").background);
    assert.equal(makePalette("dark", "#ff0000", "#123abc").background, "#123abc");
});

test("heatmap namespace selector supports multi-select across pages", () => {
    const namespaces = Array.from({ length: 48 }, (_, index) => ({
        id: index * 2,
        name: index === 0 ? "Main" : `Namespace ${index * 2}`
    }));
    const session = {
        token: "0123456789ab",
        namespaceIds: [0, 2],
        namespacePage: 1,
        period: "30d",
        backContainer: null,
        pageNamespaceIds: []
    };
    const stats = {
        daily: Object.create(null),
        total: 0,
        activeDays: 0,
        averagePerActiveDay: 0,
        highestDay: 0
    };
    const { container, imageOptions } = buildHeatmapContainer(
        session,
        {
            username: "Example",
            wikiName: "Example Wiki",
            wikiUrl: "https://wiki.example/wiki/",
            namespaces,
            stats,
            period: { end: new Date("2025-01-01T00:00:00Z") },
            truncated: false
        },
        "guild",
        { namespaceFiltering: true },
        "#2da44e"
    );
    const json = container.toJSON();
    const selectMenu = json.components.flatMap(component => component.components || [])
        .find(component => component.type === 3);

    assert.equal(selectMenu.min_values, 0);
    assert.equal(selectMenu.max_values, 25);
    assert.equal(imageOptions.namespaceLabel, "Main, Namespace 2");
    assert.match(JSON.stringify(json), /\[Example Wiki\]\(https:\/\/wiki\.example\/wiki\/\)/);

    session.namespacePage = 0;
    session.pageNamespaceIds = namespaces.slice(0, 23).map(namespace => namespace.id);
    assert.equal(updateNamespaceSelection(session, ["0", "2", "4", "next"]), true);
    assert.deepEqual(session.namespaceIds, [0, 2, 4]);
    assert.equal(session.namespacePage, 1);
    session.pageNamespaceIds = namespaces.slice(23, 46).map(namespace => namespace.id);
    assert.equal(updateNamespaceSelection(session, ["48"]), true);
    assert.deepEqual(session.namespaceIds, [0, 2, 4, 48]);
    assert.equal(updateNamespaceSelection(session, []), true);
    assert.deepEqual(session.namespaceIds, [0, 2, 4]);
    session.pageNamespaceIds = namespaces.slice(0, 23).map(namespace => namespace.id);
    assert.equal(updateNamespaceSelection(session, []), true);
    assert.deepEqual(session.namespaceIds, []);
});

test("profile picture accent uses the server avatar and falls back to the bot avatar", async () => {
    const serverAvatarUrl = "https://cdn.discordapp.com/avatars/123/server-heatmap.png";
    const defaultAvatarUrl = "https://cdn.discordapp.com/avatars/456/default-heatmap.png";
    requests.length = 0;
    const serverAccent = await getProfilePictureAccent({
        members: { me: { displayAvatarURL: () => serverAvatarUrl } },
        client: { user: { displayAvatarURL: () => defaultAvatarUrl } }
    });
    assert.ok(serverAccent);
    assert.ok(requests.some(url => url.href === serverAvatarUrl));

    requests.length = 0;
    const defaultAccent = await getProfilePictureAccent({
        members: {},
        client: { user: { displayAvatarURL: () => defaultAvatarUrl } }
    });
    assert.ok(defaultAccent);
    assert.ok(requests.some(url => url.href === defaultAvatarUrl));
    assert.notEqual(makePalette("dark", serverAccent).background, makePalette("dark", defaultAccent).background);
});

test("full-time heatmaps stay bounded in width by stacking calendar years", async () => {
    const { png, width, height } = await renderHeatmapPng({
        wikiName: "Example Wiki",
        username: "Example",
        periodLabel: "All time",
        stats: {
            daily: {
                "2005-01-01": 1,
                "2025-12-31": 11
            },
            total: 12,
            activeDays: 2,
            averagePerActiveDay: 6,
            highestDay: 11
        },
        startDate: "2005-01-01",
        endDate: "2025-12-31",
        theme: "dark"
    });

    assert.ok(width < 700);
    assert.ok(height > 2000);
    const image = await loadImage(png);
    assert.equal(image.width, width * 2);
    assert.equal(image.height, height * 2);
});
