const assert = require("node:assert/strict");
const test = require("node:test");

const wikiUtils = require("../functions/utils/index.js");
const originalFetch = wikiUtils.fetch;
const requests = [];
let fetchResponse = async url => {
    if (url.includes("api.php")) {
        return new Response(JSON.stringify({ query: { interwikimap: [] } }), {
            headers: { "content-type": "application/json" }
        });
    }
    return new Response("");
};
wikiUtils.fetch = async url => {
    const requestUrl = String(url);
    requests.push(requestUrl);
    return fetchResponse(requestUrl);
};

const { getPageData, resolveInterwikiPage } = require("../functions/page.js");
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

test("page lookups expose interwiki redirect targets from the MediaWiki API", async () => {
    requests.length = 0;
    fetchResponse = async () => new Response(JSON.stringify({
        query: {
            interwiki: [{
                title: "w:The finger",
                iw: "w",
                url: "https://en.wikipedia.org/wiki/The_finger"
            }]
        }
    }), { headers: { "content-type": "application/json" } });

    const page = await getPageData("The finger", mappedWiki("redirect-source"), { allowSearch: false });

    assert.equal(page.interwikiTarget, "w:The finger");
    assert.ok(requests[0].includes("iwurl=1"), requests[0]);
});

test("interwiki API discovery follows each wiki's advertised EditURI", async () => {
    const sourceWiki = mappedWiki("discovery-source");
    fetchResponse = async url => {
        if (url.includes("siprop=interwikimap")) {
            return new Response(JSON.stringify({ query: { interwikimap: [] } }), {
                headers: { "content-type": "application/json" }
            });
        }
        if (url.endsWith("/Special:Interwiki")) {
            return new Response('<table><tr class="mw-interwikitable-row"><td>w</td><td class="mw-interwikitable-url">https://destination.example/articles/$1</td></tr></table>');
        }
        if (url.includes("destination.example/articles/")) {
            return new Response('<link rel="EditURI" href="/custom/api.php?action=rsd">');
        }
        if (url.includes("destination.example/custom/api.php")) {
            return new Response(JSON.stringify({
                query: {
                    pageids: ["42"],
                    pages: {
                        42: {
                            pageid: 42,
                            title: "The finger",
                            extract: "A test page.",
                            thumbnail: { source: "https://destination.example/uploads/finger.jpg" }
                        }
                    }
                }
            }), { headers: { "content-type": "application/json" } });
        }
        return new Response("");
    };

    const resolved = await resolveInterwikiPage("w:The finger", sourceWiki);

    assert.ok(resolved, requests.join("\n"));
    assert.equal(resolved.wikiConfig.apiEndpoint, "https://destination.example/custom/api.php");
    assert.equal(resolved.pageName, "The finger");
    assert.ok(requests.some(url => url === "https://destination.example/articles/The_finger"));
    const page = await getPageData(resolved.pageName, resolved.wikiConfig);
    assert.equal(page.imageUrl, "https://destination.example/uploads/finger.jpg");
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
