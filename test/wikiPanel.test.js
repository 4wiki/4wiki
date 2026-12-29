const assert = require("node:assert/strict");
const test = require("node:test");

const {
    ADD_WIKI_PREFILL,
    ADD_WIKI_TEMPLATE,
    formatLooseJson,
    parseJsonFragment,
    resolveUrlInput,
    resolveWikiUrls
} = require("../bot/panel/parsers.js");

test("the add wiki prefill shows URLs without http:// or https://", () => {
    assert.doesNotMatch(ADD_WIKI_PREFILL, /https?:\/\//i);
    assert.doesNotMatch(ADD_WIKI_TEMPLATE["example-wiki"].baseUrl, /https?:\/\//i);
});

test("loose json formatting strips both schemes from URL fields, in any case", () => {
    const text = formatLooseJson({
        baseUrl: "https://example.com",
        apiEndpoint: "http://example.com/w/api.php",
        articlePath: "HTTPS://example.com/wiki/",
        name: "https://not-a-url.example"
    });
    assert.match(text, /baseUrl: example\.com/);
    assert.match(text, /apiEndpoint: example\.com\/w\/api\.php/);
    assert.match(text, /articlePath: example\.com\/wiki\//);
    // other values are left alone.
    assert.match(text, /name: https:\/\/not-a-url\.example/);
});

test("parsing restores https:// by default, and can leave the scheme to the caller", () => {
    assert.equal(parseJsonFragment("baseUrl: example.com").value.baseUrl, "https://example.com");
    assert.equal(parseJsonFragment("baseUrl: example.com", { restoreSchemes: false }).value.baseUrl, "example.com");
    // an explicit scheme is never rewritten.
    assert.equal(parseJsonFragment("baseUrl: http://example.com", { restoreSchemes: false }).value.baseUrl, "http://example.com");
});

test("wiki names containing spaces are quoted automatically when parsing the wiki JSON", () => {
    const parsed = parseJsonFragment(`My Custom Wiki: {
        name: Example Wiki,
        baseUrl: example.com,
        prefix: custom
    }`, { restoreSchemes: false });

    assert.equal(parsed.error, undefined);
    assert.equal(parsed.value["My Custom Wiki"].name, "Example Wiki");
    assert.equal(parsed.value["My Custom Wiki"].baseUrl, "example.com");
});

test("a missing scheme defaults to https but keeps an existing wiki's scheme", () => {
    assert.equal(resolveUrlInput("example.com"), "https://example.com");
    assert.equal(resolveUrlInput("example.com", "http://old.example"), "http://example.com");
    assert.equal(resolveUrlInput("example.com", "https://old.example"), "https://example.com");
    // a typed scheme wins over the existing one.
    assert.equal(resolveUrlInput("https://example.com", "http://old.example"), "https://example.com");
    assert.equal(resolveUrlInput("http://example.com", "https://old.example"), "http://example.com");
    // protocol-relative input is accepted too.
    assert.equal(resolveUrlInput("//example.com/w/api.php"), "https://example.com/w/api.php");
    assert.equal(resolveUrlInput(""), "");
});

test("a new wiki without a scheme gets https for every URL field", () => {
    const urls = resolveWikiUrls({
        baseUrl: "example.com",
        apiEndpoint: "example.com/w/api.php",
        articlePath: "example.com/wiki/"
    }, undefined);
    assert.deepEqual(urls, {
        baseUrl: "https://example.com",
        baseChanged: true,
        apiEndpoint: "https://example.com/w/api.php",
        articlePath: "https://example.com/wiki/"
    });
});

test("re-saving the stripped prefill keeps an existing http wiki as it was", () => {
    const existing = {
        baseUrl: "http://example.com",
        apiEndpoint: "http://example.com/w/api.php",
        articlePath: "http://example.com/index.php?title="
    };
    const shown = parseJsonFragment(formatLooseJson({ "Example Wiki": { baseUrl: existing.baseUrl } }), { restoreSchemes: false });
    const urls = resolveWikiUrls(shown.value["Example Wiki"], existing);
    assert.equal(urls.baseUrl, existing.baseUrl);
    assert.equal(urls.baseChanged, false);
    assert.equal(urls.apiEndpoint, existing.apiEndpoint);
    assert.equal(urls.articlePath, existing.articlePath);
});

test("an existing wiki's endpoints and spelling survive the prefill round trip", () => {
    const existing = {
        baseUrl: "https://example.com/",
        apiEndpoint: "https://example.com/w/api.php",
        articlePath: "https://example.com/index.php?title="
    };
    const shown = parseJsonFragment(formatLooseJson({ "Example Wiki": { baseUrl: existing.baseUrl } }), { restoreSchemes: false });
    const urls = resolveWikiUrls(shown.value["Example Wiki"], existing);
    assert.equal(urls.baseUrl, existing.baseUrl);
    assert.equal(urls.baseChanged, false);
    assert.equal(urls.apiEndpoint, existing.apiEndpoint);
    assert.equal(urls.articlePath, existing.articlePath);
});

test("a scheme-less saved wiki is upgraded to https without losing its endpoints", () => {
    const urls = resolveWikiUrls({ baseUrl: "example.com" }, {
        baseUrl: "example.com",
        apiEndpoint: "example.com/w/api.php",
        articlePath: "example.com/wiki/"
    });
    assert.equal(urls.baseUrl, "https://example.com");
    assert.equal(urls.baseChanged, false);
    assert.equal(urls.apiEndpoint, "https://example.com/w/api.php");
    assert.equal(urls.articlePath, "https://example.com/wiki/");
});

test("an explicit scheme change is honoured and re-resolves the endpoints", () => {
    const urls = resolveWikiUrls({ baseUrl: "https://example.com" }, {
        baseUrl: "http://example.com",
        apiEndpoint: "http://example.com/w/api.php",
        articlePath: "http://example.com/wiki/"
    });
    assert.equal(urls.baseUrl, "https://example.com");
    assert.equal(urls.baseChanged, true);
    assert.equal(urls.apiEndpoint, "");
    assert.equal(urls.articlePath, "");
});

test("scheme-less endpoint input keeps the existing wiki's scheme", () => {
    const urls = resolveWikiUrls({
        baseUrl: "example.com",
        apiEndpoint: "example.com/api.php",
        articlePath: "example.com/index.php?title="
    }, {
        baseUrl: "http://example.com",
        apiEndpoint: "http://example.com/w/api.php",
        articlePath: "http://example.com/wiki/"
    });
    assert.equal(urls.baseUrl, "http://example.com");
    assert.equal(urls.baseChanged, false);
    assert.equal(urls.apiEndpoint, "http://example.com/api.php");
    assert.equal(urls.articlePath, "http://example.com/index.php?title=");
});
