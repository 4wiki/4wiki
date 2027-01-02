const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
    apiCandidates,
    buildRecentChangesParams,
    getRecentChanges,
    validateWiki
} = require("../functions/watchers/recentChangesApi.js");
const {
    RecentChangesStore
} = require("../functions/watchers/recentChangesStore.js");
const {
    RecentChangesMonitor,
    isChangeFiltered,
    sortChanges
} = require("../functions/watchers/recentChanges.js");
const {
    buildNotification
} = require("../functions/watchers/recentChangesMessage.js");
const { readFilterOptions } = require("../bot/recentChangesCommand.js");
const { buildDmCommands, buildGuildCommands } = require("../bot/commands.js");

function response(json, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        async text() {
            return JSON.stringify(json);
        }
    };
}

function tempDatabase(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "4wiki-recent-changes-"));
    const dbPath = path.join(directory, "state.db");
    const stores = [];
    t.after(() => {
        for (const store of stores) {
            try { store.close(); } catch {}
        }
        fs.rmSync(directory, { recursive: true, force: true });
    });
    return {
        path: dbPath,
        open() {
            const store = new RecentChangesStore(dbPath);
            stores.push(store);
            return store;
        }
    };
}

function subscription(overrides = {}) {
    return {
        guild_id: "guild-a",
        channel_id: "channel-a",
        webhook_id: "webhook-a",
        webhook_token: "do-not-log-this-token",
        api_endpoint: "https://wiki.example/w/api.php",
        base_url: "https://wiki.example",
        article_path: "https://wiki.example/wiki/$1",
        wiki_name: "Example Wiki",
        format: "embed",
        filters: {},
        ...overrides
    };
}

function change(rcid, timestamp, overrides = {}) {
    return {
        rcid,
        timestamp,
        type: "edit",
        ns: 0,
        title: `Page ${rcid}`,
        user: "Editor",
        comment: "Updated page",
        revid: rcid + 100,
        old_revid: rcid + 99,
        ...overrides
    };
}

test("API candidates accept wiki roots and explicit api.php URLs", () => {
    assert.deepEqual(apiCandidates("https://wiki.example"), [
        "https://wiki.example/w/api.php",
        "https://wiki.example/api.php"
    ]);
    assert.deepEqual(apiCandidates("https://wiki.example/custom/api.php?x=1"), [
        "https://wiki.example/custom/api.php"
    ]);
});

test("wiki validation requires Recent Changes and records an initial rcid baseline", async () => {
    const validated = await validateWiki("https://wiki.example/w/api.php", async (url, options) => {
        assert.match(url, /list=recentchanges/);
        assert.match(url, /meta=siteinfo/);
        assert.equal(options.validateDestination, true);
        return response({
            query: {
                general: { sitename: "Example Wiki", server: "https://wiki.example", articlepath: "/wiki/$1" },
                recentchanges: [{ rcid: 42, timestamp: "2026-12-30T12:00:00Z" }]
            }
        });
    });

    assert.equal(validated.wikiName, "Example Wiki");
    assert.equal(validated.baseline.rcid, 42);
    assert.equal(validated.articlePath, "https://wiki.example/wiki/$1");
});

test("validation rejects URLs without the required API response", async () => {
    await assert.rejects(
        validateWiki("https://wiki.example/w/api.php", async () => response({ query: {} })),
        /Recent Changes/
    );
    assert.throws(() => apiCandidates("not a url/with spaces"), /valid wiki URL/);
});

test("Recent Changes requests continue through every requested page with all continuation keys", async () => {
    const calls = [];
    const result = await getRecentChanges("https://wiki.example/w/api.php", "2026-12-30T12:00:00Z", {
        limit: 1,
        maxPages: 3,
        request: async url => {
            const parsed = new URL(url);
            calls.push(parsed.searchParams);
            if (calls.length === 1) {
                return response({
                    query: { recentchanges: [change(1, "2026-12-30T12:01:00Z")] },
                    continue: { rccontinue: "next|1", continue: "-||" }
                });
            }
            return response({
                query: { recentchanges: [change(2, "2026-12-30T12:02:00Z")] }
            });
        }
    });

    assert.equal(result.hasMore, false);
    assert.deepEqual(result.changes.map(item => item.rcid), [1, 2]);
    assert.equal(calls[0].get("rcstart"), "2026-12-30T12:00:00Z");
    assert.equal(calls[1].get("rccontinue"), "next|1");
    assert.equal(calls[1].get("continue"), "-||");
    assert.equal(calls[0].get("rclimit"), "1");
});

test("malformed Recent Changes continuation data is rejected", async () => {
    await assert.rejects(getRecentChanges("https://wiki.example/w/api.php", null, {
        request: async () => response({
            query: { recentchanges: [] },
            continue: { continue: "-||" }
        })
    }), /invalid Recent Changes continuation/);
});

test("change order uses timestamp and then rcid", () => {
    assert.deepEqual(sortChanges([
        change(2, "2026-12-30T12:02:00Z"),
        change(4, "2026-12-30T12:01:00Z"),
        change(3, "2026-12-30T12:01:00Z")
    ]).map(item => item.rcid), [3, 4, 2]);
});

test("subscriptions persist independently for multiple wikis and reject guild duplicates", t => {
    const database = tempDatabase(t);
    const store = database.open();
    const baseline = { rcid: 10, timestamp: "2026-12-30T12:00:00Z" };
    const first = store.addSubscription(subscription(), baseline);
    store.enqueueChanges(subscription().api_endpoint, [change(11, "2026-12-30T12:01:00Z")]);
    const pendingSubscription = store.addSubscription(subscription({
        guild_id: "guild-c",
        webhook_id: "webhook-c"
    }), baseline);
    const second = store.addSubscription(subscription({
        guild_id: "guild-b",
        api_endpoint: "https://other.example/w/api.php",
        webhook_id: "webhook-b"
    }), { rcid: 3, timestamp: "2026-12-30T11:00:00Z" });

    assert.equal(store.listEndpoints().length, 2);
    assert.equal(store.listSubscriptions("guild-a")[0].id, first);
    assert.equal(store.getSubscription(second, "guild-b").api_endpoint, "https://other.example/w/api.php");
    assert.deepEqual(
        store.getDeliveries(subscription().api_endpoint, 11).map(delivery => delivery.subscription_id),
        [first, pendingSubscription]
    );
    assert.throws(() => store.addSubscription(subscription(), baseline), /already has a subscription/);
});

test("queued changes and delivery acknowledgements survive restart without duplicate enqueue", t => {
    const database = tempDatabase(t);
    let store = database.open();
    store.addSubscription(subscription(), { rcid: 0, timestamp: "2026-12-30T12:00:00Z" });
    const batch = [
        change(1, "2026-12-30T12:01:00Z"),
        change(2, "2026-12-30T12:02:00Z")
    ];
    store.enqueueChanges(subscription().api_endpoint, batch);
    store.markDelivery(subscription().api_endpoint, 1, 1, "sent");
    store.completeChange(subscription().api_endpoint, 1, batch[0].timestamp);
    store.close();

    store = database.open();
    store.enqueueChanges(subscription().api_endpoint, batch);
    const queue = store.getQueuedChanges(subscription().api_endpoint);
    assert.deepEqual(queue.map(row => row.rcid), [2]);
    assert.equal(store.getDeliveries(subscription().api_endpoint, 2)[0].status, "pending");
    assert.equal(store.getCheckpoint(subscription().api_endpoint).last_rcid, 1);
});

test("delivery failures hold the checkpoint and are retried after restart", async t => {
    const database = tempDatabase(t);
    let store = database.open();
    const endpoint = subscription().api_endpoint;
    store.addSubscription(subscription(), { rcid: 0, timestamp: "2026-12-30T12:00:00Z" });
    let currentTime = Date.parse("2026-12-30T12:05:00Z");
    let fail = true;
    const sent = [];
    const monitor = new RecentChangesMonitor({
        store,
        now: () => currentTime,
        maxDeliveriesPerPoll: 10,
        fetchChanges: async () => ({
            changes: [
                change(1, "2026-12-30T12:01:00Z"),
                change(2, "2026-12-30T12:02:00Z")
            ],
            hasMore: false
        }),
        deliver: async (_sub, item) => {
            if (item.rcid === 1 && fail) {
                fail = false;
                throw new Error("temporary Discord error do-not-log-this-token");
            }
            sent.push(item.rcid);
        }
    });

    const originalConsoleError = console.error;
    console.error = () => {};
    try {
        await monitor.pollOnce();
        assert.equal(store.getCheckpoint(endpoint).last_rcid, 0);
        assert.equal(store.getQueuedChanges(endpoint).length, 2);
        store.close();

        store = database.open();
        monitor.store = store;
        currentTime += 20_000;
        await monitor.pollOnce();
    } finally {
        console.error = originalConsoleError;
        store.close();
    }

    assert.deepEqual(sent, [1, 2]);
    const reopened = database.open();
    assert.equal(reopened.getCheckpoint(endpoint).last_rcid, 2);
    assert.equal(reopened.getQueuedChanges(endpoint).length, 0);
});

test("live subscription updates change filters and destination before queued delivery", async t => {
    const database = tempDatabase(t);
    const store = database.open();
    const endpoint = subscription().api_endpoint;
    const id = store.addSubscription(subscription(), { rcid: 0, timestamp: "2026-12-30T12:00:00Z" });
    store.enqueueChanges(endpoint, [
        change(1, "2026-12-30T12:01:00Z", { ns: 2 }),
        change(2, "2026-12-30T12:02:00Z", { ns: 0 })
    ]);
    store.updateSubscription(id, "guild-a", {
        channel_id: "new-channel",
        webhook_id: "new-webhook",
        webhook_token: "new-token",
        format: "compact",
        filters: { namespaces: [0], users: null, types: ["edit"], ignoreBots: false, ignoreMinor: true }
    });

    const deliveries = [];
    const monitor = new RecentChangesMonitor({
        store,
        deliver: async (current, item) => deliveries.push({
            channelId: current.channel_id,
            format: current.format,
            rcid: item.rcid
        })
    });
    await monitor.processPending(endpoint);
    assert.equal(isChangeFiltered(change(1, "2026-12-30T12:01:00Z", { ns: 2 }), store.getSubscription(id).filters), true);
    assert.equal(isChangeFiltered(change(2, "2026-12-30T12:02:00Z", { minor: "" }), store.getSubscription(id).filters), true);
    assert.equal(isChangeFiltered(change(3, "2026-12-30T12:03:00Z"), { ignoreMinor: true }), false);
    assert.equal(isChangeFiltered(change(4, "2026-12-30T12:04:00Z", { bot: "" }), { ignoreBots: true }), true);
    assert.equal(isChangeFiltered(change(5, "2026-12-30T12:05:00Z", { bot: false }), { ignoreBots: true }), false);
    assert.deepEqual(deliveries, [{ channelId: "new-channel", format: "compact", rcid: 2 }]);
    assert.equal(store.getCheckpoint(endpoint).last_rcid, 2);
});

test("a failing wiki backs off without blocking other subscribed wikis", async t => {
    const database = tempDatabase(t);
    const store = database.open();
    const firstEndpoint = "https://a.example/w/api.php";
    const secondEndpoint = "https://b.example/w/api.php";
    const baseline = { rcid: 0, timestamp: "2026-12-30T12:00:00Z" };
    store.addSubscription(subscription({ api_endpoint: firstEndpoint }), baseline);
    store.addSubscription(subscription({
        guild_id: "guild-b",
        api_endpoint: secondEndpoint,
        webhook_id: "webhook-b"
    }), baseline);

    let currentTime = Date.parse("2026-12-30T12:05:00Z");
    const calls = new Map();
    const monitor = new RecentChangesMonitor({
        store,
        now: () => currentTime,
        fetchChanges: async endpoint => {
            calls.set(endpoint, (calls.get(endpoint) || 0) + 1);
            if (endpoint === firstEndpoint && calls.get(endpoint) === 1) {
                throw new Error("temporary MediaWiki failure");
            }
            return { changes: [], hasMore: false };
        }
    });

    const originalConsoleError = console.error;
    console.error = () => {};
    try {
        await monitor.pollOnce();
        await monitor.pollOnce();
        assert.equal(calls.get(firstEndpoint), 1);
        assert.equal(calls.get(secondEndpoint), 2);
        currentTime += 20_000;
        await monitor.pollOnce();
    } finally {
        console.error = originalConsoleError;
    }

    assert.equal(calls.get(firstEndpoint), 2);
    assert.equal(calls.get(secondEndpoint), 3);
});

test("filter command parsing supports reset-to-all and validates namespace and type values", () => {
    const options = {
        getString(name) {
            return {
                namespaces: "0,-1",
                users: "Editor,Other",
                types: "edit,new"
            }[name] ?? null;
        },
        getBoolean() { return null; }
    };
    assert.deepEqual(readFilterOptions(options), {
        namespaces: [0, -1],
        users: ["Editor", "Other"],
        types: ["edit", "new"],
        ignoreBots: false,
        ignoreMinor: false
    });

    assert.throws(() => readFilterOptions({
        ...options,
        getString(name) { return name === "namespaces" ? "main" : null; }
    }), /namespace IDs/);
    assert.throws(() => readFilterOptions({
        ...options,
        getString(name) { return name === "types" ? "unknown" : null; }
    }), /Change types/);
});

test("Recent Changes command is guild-only and keeps its wiki field as a URL", () => {
    const command = buildGuildCommands("1018420500839530536")
        .find(item => item.name === "recent-changes");
    const wikiOption = command.options.find(item => item.name === "add")
        .options.find(item => item.name === "wiki");

    assert.deepEqual(command.contexts, [0]);
    assert.deepEqual(command.integrationTypes, [0]);
    assert.equal(wikiOption.autocomplete, undefined);
    assert.equal(wikiOption.choices, undefined);
    assert.equal(buildDmCommands().some(item => item.name === "recent-changes"), false);
});

test("notification formats include page and diff links and stay within Discord limits", () => {
    const sub = subscription();
    const item = change(1, "2026-12-30T12:01:00Z", {
        title: "A & B",
        comment: "x".repeat(3000),
        minor: "",
        bot: ""
    });
    const embed = buildNotification(sub, item);
    assert.equal(embed.embeds[0].url, "https://wiki.example/wiki/A_%26_B");
    assert.ok(embed.embeds[0].fields.some(field => field.name === "Revision diff"));
    assert.ok(embed.embeds[0].fields.some(field => field.name === "Minor edit"));
    assert.ok(embed.embeds[0].fields.some(field => field.name === "Bot edit"));
    assert.equal(embed.embeds[0].fields.find(field => field.name === "Edit summary").value.length, 1024);

    const compact = buildNotification({ ...sub, format: "compact" }, item);
    assert.ok(compact.content.length <= 1900);
    assert.deepEqual(compact.allowedMentions, { parse: [] });
});
