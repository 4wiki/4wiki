const assert = require("node:assert/strict");
const test = require("node:test");

const { buildPageEmbed, getPageImageData, getRedirectFragment, getPageEditUrl } = require("../functions/page.js");

const WIKI = {
    name: "Fischipedia",
    baseUrl: "https://fischipedia.org",
    articlePath: "https://fischipedia.org/wiki/"
};

function textContents(node, found = []) {
    if (!node || typeof node !== "object") return found;
    if (Array.isArray(node)) {
        for (const item of node) textContents(item, found);
        return found;
    }
    if (node.type === 10) found.push(node.content);
    for (const value of Object.values(node)) textContents(value, found);
    return found;
}

function buttons(node, found = []) {
    if (!node || typeof node !== "object") return found;
    if (Array.isArray(node)) {
        for (const item of node) buttons(item, found);
        return found;
    }
    if (node.type === 2) found.push(node);
    for (const value of Object.values(node)) buttons(value, found);
    return found;
}

test("page embeds show the content without a wiki source line", () => {
    const embed = buildPageEmbed("Fisch", "## Fisch\nA fish.", null, WIKI);
    assert.deepEqual(textContents(embed.toJSON()), ["## Fisch\nA fish."]);
});

test("video page images leave the thumbnail to the extracted video frame", () => {
    const posterUrl = "https://uploads.example/thumb/a/ab/Short.webm/320px-Short.webm.jpg";
    const imageData = getPageImageData(posterUrl);

    assert.equal(imageData.imageUrl, null);
    assert.equal(imageData.videoUrl, "https://uploads.example/a/ab/Short.webm");
});

test("section embeds link to the page and its section separately", () => {
    const embed = buildPageEmbed("Totems § Northstar Borealis Totem", "## Northstar Borealis Totem\nDetails.", null, WIKI);
    const [pageButton, sectionButton] = buttons(embed.toJSON());

    assert.equal(pageButton.label, "Totems");
    assert.match(pageButton.url, /\/wiki\/Totems\?/);
    assert.doesNotMatch(pageButton.url, /#Northstar/);
    assert.equal(sectionButton.label, "§ Northstar Borealis Totem");
    assert.match(sectionButton.url, /\/wiki\/Totems\?.*#Northstar_Borealis_Totem$/);
});

test("missing regular pages link to an edit URL with the shared source tag", () => {
    const url = new URL(getPageEditUrl("Example page#Section", WIKI));

    assert.equal(url.pathname, "/wiki/Example_page");
    assert.equal(url.search, "?action=edit&utm_source=4wiki");
    assert.equal(url.searchParams.get("action"), "edit");
    assert.equal(url.searchParams.get("utm_source"), "4wiki");
    assert.equal(url.hash, "");
});

test("missing Special pages do not get an edit URL", () => {
    assert.equal(getPageEditUrl("special:Random"), null);
    assert.equal(getPageEditUrl("Special:Missing#section", WIKI), null);
});

test("page links use the bucket emoji when the page contains Bucket:", () => {
    const embed = buildPageEmbed("Rod", "## Rod\nBucket: [[Bucket:Basic]]", null, { ...WIKI, emoji: "🌊" });
    const [pageButton] = buttons(embed.toJSON());

    assert.deepEqual(pageButton.emoji, { id: "1586318493509484627" });
});

test("redirect metadata preserves a target section fragment", () => {
    assert.equal(getRedirectFragment({
        query: {
            redirects: [
                { from: "Northstar Borealis Totem", to: "Totems", tofragment: "Northstar Borealis Totem" }
            ]
        }
    }), "Northstar Borealis Totem");
    assert.equal(getRedirectFragment({ query: { redirects: [{ from: "Alias", to: "Page" }] } }), null);
});
