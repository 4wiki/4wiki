const assert = require("node:assert/strict");
const test = require("node:test");
const { ComponentType } = require("discord.js");
const wikiUtils = require("../functions/utils/index.js");
const originalFetch = wikiUtils.fetch;
let apiResponse;
let specialPageHtml = "";
const apiRequests = [];
wikiUtils.fetch = async url => {
    const parsed = new URL(url);
    apiRequests.push(parsed);
    if (/\/Special:Editcount\//i.test(parsed.pathname)) {
        return {
            ok: true,
            status: 200,
            headers: { get: () => "text/html" },
            text: async () => specialPageHtml
        };
    }
    return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => apiResponse
    };
};
const { buildEditCountContainer, formatEditCountTable, getEditCountExtensionStatus, getUserEditCounts } = require("../functions/editCountNeue.js");
test.after(() => {
    wikiUtils.fetch = originalFetch;
});

const wikiConfig = {
    apiEndpoint: "https://wiki.example/w/api.php",
    articlePath: "https://wiki.example/wiki/"
};

const result = {
    username: "Example",
    total: 1500,
    edits: [
        { namespaceId: 0, namespace: "Main", count: 1200 },
        { namespaceId: 1, namespace: "Talk", count: 300 }
    ]
};

test("edit-count output shows per-namespace edits, percentages, and total", () => {
    const table = formatEditCountTable(result);
    assert.match(table, /Namespace\s+Edits\s+Percent/);
    assert.match(table, /Main\s+1,200\s+80\.0%/);
    assert.match(table, /Talk\s+300\s+20\.0%/);
    assert.match(table, /Total\s+1,500\s+100\.0%/);
});

test("edit-count container places the Special:EditCount link button after its text display", () => {
    const components = buildEditCountContainer({
        ...result,
        username: "example"
    }, {
        articlePath: wikiConfig.articlePath,
        emoji: "📊"
    }).toJSON().components;
    assert.equal(components[0].type, ComponentType.TextDisplay);
    assert.match(components[0].content, /Edit count: Example/);
    assert.match(components[0].content, /```text/);
    assert.equal(components[1].type, ComponentType.ActionRow);
    assert.equal(components[1].components[0].label, "View page");
    assert.equal(components[1].components[0].emoji.name, "📊");
    assert.equal(components[1].components[0].url, "https://wiki.example/wiki/Special:EditCount/example");
});

test("EditCount support is detected from siteinfo and the API response is grouped by localized namespace", async () => {
    apiResponse = { query: { extensions: [{ name: "Editcount" }] } };
    assert.equal(await getEditCountExtensionStatus(wikiConfig, { refresh: true }), true);
    assert.equal(apiRequests.at(-1).searchParams.get("siprop"), "extensions");

    apiResponse = {
        query: {
            editcount: [{
                user: "Example",
                sum: 1500,
                stat: [{ ns: 0, count: 1200 }, { ns: 1, count: 300 }]
            }],
            namespaces: [
                { id: 0, name: "" },
                { id: 1, name: "Talk" }
            ]
        }
    };
    const counts = await getUserEditCounts(wikiConfig, "Example");
    assert.equal(apiRequests.at(-1).searchParams.get("list"), "editcount");
    assert.equal(apiRequests.at(-1).searchParams.get("ecuser"), "Example");
    assert.deepEqual(counts.edits.map(edit => [edit.namespace, edit.count]), [
        ["Main", 1200],
        ["Talk", 300]
    ]);
    assert.equal(counts.total, 1500);
});

test("legacy Editcount extension is detected and read from Special:Editcount", async () => {
    apiResponse = { query: { extensions: [{ name: "Editcount" }] } };
    assert.equal(await getEditCountExtensionStatus(wikiConfig, { refresh: true }), true);

    apiResponse = {
        query: {
            warnings: { query: { warnings: 'Unrecognized value for parameter "list": editcount' } },
            users: [{ name: "LaylaBot" }]
        }
    };
    specialPageHtml = "<table class=\"wikitable\" style=\"text-align: center;\">" +
        "<tr><th>Namespace</th><th>Edits</th><th>Percentage</th></tr>" +
        "<tr><td>(Main)</td><td>1,200</td><td>80%</td></tr>" +
        "<tr><td>User</td><td>300</td><td>20%</td></tr>" +
        "<tr><th>Total</th><td>1,500</td><td>100%</td></tr></table>";

    const counts = await getUserEditCounts(wikiConfig, "laylabot");
    const userLookup = apiRequests.find(request => request.searchParams.get("list") === "users");
    assert.equal(userLookup.searchParams.get("ususers"), "laylabot");
    assert.equal(apiRequests.at(-1).pathname, "/wiki/Special:Editcount/LaylaBot");
    assert.equal(counts.username, "LaylaBot");
    assert.deepEqual(counts.edits.map(edit => [edit.namespace, edit.count]), [
        ["Main", 1200],
        ["User", 300]
    ]);
    assert.equal(counts.total, 1500);

    specialPageHtml = "<form id='editcount'></form>";
    assert.equal(await getUserEditCounts(wikiConfig, "Missing"), null);
});
