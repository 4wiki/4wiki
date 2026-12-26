const assert = require("node:assert/strict");
const test = require("node:test");
const { ComponentType } = require("discord.js");
const wikiUtils = require("../functions/utils/index.js");
const originalFetch = wikiUtils.fetch;
let apiResponse;
const apiRequests = [];
wikiUtils.fetch = async url => {
    apiRequests.push(new URL(url));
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
    const components = buildEditCountContainer(result, {
        articlePath: wikiConfig.articlePath
    }).toJSON().components;
    assert.equal(components[0].type, ComponentType.TextDisplay);
    assert.match(components[0].content, /```text/);
    assert.equal(components[1].type, ComponentType.ActionRow);
    assert.equal(components[1].components[0].label, "View page");
    assert.equal(components[1].components[0].url, "https://wiki.example/wiki/Special:EditCount/Example");
});

test("EditCountNeue support is detected from siteinfo and the API response is grouped by localized namespace", async () => {
    apiResponse = { query: { extensions: [{ name: "EditCountNeue" }] } };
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
