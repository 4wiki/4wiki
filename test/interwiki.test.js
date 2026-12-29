const assert = require("node:assert/strict");
const test = require("node:test");

const wikiUtils = require("../functions/utils/index.js");
const originalFetch = wikiUtils.fetch;
const requests = [];
wikiUtils.fetch = async url => {
    const requestUrl = String(url);
    requests.push(requestUrl);
    if (requestUrl.includes("api.php")) {
        return new Response(JSON.stringify({ query: { interwikimap: [] } }), {
            headers: { "content-type": "application/json" }
        });
    }
    return new Response("");
};

const { resolveInterwikiPage } = require("../functions/page.js");
const { getInteractionWikiKey } = require("../bot/interactions.js");
const { getSavedState, setSavedState, reloadIfChanged } = require("../functions/config/store.js");

reloadIfChanged();
const previousState = structuredClone(getSavedState());
const guildId = "987654321098765432";
const mappedWiki = key => ({
    name: key,
    baseUrl: `https://${key}.example`,
    apiEndpoint: `https://${key}.example/w/api.php`,
    articlePath: `https://${key}.example/wiki/`,
    prefix: key
});

test("interwiki map lookup uses only the configured wiki", async () => {
    const sourceWiki = mappedWiki("server-default");
    const resolved = await resolveInterwikiPage("sewh:Example", sourceWiki);

    assert.equal(resolved, null);
    assert.ok(requests.length > 0);
    assert.ok(requests.every(url => url.startsWith(sourceWiki.baseUrl)), requests.join("\n"));
});

test("channel and category wiki-map entries override the server default", () => {
    setSavedState({
        ...previousState,
        [guildId]: {
            defaultWiki: "server-default",
            wikis: ["server-default", "channel-wiki", "category-wiki"],
            customWikis: {
                "server-default": mappedWiki("server-default"),
                "channel-wiki": mappedWiki("channel-wiki"),
                "category-wiki": mappedWiki("category-wiki")
            },
            wikiMap: {
                "111111111111111111": "channel-wiki",
                "222222222222222222": "category-wiki"
            }
        }
    });

    const interaction = {
        guildId,
        channelId: "111111111111111111",
        channel: { parentId: "222222222222222222" },
        options: { getString: () => null }
    };

    assert.equal(getInteractionWikiKey(interaction), "channel-wiki");
    assert.equal(getInteractionWikiKey({ ...interaction, channelId: "333333333333333333" }), "category-wiki");
    assert.equal(getInteractionWikiKey({
        ...interaction,
        channelId: "333333333333333333",
        channel: { parentId: null }
    }), "server-default");
});

test.after(() => {
    wikiUtils.fetch = originalFetch;
    setSavedState(previousState);
});
