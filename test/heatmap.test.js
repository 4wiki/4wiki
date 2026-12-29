const assert = require("node:assert/strict");
const test = require("node:test");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { Readable } = require("node:stream");
const { createCanvas, GlobalFonts, loadImage } = require("@napi-rs/canvas");
const utils = require("../functions/utils/index.js");

const originalFetch = utils.fetch;
let apiHandler = async () => ({});
let uploadEventHandler = async () => ({ query: { logevents: [] } });
let responseGate = null;
const requests = [];
let responseOverride = null;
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
    if (responseOverride) return responseOverride(url);
    return {
        ok: true,
        status: 200,
        headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
        arrayBuffer: async () => url.pathname.includes("server-heatmap")
            ? serverAvatarPng
            : defaultAvatarPng,
        json: async () => {
            if (responseGate) await responseGate;
            return url.searchParams.get("list") === "logevents"
                ? uploadEventHandler(url)
                : apiHandler(url);
        }
    };
};

const { getPeriodRange, processContributions } = require("../functions/utils/heatmap/processContributions.js");
const { fetchContributions, getNamespaceMap } = require("../functions/utils/heatmap/fetchContributions.js");
const { getHeatmapData, clearHeatmapCache, makeCacheKey } = require("../functions/utils/heatmap/service.js");
const { DEFAULT_HEATMAP_CONFIG, getHeatmapConfig } = require("../functions/utils/heatmap/config.js");
const { getSavedState, setSavedState } = require("../functions/config/store.js");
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
    canUseHeatmapOnWiki,
    setHeatmapMessageId,
    showHeatmapDirect,
    handleHeatmapInteraction,
    makeErrorMessage,
    buildHeatmapContainer,
    updateNamespaceSelection,
    MAX_ACTIVE_HEATMAP_BUILDS
} = require("../functions/heatmap.js");
const { getWikiLogoImage } = require("../functions/wikiStats.js");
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
        period: "30d",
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
        period: "30d",
        namespaceIds: [2, 0],
        maxHistory: 10,
        now: new Date("2025-01-04T00:00:00Z")
    });
    const contributionRequests = requests.filter(url => url.searchParams.get("list") === "usercontribs");

    assert.deepEqual(contributionRequests.map(url => url.searchParams.get("ucnamespace")).sort(), ["0", "2"]);
    assert.deepEqual(result.contributions.map(item => item.ns), [2, 0]);
    assert.equal(result.truncated, false);
});

test("upload and reupload events count as File activity and follow namespace filters", async () => {
    requests.length = 0;
    let uploadQueries = 0;
    apiHandler = url => {
        if (url.searchParams.get("list") === "users") {
            return { query: { users: [{ name: "Uploader" }] } };
        }
        const revisions = [
            { revid: 1, title: "File:Example.png", timestamp: "2025-01-30T00:00:00Z", ns: 6 },
            { revid: 2, title: "Main Page", timestamp: "2025-01-29T00:00:00Z", ns: 0 }
        ];
        const namespaceId = url.searchParams.get("ucnamespace");
        return {
            query: {
                namespaces: [
                    { id: 0, name: "Main" },
                    { id: 6, name: "File" }
                ],
                usercontribs: namespaceId === null
                    ? revisions
                    : revisions.filter(item => String(item.ns) === namespaceId)
            }
        };
    };
    uploadEventHandler = url => {
        uploadQueries++;
        if (url.searchParams.has("lecontinue")) {
            return {
                query: {
                    logevents: [
                        { logid: 102, ns: 6, title: "File:Example.png", timestamp: "2025-01-31T12:00:00Z" }
                    ]
                }
            };
        }
        return {
            query: {
                logevents: [
                    { logid: 101, ns: 6, title: "File:Example.png", timestamp: "2025-01-30T12:00:00Z" }
                ]
            },
            continue: { continue: "||", lecontinue: "upload-continuation" }
        };
    };

    try {
        const options = { period: "30d", maxHistory: 10, now: new Date("2025-01-31T12:00:00Z") };
        const allNamespaces = await fetchContributions(wiki(), "Uploader", options);
        assert.equal(allNamespaces.contributions.filter(item => item.type === "upload").length, 2);
        assert.equal(processContributions(allNamespaces.contributions, {
            startDate: "2025-01-02",
            endDate: "2025-01-31"
        }).total, 4);
        assert.ok(allNamespaces.namespaces.some(namespace => namespace.id === 6));
        const uploadRequests = requests.filter(url => url.searchParams.get("list") === "logevents");
        const uploadRequest = uploadRequests[0];
        assert.equal(uploadRequest.searchParams.get("letype"), "upload");
        assert.equal(uploadRequest.searchParams.get("leuser"), "Uploader");
        assert.equal(uploadRequest.searchParams.get("lenamespace"), "6");
        assert.equal(uploadRequest.searchParams.get("leprop"), "ids|title|type|user|timestamp");
        assert.equal(uploadRequests[1].searchParams.get("lecontinue"), "upload-continuation");
        assert.equal(uploadQueries, 2);

        const withoutFile = await fetchContributions(wiki(), "Uploader", {
            ...options,
            namespaceIds: [0]
        });
        assert.deepEqual(withoutFile.contributions.map(item => item.ns), [0]);
        assert.equal(uploadQueries, 2);

        const onlyFile = await fetchContributions(wiki(), "Uploader", {
            ...options,
            namespaceIds: [6]
        });
        assert.equal(onlyFile.contributions.length, 3);
        assert.equal(onlyFile.contributions.filter(item => item.type === "upload").length, 2);
        assert.equal(uploadQueries, 4);
    } finally {
        uploadEventHandler = async () => ({ query: { logevents: [] } });
    }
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
        period: "30d",
        maxHistory: 1,
        now: new Date("2025-01-02T12:00:00Z")
    });
    assert.equal(result.contributions.length, 1);
    assert.equal(result.truncated, true);
});

test("contribution pagination is bounded independently of retained history", async () => {
    requests.length = 0;
    apiHandler = url => {
        if (url.searchParams.get("list") === "users") {
            return { query: { users: [{ name: "BusyUser" }] } };
        }
        return {
            query: {
                namespaces: [{ id: 0, name: "Main" }],
                usercontribs: [{ revid: 1, title: "Page A", timestamp: "2025-01-02T00:00:00Z", ns: 0 }]
            },
            continue: { continue: "-||", uccontinue: "next-page" }
        };
    };

    const result = await fetchContributions(wiki(), "BusyUser", {
        period: "all",
        maxHistory: 100,
        maxPages: 1,
        now: new Date("2025-01-02T12:00:00Z")
    });

    assert.equal(result.contributions.length, 1);
    assert.equal(result.truncated, true);
    assert.equal(requests.filter(url =>
        url.searchParams.get("list") === "usercontribs" &&
        url.searchParams.get("ucdir") === "older" &&
        url.searchParams.get("uclimit") === "max").length, 1);
});

test("the contribution page budget is shared across namespace queries", async () => {
    requests.length = 0;
    apiHandler = url => url.searchParams.get("list") === "users"
        ? { query: { users: [{ name: "MultiNamespaceUser" }] } }
        : {
            query: {
                namespaces: [{ id: 0, name: "Main" }, { id: 2, name: "User" }],
                usercontribs: [{ revid: 1, title: "Main page", timestamp: "2025-01-02T00:00:00Z", ns: 0 }]
            },
            continue: { continue: "-||", uccontinue: "next-page" }
        };

    const result = await fetchContributions(wiki(), "MultiNamespaceUser", {
        namespaceIds: [0, 2],
        maxPages: 1,
        now: new Date("2025-01-02T12:00:00Z")
    });

    const contributionRequests = requests.filter(url => url.searchParams.get("list") === "usercontribs");
    assert.equal(contributionRequests.length, 1);
    assert.equal(contributionRequests[0].searchParams.get("ucnamespace"), "0");
    assert.equal(result.contributions.length, 1);
    assert.equal(result.truncated, true);
});

test("retrieval time budget marks partial contribution results truncated", async () => {
    requests.length = 0;
    apiHandler = url => url.searchParams.get("list") === "users"
        ? { query: { users: [{ name: "TimedUser" }] } }
        : {
            query: {
                namespaces: [{ id: 0, name: "Main" }],
                usercontribs: [{ revid: 1, title: "Main page", timestamp: "2025-01-02T00:00:00Z", ns: 0 }]
            }
        };
    const originalNow = Date.now;
    let clockCalls = 0;
    Date.now = () => ++clockCalls <= 4 ? 0 : 2;
    try {
        const result = await fetchContributions(wiki(), "TimedUser", {
            maxDurationMs: 1,
            now: new Date("2025-01-02T12:00:00Z")
        });
        assert.deepEqual(result.contributions, []);
        assert.equal(result.truncated, true);
        assert.equal(result.truncationReason, "time_limit");
    } finally {
        Date.now = originalNow;
    }
});

test("a later time limit takes precedence over an earlier history truncation", async () => {
    responseOverride = url => {
        if (url.searchParams.get("list") === "users") {
            return {
                ok: true,
                status: 200,
                headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
                json: async () => ({ query: { users: [{ name: "RacingUser" }] } })
            };
        }
        if (url.searchParams.get("ucnamespace") === "0") {
            return {
                ok: true,
                status: 200,
                headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
                json: async () => ({
                    query: {
                        namespaces: [{ id: 0, name: "Main" }],
                        usercontribs: [{
                            revid: 1,
                            title: "Main page",
                            timestamp: "2025-01-02T00:00:00Z",
                            ns: 0
                        }]
                    },
                    continue: { continue: "-||", uccontinue: "next" }
                })
            };
        }
        return {
            ok: true,
            status: 200,
            headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
            body: Readable.from((async function* () {
                await new Promise(resolve => setTimeout(resolve, 250));
                throw new DOMException("The operation was aborted.", "AbortError");
            })())
        };
    };
    try {
        const result = await fetchContributions(wiki(), "RacingUser", {
            namespaceIds: [0, 2],
            maxHistory: 1,
            maxDurationMs: 180,
            now: new Date("2025-01-02T12:00:00Z")
        });
        assert.deepEqual(result.contributions.map(item => item.title), ["Main page"]);
        assert.equal(result.truncated, true);
        assert.equal(result.truncationReason, "time_limit");
    } finally {
        responseOverride = null;
    }
});

test("response-data cap stops retrieval and marks completed results truncated", async () => {
    requests.length = 0;
    apiHandler = url => url.searchParams.get("list") === "users"
        ? { query: { users: [{ name: "LargeUser" }] } }
        : {
            query: {
                namespaces: [{ id: 0, name: "N".repeat(600) }],
                usercontribs: []
            }
        };

    const result = await fetchContributions(wiki(), "LargeUser", {
        maxResponseBytes: 120,
        now: new Date("2025-01-02T00:00:00Z")
    });
    assert.deepEqual(result.contributions, []);
    assert.equal(result.truncated, true);
});

test("the response-data cap is shared by concurrent all-time windows", async () => {
    const previousResponseOverride = responseOverride;
    responseOverride = url => ({
        ok: true,
        status: 200,
        headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
        json: async () => {
            if (url.searchParams.get("list") === "users") {
                return { query: { users: [{ name: "LargeHistoryUser" }] } };
            }
            if (url.searchParams.get("list") === "usercontribs" &&
                url.searchParams.get("ucdir") === "older" &&
                url.searchParams.get("uclimit") === "100") {
                return {
                    query: {
                        namespaces: [{ id: 0, name: "Main" }],
                        usercontribs: [{
                            revid: 1,
                            title: "Recent probe edit",
                            timestamp: "2025-01-01T00:00:00Z",
                            ns: 0
                        }]
                    },
                    continue: { continue: "-||", uccontinue: "probe-more" }
                };
            }
            if (url.searchParams.get("list") === "usercontribs" &&
                url.searchParams.get("ucdir") === "newer") {
                return {
                    query: {
                        namespaces: [{ id: 0, name: "Main" }],
                        usercontribs: [{
                            revid: 1,
                            title: "Earliest edit",
                            timestamp: "2001-01-01T00:00:00Z",
                            ns: 0
                        }]
                    },
                    continue: { continue: "-||", uccontinue: "probe-more" }
                };
            }
            if (url.searchParams.get("list") === "usercontribs") {
                return {
                    query: {
                        namespaces: [{ id: 0, name: "Main" }],
                        usercontribs: [{
                            revid: Math.floor(Date.parse(url.searchParams.get("ucstart")) / 1000),
                            title: "Large".repeat(80),
                            timestamp: url.searchParams.get("ucstart"),
                            ns: 0
                        }]
                    }
                };
            }
            return { query: { logevents: [] } };
        }
    });

    try {
        const result = await fetchContributions(wiki(), "LargeHistoryUser", {
            period: "all",
            maxResponseBytes: 1200,
            now: new Date("2025-01-02T12:00:00Z")
        });
        assert.ok(result.contributions.length > 0);
        assert.equal(result.truncated, true);
        assert.equal(result.truncationReason, "response_limit");
    } finally {
        responseOverride = previousResponseOverride;
    }
});

test("heatmap builds enforce a process-wide concurrent admission limit", async () => {
    requests.length = 0;
    apiHandler = emptyApi;
    let releaseResponses;
    responseGate = new Promise(resolve => { releaseResponses = resolve; });
    const config = {
        enabled: true,
        defaultPeriod: "30d",
        namespaceFiltering: false,
        maxHistory: 100,
        followProfilePictureAccent: false
    };
    const sessions = Array.from({ length: MAX_ACTIVE_HEATMAP_BUILDS }, (_, index) => ({
        guildId: "concurrent-heatmaps",
        wikiKey: "concurrent-wiki",
        username: `ConcurrentUser${index}`,
        period: "30d",
        namespaceIds: [],
        namespacePage: 0,
        pageNamespaceIds: [],
        token: String(index).padStart(12, "0")
    }));
    let builds = [];
    try {
        builds = sessions.map(session => showHeatmapDirect({ guildId: session.guildId }, {
            ...session,
            wikiConfig: wiki(),
            config
        }));
        for (let attempt = 0; attempt < 20 &&
            requests.filter(url => url.searchParams.get("list") === "users").length < MAX_ACTIVE_HEATMAP_BUILDS;
            attempt++) {
            await new Promise(resolve => setImmediate(resolve));
        }
        assert.equal(
            requests.filter(url => url.searchParams.get("list") === "users").length,
            MAX_ACTIVE_HEATMAP_BUILDS
        );
        await assert.rejects(
            showHeatmapDirect({ guildId: "concurrent-heatmaps" }, {
                ...sessions[0],
                wikiConfig: wiki(),
                config,
                username: "RejectedUser",
                token: "999999999999"
            }),
            error => error.code === "HEATMAP_RETRIEVAL_BUSY"
        );
    } finally {
        releaseResponses();
        responseGate = null;
    }
    await Promise.all(builds);
});

test("non-JSON contribution bodies are bounded by the response budget", async () => {
    requests.length = 0;
    let consumedChunks = 0;
    responseOverride = url => {
        if (url.searchParams.get("list") === "users") {
            return {
                ok: true,
                status: 200,
                headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
                json: async () => ({ query: { users: [{ name: "LargeUser" }] } })
            };
        }
        return {
            ok: true,
            status: 200,
            headers: { get: name => name.toLowerCase() === "content-type" ? "text/html" : null },
            body: Readable.from((async function* () {
                for (let index = 0; index < 20; index++) {
                    consumedChunks++;
                    yield Buffer.alloc(20, 65);
                }
            })())
        };
    };
    try {
        const result = await fetchContributions(wiki(), "LargeUser", {
            maxResponseBytes: 100,
            now: new Date("2025-01-02T00:00:00Z")
        });
        assert.deepEqual(result.contributions, []);
        assert.equal(result.truncationReason, "response_limit");
        assert.ok(consumedChunks < 20);
    } finally {
        responseOverride = null;
    }
});

test("HTTP error bodies are bounded by the response budget", async () => {
    responseOverride = url => {
        if (url.searchParams.get("list") === "users") {
            return {
                ok: true,
                status: 200,
                headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
                json: async () => ({ query: { users: [{ name: "ErrorUser" }] } })
            };
        }
        return {
            ok: false,
            status: 503,
            headers: { get: name => name.toLowerCase() === "content-type" ? "text/plain" : null },
            body: Readable.from([Buffer.alloc(500, 65)])
        };
    };
    try {
        const result = await fetchContributions(wiki(), "ErrorUser", {
            maxResponseBytes: 120,
            now: new Date("2025-01-02T00:00:00Z")
        });
        assert.deepEqual(result.contributions, []);
        assert.equal(result.truncated, true);
        assert.equal(result.truncationReason, "response_limit");
    } finally {
        responseOverride = null;
    }
});

test("an AbortError while reading a contribution body becomes time-limit truncation", async () => {
    responseOverride = url => {
        if (url.searchParams.get("list") === "users") {
            return {
                ok: true,
                status: 200,
                headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
                json: async () => ({ query: { users: [{ name: "TimedUser" }] } })
            };
        }
        if (!url.searchParams.has("uccontinue")) {
            return {
                ok: true,
                status: 200,
                headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
                body: Readable.from([Buffer.from(JSON.stringify({
                    query: {
                        namespaces: [{ id: 0, name: "Main" }],
                        usercontribs: [{
                            revid: 1,
                            title: "Completed page",
                            timestamp: "2025-01-02T00:00:00Z",
                            ns: 0
                        }]
                    },
                    continue: { continue: "-||", uccontinue: "next-page" }
                }))])
            };
        }
        return {
            ok: true,
            status: 200,
            headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
            body: Readable.from((async function* () {
                await new Promise(resolve => setTimeout(resolve, 250));
                throw new DOMException("The operation was aborted.", "AbortError");
            })())
        };
    };
    try {
        const result = await fetchContributions(wiki(), "TimedUser", {
            maxDurationMs: 200,
            now: new Date("2025-01-02T00:00:00Z")
        });
        assert.deepEqual(result.contributions.map(item => item.title), ["Completed page"]);
        assert.equal(result.truncated, true);
        assert.equal(result.truncationReason, "time_limit");
    } finally {
        responseOverride = null;
    }
});

test("non-timeout AbortErrors while reading contribution bodies still propagate", async () => {
    responseOverride = url => {
        if (url.searchParams.get("list") === "users") {
            return {
                ok: true,
                status: 200,
                headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
                json: async () => ({ query: { users: [{ name: "AbortUser" }] } })
            };
        }
        return {
            ok: true,
            status: 200,
            headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
            body: Readable.from((async function* () {
                throw new DOMException("The operation was aborted.", "AbortError");
            })())
        };
    };
    try {
        await assert.rejects(
            fetchContributions(wiki(), "AbortUser", { maxDurationMs: 10_000 }),
            error => error.name === "AbortError"
        );
    } finally {
        responseOverride = null;
    }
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

test("all-time contributions are fetched concurrently in date windows and merged once", async () => {
    requests.length = 0;
    let activeRequests = 0;
    let maximumActiveRequests = 0;
    const now = new Date("2025-01-02T12:00:00Z");
    const earliest = Date.parse("2001-01-01T00:00:00Z");
    const duration = now.getTime() - earliest;
    const probeTimestamp = "2024-12-31T12:00:00Z";
    const windowBoundaries = Array.from({ length: 5 }, (_, index) =>
        now.getTime() - Math.floor(duration * index / 4));
    const eventByTimestamp = new Map([[probeTimestamp, Math.floor(Date.parse(probeTimestamp) / 1000)]]);
    apiHandler = async url => {
        if (url.searchParams.get("list") === "users") {
            return { query: { users: [{ name: "WindowUser" }] } };
        }
        if (url.searchParams.get("ucdir") === "older" && url.searchParams.get("uclimit") === "100") {
            return {
                query: {
                    namespaces: [{ id: 0, name: "Main" }],
                    usercontribs: [{
                        revid: Math.floor(Date.parse(probeTimestamp) / 1000),
                        title: "Recent probe edit",
                        timestamp: probeTimestamp,
                        ns: 0
                    }]
                },
                continue: { continue: "-||", uccontinue: "probe-more" }
            };
        }
        if (url.searchParams.get("ucdir") === "newer") {
            return {
                query: {
                    namespaces: [{ id: 0, name: "Main" }],
                    usercontribs: [{
                        revid: 1,
                        title: "Earliest edit",
                        timestamp: "2001-01-01T00:00:00Z",
                        ns: 0
                    }]
                },
                continue: { continue: "-||", uccontinue: "probe-more" }
            };
        }
        activeRequests++;
        maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
        await new Promise(resolve => setTimeout(resolve, 10));
        activeRequests--;

        const start = Date.parse(url.searchParams.get("ucend"));
        const end = Date.parse(url.searchParams.get("ucstart"));
        const timestamps = [
            new Date(start + Math.floor((end - start) / 2)).toISOString(),
            ...[probeTimestamp]
                .filter(timestamp => Date.parse(timestamp) >= start && Date.parse(timestamp) <= end),
            ...windowBoundaries.slice(1, -1)
                .filter(boundary => boundary >= start && boundary <= end)
                .map(boundary => new Date(boundary).toISOString())
        ];
        const usercontribs = timestamps.map(timestamp => {
            const revisionId = Math.floor(Date.parse(timestamp) / 1000);
            eventByTimestamp.set(timestamp, revisionId);
            return { revid: revisionId, title: `Page ${revisionId}`, timestamp, ns: 0 };
        });
        return {
            query: {
                namespaces: [{ id: 0, name: "Main" }],
                usercontribs
            }
        };
    };

    const result = await fetchContributions(wiki(), "WindowUser", {
        period: "all",
        maxHistory: 20,
        now
    });
    const contributionRequests = requests.filter(url =>
        url.searchParams.get("list") === "usercontribs" &&
        url.searchParams.get("ucdir") === "older" &&
        url.searchParams.get("uclimit") === "max");

    assert.equal(contributionRequests.length, 4);
    assert.ok(maximumActiveRequests > 1);
    assert.ok(maximumActiveRequests <= 4);
    assert.equal(new Set(contributionRequests.map(url => url.searchParams.get("ucstart"))).size, 4);
    assert.equal(result.contributions.length, eventByTimestamp.size);
    assert.deepEqual(
        result.contributions.map(item => item.timestamp),
        [...eventByTimestamp.keys()].sort().reverse()
    );
    assert.equal(result.truncated, false);
});

test("small all-time histories finish from the probe batches without extra windows", async () => {
    requests.length = 0;
    apiHandler = url => url.searchParams.get("list") === "users"
        ? { query: { users: [{ name: "SmallHistoryUser" }] } }
        : {
            query: {
                namespaces: [{ id: 0, name: "Main" }],
                usercontribs: [{
                    revid: 1,
                    title: "Main page",
                    timestamp: "2025-01-02T00:00:00Z",
                    ns: 0
                }]
            }
        };
    uploadEventHandler = () => ({
        query: {
            logevents: [{
                logid: 101,
                ns: 6,
                title: "File:Example.png",
                timestamp: "2025-01-01T00:00:00Z"
            }]
        }
    });

    try {
        const result = await fetchContributions(wiki(), "SmallHistoryUser", {
            period: "all",
            now: new Date("2025-01-02T12:00:00Z")
        });
        assert.deepEqual(result.contributions.map(item => item.type || "revision").sort(), ["revision", "upload"]);
        assert.equal(requests.filter(url => url.searchParams.get("list") === "usercontribs").length, 1);
        assert.equal(requests.filter(url => url.searchParams.get("list") === "logevents").length, 1);
        assert.equal(result.truncated, false);
    } finally {
        uploadEventHandler = async () => ({ query: { logevents: [] } });
    }
});

test("all-time probe contributions are filtered by selected namespaces", async () => {
    apiHandler = url => url.searchParams.get("list") === "users"
        ? { query: { users: [{ name: "FilteredProbeUser" }] } }
        : {
            query: {
                namespaces: [
                    { id: 0, name: "Main" },
                    { id: 2, name: "User" }
                ],
                usercontribs: [
                    { revid: 1, title: "Main page", timestamp: "2025-01-02T00:00:00Z", ns: 0 },
                    { revid: 2, title: "User:Example", timestamp: "2025-01-01T00:00:00Z", ns: 2 }
                ]
            }
        };

    const result = await fetchContributions(wiki(), "FilteredProbeUser", {
        period: "all",
        namespaceIds: [0],
        now: new Date("2025-01-02T12:00:00Z")
    });
    assert.deepEqual(result.contributions.map(item => item.ns), [0]);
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
    assert.equal(firstRequestCount, 3);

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
    assert.equal(requests.length, 3 + 3 + 3 + 2 + 3 + 3);
});

test("heatmap cache keys preserve endpoint path and username case", async () => {
    clearHeatmapCache();
    requests.length = 0;
    apiHandler = emptyApi;
    const options = { period: "30d", maxHistory: 100, guildId: "case-sensitive", now: new Date("2025-01-01T12:00:00Z") };

    await getHeatmapData(wiki("https://wiki.example/Wiki/api.php"), "User", options);
    await getHeatmapData(wiki("https://wiki.example/wiki/api.php"), "User", options);
    await getHeatmapData(wiki("https://wiki.example/wiki/api.php"), "user", options);
    await getHeatmapData(wiki("HTTPS://WIKI.EXAMPLE/wiki/api.php"), "user", options);

    assert.equal(requests.length, 9);
    assert.deepEqual(requests.map(url => url.pathname), [
        "/Wiki/api.php", "/Wiki/api.php", "/Wiki/api.php",
        "/wiki/api.php", "/wiki/api.php", "/wiki/api.php",
        "/wiki/api.php", "/wiki/api.php", "/wiki/api.php"
    ]);

    const cacheKey = endpoint => makeCacheKey(
        wiki(endpoint), "User", "30d", null, 100, options.now, options.guildId
    );
    assert.equal(cacheKey("HTTPS://WIKI.EXAMPLE/wiki/api.php"), cacheKey("https://wiki.example/wiki/api.php"));
    assert.notEqual(cacheKey("https://wiki.example/wiki/api.php?Mode=Case"), cacheKey("https://wiki.example/wiki/api.php?mode=Case"));
});

test("all-time rendering span is bounded independently of returned revisions", async () => {
    clearHeatmapCache();
    apiHandler = url => url.searchParams.get("list") === "users"
        ? { query: { users: [{ name: "OldUser" }] } }
        : {
            query: {
                namespaces: [{ id: 0, name: "Main" }],
                usercontribs: [{ revid: 1, title: "Old page", timestamp: "1800-01-01T00:00:00Z", ns: 0 }]
            }
        };

    const result = await getHeatmapData(wiki(), "OldUser", {
        period: "all",
        maxHistory: 100,
        guildId: "render-span",
        now: new Date("2025-01-02T12:00:00Z")
    });
    assert.equal(result.startDate, "1925-01-02");
    assert.equal(result.stats.total, 0);
    assert.equal(result.truncated, true);
    assert.equal(result.truncationReason, "render_span");
});

test("heatmap control rejects a catalogue entry retargeted after publication", async () => {
    const guildId = "heatmap-stale-wiki";
    const wikiKey = "heatmap-wiki";
    const previousState = structuredClone(getSavedState());
    const wikiConfig = {
        name: "Heatmap Wiki",
        baseUrl: "https://first.example",
        apiEndpoint: "https://first.example/w/api.php",
        articlePath: "https://first.example/wiki/"
    };
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            wikis: [wikiKey],
            customWikis: { [wikiKey]: wikiConfig },
            features: { heatmaps: true },
            heatmap: {}
        }
    });

    try {
        const config = getHeatmapConfig(guildId);
        const button = createEditCountHeatmapButton(guildId, wikiKey, "User", config, null, wikiConfig);
        setHeatmapMessageId(button.token, "stale-wiki-message");
        setSavedState({
            ...getSavedState(),
            [guildId]: {
                ...getSavedState()[guildId],
                customWikis: {
                    [wikiKey]: { ...wikiConfig, apiEndpoint: "https://second.example/w/api.php" }
                }
            }
        });

        const replies = [];
        await handleHeatmapInteraction({
            customId: button.customId,
            guildId,
            message: { id: "stale-wiki-message" },
            reply: async payload => replies.push(payload)
        });
        assert.match(replies[0].content, /configuration changed/);
    } finally {
        setSavedState(previousState);
    }
});

test("heatmap control rejects a wiki endpoint retargeted while building", async () => {
    const guildId = "heatmap-wiki-change-during-build";
    const wikiKey = "heatmap-wiki";
    const previousState = structuredClone(getSavedState());
    const wikiConfig = {
        name: "Heatmap Wiki",
        baseUrl: "https://first.example",
        apiEndpoint: "https://first.example/w/api.php",
        articlePath: "https://first.example/wiki/"
    };
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: wikiKey,
            wikis: [wikiKey],
            customWikis: { [wikiKey]: wikiConfig },
            features: { heatmaps: true },
            heatmap: {}
        }
    });

    let releaseResponses = null;
    try {
        const config = getHeatmapConfig(guildId);
        const initial = await showHeatmapDirect({ guildId }, {
            wikiConfig,
            wikiKey,
            username: "BuildTarget",
            config
        });
        setHeatmapMessageId(initial.token, "retargeted-wiki-message");
        requests.length = 0;
        responseGate = new Promise(resolve => { releaseResponses = resolve; });

        const followUps = [];
        let edits = 0;
        const update = handleHeatmapInteraction({
            customId: `heatmap:period:${initial.token}:90d`,
            guildId,
            message: { id: "retargeted-wiki-message" },
            deferUpdate: async () => {},
            editReply: async () => { edits++; },
            followUp: async payload => followUps.push(payload),
            reply: async () => {}
        });
        for (let attempt = 0; attempt < 20 &&
            requests.filter(url => url.searchParams.get("list") === "users").length < 1;
            attempt++) {
            await new Promise(resolve => setImmediate(resolve));
        }
        setSavedState({
            ...getSavedState(),
            [guildId]: {
                ...getSavedState()[guildId],
                customWikis: {
                    [wikiKey]: { ...wikiConfig, apiEndpoint: "https://second.example/w/api.php" }
                }
            }
        });
        releaseResponses();
        responseGate = null;
        await update;

        assert.equal(edits, 0);
        assert.match(followUps[0].content, /configuration changed/);
    } finally {
        releaseResponses?.();
        responseGate = null;
        setSavedState(previousState);
    }
});

test("failed namespace publication keeps the original menu state", async () => {
    const guildId = "heatmap-namespace-transaction";
    const previousState = structuredClone(getSavedState());
    setSavedState({
        ...previousState,
        [guildId]: {
            features: { heatmaps: true },
            heatmap: { namespaceFiltering: true, maxHistory: 100 }
        }
    });
    const namespaces = Array.from({ length: 51 }, (_, id) => ({ id, name: `Namespace ${id}` }));
    apiHandler = url => url.searchParams.get("list") === "users"
        ? { query: { users: [{ name: "NamespaceUser" }] } }
        : {
            query: {
                namespaces,
                usercontribs: [{ revid: 1, title: "Main", timestamp: "2025-01-01T00:00:00Z", ns: 0 }]
            }
        };

    try {
        const config = getHeatmapConfig(guildId);
        const interactionContext = { guildId, guild: { id: guildId } };
        const payload = await showHeatmapDirect(interactionContext, {
            wikiConfig: wiki(),
            wikiKey: null,
            username: "NamespaceUser",
            config
        });
        setHeatmapMessageId(payload.token, "namespace-menu-message");
        const request = {
            customId: `heatmap:namespace:${payload.token}`,
            guildId,
            message: { id: "namespace-menu-message" },
            values: ["2", "next"],
            deferUpdate: async () => {},
            editReply: async () => { throw new Error("Discord edit failed"); },
            followUp: async () => {},
            reply: async () => { throw new Error("The original menu selection was rejected."); }
        };

        await handleHeatmapInteraction(request);
        let accepted = false;
        request.editReply = async () => { accepted = true; };
        request.reply = async payload => { throw new Error(payload.content); };
        await handleHeatmapInteraction(request);
        assert.equal(accepted, true);
    } finally {
        setSavedState(previousState);
    }
});

test("heatmaps are enabled by default and /editcount can show its heatmap button", () => {
    const config = getHeatmapConfig(null);
    assert.equal(DEFAULT_HEATMAP_CONFIG.enabled, true);
    assert.equal(config.enabled, true);
    assert.equal("crossWikiSupport" in config, false);
    assert.equal(config.followProfilePictureAccent, false);
    assert.equal(canUseHeatmapOnWiki("guild", "other-wiki", { enabled: true }), true);
    assert.equal(canUseHeatmapOnWiki("guild", "other-wiki", { enabled: false }), false);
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

test("configuration transfer ignores the removed cross-wiki heatmap setting", () => {
    const code = exportConfig({ heatmap: { crossWikiSupport: false, namespaceFiltering: true } });
    const [, body] = code.split(".");
    const exported = JSON.parse(zlib.brotliDecompressSync(Buffer.from(body, "base64url")).toString("utf8"));
    assert.equal(exported.v, 3);
    assert.deepEqual(importConfig(code), { heatmap: { namespaceFiltering: true } });

    const legacyCompatibleCode = exportConfig({ defaultWiki: "main" });
    const [, legacyCompatibleBody] = legacyCompatibleCode.split(".");
    const legacyCompatible = JSON.parse(zlib.brotliDecompressSync(Buffer.from(legacyCompatibleBody, "base64url")).toString("utf8"));
    assert.equal(legacyCompatible.v, 2);

    const legacyBody = zlib.brotliCompressSync(Buffer.from(JSON.stringify({ v: 2, c: { d: "main" } }))).toString("base64url");
    const legacyCode = `WGC1.${legacyBody}.${crypto.createHash("sha256").update(legacyBody).digest("hex").slice(0, 8)}`;
    assert.deepEqual(importConfig(legacyCode), { defaultWiki: "main" });

    const unsupportedBody = zlib.brotliCompressSync(Buffer.from(JSON.stringify({ v: 3, c: { unknown: true } }))).toString("base64url");
    const unsupportedCode = `WGC1.${unsupportedBody}.${crypto.createHash("sha256").update(unsupportedBody).digest("hex").slice(0, 8)}`;
    assert.throws(() => importConfig(unsupportedCode), /unsupported settings/i);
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

test("incomplete heatmap copy does not expose internal retrieval budget wording", () => {
    const data = {
        username: "Example",
        wikiName: "Example Wiki",
        namespaces: [],
        stats: {
            daily: Object.create(null),
            total: 0,
            activeDays: 0,
            averagePerActiveDay: 0,
            highestDay: 0
        },
        period: { end: new Date("2025-01-02T00:00:00Z") },
        truncated: true,
        truncationReason: "time_limit",
        maxHistory: 8000
    };
    const session = {
        token: "0123456789ab",
        username: "Example",
        period: "all",
        namespaceIds: [],
        namespacePage: 0,
        pageNamespaceIds: [],
        backContainer: null
    };
    const { container, imageOptions } = buildHeatmapContainer(
        session,
        data,
        "guild",
        { namespaceFiltering: false },
        "#2da44e"
    );
    const serialized = JSON.stringify(container.toJSON());

    assert.match(serialized, /Some older activity may be missing/);
    assert.doesNotMatch(serialized, /work budget/i);
    assert.equal(imageOptions.truncationReason, "time_limit");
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

test("Canvas heatmap adds the wiki logo as a softly faded top-right watermark", async () => {
    const logoCanvas = createCanvas(8, 8);
    const logoContext = logoCanvas.getContext("2d");
    logoContext.fillStyle = "#ff0000";
    logoContext.fillRect(0, 0, 8, 8);
    const options = {
        wikiName: "Example Wiki",
        username: "Example",
        periodLabel: "30 days",
        stats: {
            daily: {},
            total: 0,
            activeDays: 0,
            averagePerActiveDay: 0,
            highestDay: 0
        },
        startDate: "2025-01-01",
        endDate: "2025-01-30",
        theme: "dark",
        accentColor: "#a23f8d"
    };
    const plain = await renderHeatmapPng(options);
    const watermarked = await renderHeatmapPng({ ...options, logoBuffer: logoCanvas.toBuffer("image/png") });
    const plainImage = await loadImage(plain.png);
    const watermarkedImage = await loadImage(watermarked.png);
    const drawWidth = Math.min(336, Math.round(watermarked.width * 0.736));
    const drawHeight = Math.min(264, Math.round(watermarked.height * 0.608));
    const drawnSize = Math.round(8 * Math.min(drawWidth / 8, drawHeight / 8));
    const sampleX = Math.round((watermarked.width - drawnSize + watermarked.width * 0.1 + drawnSize / 2) * 2);
    const sampleY = Math.round((-watermarked.height * 0.1 + drawnSize / 2) * 2);
    const plainCanvas = createCanvas(plainImage.width, plainImage.height);
    const watermarkedCanvas = createCanvas(watermarkedImage.width, watermarkedImage.height);
    plainCanvas.getContext("2d").drawImage(plainImage, 0, 0);
    watermarkedCanvas.getContext("2d").drawImage(watermarkedImage, 0, 0);
    const plainPixel = plainCanvas.getContext("2d").getImageData(sampleX, sampleY, 1, 1).data;
    const logoPixel = watermarkedCanvas.getContext("2d").getImageData(sampleX, sampleY, 1, 1).data;
    assert.ok(logoPixel[0] > plainPixel[0] + 10);
    assert.ok(logoPixel[3] === 255);
});

test("wiki logo requests preserve existing API endpoint query parameters", async () => {
    const previousApiHandler = apiHandler;
    const previousResponseOverride = responseOverride;
    const logoUrl = "https://cdn.example/logo.png";
    apiHandler = () => ({ query: { general: { logo: logoUrl } } });
    responseOverride = url => ({
        ok: true,
        status: 200,
        headers: {
            get: name => name.toLowerCase() === "content-type"
                ? url.href === logoUrl ? "image/png" : "application/json"
                : null
        },
        arrayBuffer: async () => url.href === logoUrl
            ? Buffer.from([137, 80, 78, 71])
            : Buffer.alloc(0),
        json: async () => apiHandler(url)
    });

    try {
        requests.length = 0;
        await getWikiLogoImage(wiki("https://logo-query.example/w/api.php?origin=*"));
        const apiRequest = requests.find(url => url.searchParams.get("meta") === "siteinfo");
        assert.equal(apiRequest.searchParams.get("origin"), "*");
        assert.equal(apiRequest.searchParams.get("action"), "query");
    } finally {
        apiHandler = previousApiHandler;
        responseOverride = previousResponseOverride;
    }
});

test("wiki logo metadata response bodies are bounded", async () => {
    const previousResponseOverride = responseOverride;
    let consumedChunks = 0;
    responseOverride = () => ({
        ok: true,
        status: 200,
        headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
        body: Readable.from((async function* () {
            for (let index = 0; index < 80; index++) {
                consumedChunks++;
                yield Buffer.alloc(64 * 1024, 65);
            }
        })())
    });

    try {
        await assert.rejects(
            getWikiLogoImage(wiki("https://logo-limit.example/w/api.php")),
            /response exceeded its size limit/
        );
        assert.ok(consumedChunks < 80);
    } finally {
        responseOverride = previousResponseOverride;
    }
});

test("SVG wiki logos are converted to white transparent PNGs", async () => {
    const previousApiHandler = apiHandler;
    const previousResponseOverride = responseOverride;
    const logoUrl = "https://cdn.example/logo-white-conversion.svg?heatmap-test=1";
    const svg = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"><rect width="1" height="1" fill="#ff0000"/><rect x="1" width="1" height="1" fill="#0000ff" fill-opacity="0.5"/></svg>'
    );
    apiHandler = () => ({ query: { general: { logo: logoUrl } } });
    responseOverride = url => ({
        ok: true,
        status: 200,
        headers: {
            get: name => name.toLowerCase() === "content-type"
                ? url.href === logoUrl ? "image/svg+xml" : "application/json"
                : null
        },
        arrayBuffer: async () => url.href === logoUrl ? svg : Buffer.alloc(0),
        json: async () => apiHandler(url)
    });

    try {
        const png = await getWikiLogoImage(wiki("https://logo-svg-test.example/w/api.php"));
        assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
        const image = await loadImage(png);
        const canvas = createCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        assert.deepEqual([...context.getImageData(0, 0, 1, 1).data], [255, 255, 255, 255]);
        const transparentPixel = [...context.getImageData(1, 0, 1, 1).data];
        assert.deepEqual(transparentPixel.slice(0, 3), [255, 255, 255]);
        assert.ok(transparentPixel[3] >= 126 && transparentPixel[3] <= 129);
    } finally {
        apiHandler = previousApiHandler;
        responseOverride = previousResponseOverride;
    }
});

test("wiki logo loading accepts a 1 MiB image within its bounded download size", async () => {
    const previousApiHandler = apiHandler;
    const previousResponseOverride = responseOverride;
    const logoUrl = "https://cdn.example/logo-over-512k.png?heatmap-test=1";
    const logoBytes = Buffer.alloc(1024 * 1024, 1);
    apiHandler = () => ({ query: { general: { logo: logoUrl } } });
    responseOverride = url => {
        const isLogo = url.href === logoUrl;
        return {
            ok: true,
            status: 200,
            headers: {
                get: name => name.toLowerCase() === "content-type"
                    ? isLogo ? "image/png" : "application/json"
                    : name.toLowerCase() === "content-length" && isLogo
                        ? String(logoBytes.length)
                        : null
            },
            arrayBuffer: async () => isLogo ? logoBytes : Buffer.alloc(0),
            json: async () => apiHandler(url)
        };
    };

    try {
        const image = await getWikiLogoImage(wiki("https://logo-size-test.example/w/api.php"));
        assert.equal(image.length, logoBytes.length);
    } finally {
        apiHandler = previousApiHandler;
        responseOverride = previousResponseOverride;
    }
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
