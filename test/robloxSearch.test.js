const assert = require("node:assert/strict");
const test = require("node:test");

// robloxGame captures fetch when it is required, so the fake has to be in
// place on the utils module first.
const utils = require("../functions/utils/index.js");
const calls = [];
let searchResults = [];
utils.fetch = async url => {
    const href = String(url);
    calls.push(href);
    const json = href.includes("/search-api/omni-search")
        ? { searchResults }
        : href.includes("/universes/v1/places/")
            ? { universeId: 456 }
            : href.includes("games.roblox.com/v1/games")
                ? {
                    data: [{
                        name: "Test Game",
                        description: "A test game",
                        creator: { id: 1, name: "Dev" },
                        rootPlaceId: 123,
                        canonicalUrlPath: "/games/123/Test-Game"
                    }]
                }
                : href.includes("develop.roblox.com")
                    ? { data: [{ id: 123, isRootPlace: true, name: "Test Game" }] }
                    : { data: [] };
    return { ok: true, status: 200, json: async () => json };
};

const { searchRobloxGame, searchRobloxGames, fetchRobloxGame } = require("../functions/robloxGame.js");

test("an unknown game name is searched on roblox and resolved to its card", async () => {
    calls.length = 0;
    searchResults = [{ contentGroupType: "Game", contents: [{ rootPlaceId: 123, name: "Test Game" }] }];

    const game = await fetchRobloxGame("my game");

    assert.equal(game.placeId, "123");
    assert.equal(game.universeId, "456");
    assert.equal(game.name, "Test Game");
    const searchUrl = calls[0];
    assert.match(searchUrl, /\/search-api\/omni-search\?/);
    assert.match(searchUrl, /searchQuery=my\+game/);
    assert.match(searchUrl, /pageType=games/);
    assert.match(searchUrl, /sessionId=[0-9a-f-]{36}/);
});

test("a name with no search result is reported back as typed", async () => {
    calls.length = 0;
    searchResults = [];

    const game = await fetchRobloxGame("nothing here");

    assert.deepEqual(game, { error: "not_found", query: "nothing here" });
    // nothing else is fetched once the search comes back empty.
    assert.equal(calls.length, 1);
});

test("a place id never goes through search", async () => {
    calls.length = 0;

    const game = await fetchRobloxGame("123");

    assert.equal(game.placeId, "123");
    assert.equal(calls.some(url => url.includes("/search-api/")), false);
});

test("search ignores non-game groups and empty input", async () => {
    calls.length = 0;
    searchResults = [
        { contentGroupType: "User", contents: [{ name: "someone" }] },
        { contentGroupType: "Game", contents: [{ rootPlaceId: 789 }] }
    ];

    assert.equal(await searchRobloxGame("someone"), "789");
    assert.equal(await searchRobloxGame("  "), null);
    assert.equal(calls.length, 1);
});

test("search results carry what autocomplete shows, de-duplicated by place", async () => {
    calls.length = 0;
    searchResults = [
        { contents: [{ rootPlaceId: 1, universeId: 10, name: "Alpha", creatorName: "Dev A", playerCount: 12 }] },
        { contents: [{ rootPlaceId: 2, name: "Beta" }] },
        { contents: [{ rootPlaceId: 1, name: "Alpha again" }] }
    ];

    const games = await searchRobloxGames("an autocomplete query");

    assert.deepEqual(games.map(game => game.placeId), ["1", "2"]);
    assert.deepEqual(games[0], {
        placeId: "1",
        universeId: "10",
        name: "Alpha",
        creatorName: "Dev A",
        playerCount: 12
    });
    assert.equal(games[1].creatorName, "");
    assert.equal(games[1].playerCount, 0);

    // the same query is answered from the short cache, not the api.
    await searchRobloxGames("an autocomplete query");
    assert.equal(calls.length, 1);
});
