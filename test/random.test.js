const assert = require("node:assert/strict");
const test = require("node:test");

const utils = require("../functions/utils/index.js");

const categories = (...names) => ({ query: { allcategories: names.map(name => ({ "*": name })) } });
const members = (...titles) => ({ query: { categorymembers: titles.map(title => ({ title, type: "page" })) } });

test("random wiki requests", async t => {
    // random.js captures fetch when loaded. Keep the stub local to this suite.
    const fetch = t.mock.method(utils, "fetch", async () => {
        const response = responses.shift();
        if (!response) throw new Error("Unexpected wiki request");
        return response instanceof Response ? response : Response.json(response);
    });
    const { getRandomPage, getRandomCategoryMember } = require("../functions/random.js");

    let responses = [];
    function fixture(name, ...fixtures) {
        responses = fixtures;
        fetch.mock.resetCalls();
        return { apiEndpoint: `https://${name}.example/api.php` };
    }

    function requests() {
        assert.equal(responses.length, 0, "every expected response should be used");
        return fetch.mock.calls.map(call => new URL(call.arguments[0]).searchParams);
    }

    await t.test("random pages send distinct filters for redirects, nonredirects, and either", async () => {
        const page = { query: { random: [{ title: "Test page" }] } };
        const wiki = fixture("random", page, page, page);
        assert.equal(await getRandomPage(wiki, { redirect: true }), "Test page");
        assert.equal(await getRandomPage(wiki, { redirect: false }), "Test page");
        assert.equal(await getRandomPage(wiki), "Test page");
        assert.deepEqual(requests().map(params => params.get("rnfilterredir")), ["redirects", "nonredirects", null]);
    });

    await t.test("category lookup follows both continuations and excludes subcategories", async t => {
        const wiki = fixture("paginated",
            { ...categories("Other"), continue: { continue: "-||", accontinue: "sea_creatures" } },
            categories("Sea Creatures"),
            {
                query: { categorymembers: [{ title: "First fish", type: "page" }, { title: "Localized:Child", type: "subcat" }] },
                continue: { cmcontinue: "second-page" }
            },
            {
                query: { categorymembers: [{ title: "Category:Child", type: "page" }, { title: "Second fish", type: "page" }] }
            }
        );
        // At 0.4 the second eligible member replaces the first; counting either
        // subcategory in the sample would prevent that replacement.
        const random = t.mock.method(Math, "random", () => 0.4);

        assert.equal(await getRandomCategoryMember(" category:sea_creatures ", wiki), "Second fish");
        assert.equal(random.mock.callCount(), 2);
        const [first, next, firstMembers, moreMembers] = requests();
        assert.equal(first.get("list"), "allcategories");
        assert.equal(next.get("accontinue"), "sea_creatures");
        assert.equal(next.get("continue"), "-||");
        assert.equal(firstMembers.get("cmtitle"), "Category:Sea_Creatures");
        assert.equal(firstMembers.has("cmcontinue"), false);
        assert.equal(moreMembers.get("cmcontinue"), "second-page");
        assert.equal(moreMembers.get("cmtitle"), "Category:Sea_Creatures");
    });

    await t.test("an exact spelling wins and ambiguous spellings never fetch members", async t => {
        const wiki = fixture("case", categories("Sea Life", "Sea LIFE"), members("Exact result"));
        t.mock.method(Math, "random", () => 0);
        assert.equal(await getRandomCategoryMember("Sea LIFE", wiki), "Exact result");
        assert.equal(await getRandomCategoryMember("SEA LIFE", wiki), null);
        assert.deepEqual(requests().map(params => [params.get("list"), params.get("cmtitle")]), [
            ["allcategories", null],
            ["categorymembers", "Category:Sea_LIFE"]
        ]);
    });

    await t.test("a blank category makes no request and a category with no eligible page returns null", async () => {
        const wiki = fixture("empty", categories("Empty"), members("Category:Child"));
        assert.equal(await getRandomCategoryMember("Category: ", wiki), null);
        assert.equal(fetch.mock.callCount(), 0);
        assert.equal(await getRandomCategoryMember("Empty", wiki), null);
        assert.deepEqual(requests().map(params => params.get("list")), ["allcategories", "categorymembers"]);
    });

    await t.test("a failed continuation does not return a sample from a partial scan", async t => {
        const wiki = fixture("failed-continuation", categories("Fish"),
            { ...members("First fish"), continue: { cmcontinue: "more" } },
            new Response(null, { status: 404 })
        );
        t.mock.method(Math, "random", () => 0);
        assert.equal(await getRandomCategoryMember("Fish", wiki), null);
        assert.equal(requests().at(-1).get("cmcontinue"), "more");
    });

    await t.test("category member scans stop at a bounded page count", async () => {
        const pages = Array.from({ length: 5 }, (_, index) => ({
            ...members(`Fish ${index + 1}`),
            continue: { cmcontinue: `page-${index + 1}` }
        }));
        const wiki = fixture("bounded-members", categories("Fish"), ...pages);
        t.mock.method(Math, "random", () => 0);
        assert.equal(await getRandomCategoryMember("Fish", wiki), "Fish 5");
        const memberRequests = requests().filter(params => params.get("list") === "categorymembers");
        assert.equal(memberRequests.length, 5);
        assert.ok(fetch.mock.calls.every(call => call.arguments[1].signal instanceof AbortSignal));
    });

    await t.test("a repeated category continuation token stops the scan", async () => {
        const wiki = fixture("repeated-member-token",
            categories("Loop"),
            { ...members("First fish"), continue: { cmcontinue: "repeat" } },
            { ...members("Second fish"), continue: { cmcontinue: "repeat" } }
        );
        t.mock.method(Math, "random", () => 0);
        assert.equal(await getRandomCategoryMember("Loop", wiki), null);
        assert.deepEqual(requests().map(params => params.get("list")), [
            "allcategories",
            "categorymembers",
            "categorymembers"
        ]);
    });
});
