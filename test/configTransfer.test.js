const assert = require("node:assert/strict");
const test = require("node:test");

const { sanitizeConfig, mergeImportedWikiConfig } = require("../functions/configTransfer.js");

test("configuration sanitizing preserves explicit appearance and feature resets", () => {
    assert.deepEqual(sanitizeConfig({
        containerColor: 0,
        pfp: "",
        banner: "",
        features: { voiceMessages: false, inlineText: true, uploads: "true" },
        excludeImplicitGroups: false,
        hiddenGroups: [],
        interwikiRoles: [],
        ignoredSetting: true
    }), {
        containerColor: 0,
        pfp: "",
        banner: "",
        features: { voiceMessages: false, inlineText: true },
        excludeImplicitGroups: false,
        hiddenGroups: [],
        interwikiRoles: []
    });
    assert.deepEqual(sanitizeConfig({ containerColor: null }), { containerColor: null });
    assert.deepEqual(sanitizeConfig({ containerColor: 0x1000000 }), {});
});

test("configuration sanitizing preserves role IDs as strings and rejects invalid lists", () => {
    const roles = ["123456789012345678", "123456789012345679"];
    assert.deepEqual(sanitizeConfig({ interwikiRoles: [...roles, roles[0]] }).interwikiRoles, roles);
    assert.throws(() => sanitizeConfig({ interwikiRoles: roles[0] }), /must be a list/);
    assert.throws(() => sanitizeConfig({ interwikiRoles: [roles[0], Number(roles[1])] }), /invalid ID/);
    assert.throws(() => sanitizeConfig({ interwikiRoles: ["12345"] }), /invalid ID/);
});

test("watcher config accepts timer bounds and ignores out of range intervals", () => {
    const maxTimerMs = 2 ** 31 - 1;
    assert.deepEqual(sanitizeConfig({
        deletionCheckIntervalMs: 60000,
        talkCheckIntervalMs: maxTimerMs,
        talkWikis: ["doors", "doors", "invalid wiki!", 123]
    }), {
        deletionCheckIntervalMs: 60000,
        talkCheckIntervalMs: maxTimerMs,
        talkWikis: ["doors"]
    });
    assert.deepEqual(sanitizeConfig({ deletionCheckIntervalMs: 59999, talkCheckIntervalMs: maxTimerMs + 1 }), {});
});

test("imported custom wikis are added to an existing enabled wiki list", () => {
    const merged = mergeImportedWikiConfig(
        { wikis: ["untitled-tag-game"] },
        {
            customWikis: { "math-wiki": { name: "Math Wiki" } },
            defaultWiki: "math-wiki"
        }
    );

    assert.deepEqual(merged.wikis, ["untitled-tag-game", "math-wiki"]);
    assert.equal(merged.defaultWiki, "math-wiki");
});

test("imported wiki selections merge with existing selections", () => {
    const merged = mergeImportedWikiConfig(
        { wikis: ["untitled-tag-game"] },
        { wikis: ["math-wiki"], defaultWiki: "math-wiki" }
    );

    assert.deepEqual(merged.wikis, ["untitled-tag-game", "math-wiki"]);
});

test("wiki imports keep implicit all-wikis behavior when no list is saved", () => {
    const imported = { customWikis: { "math-wiki": { name: "Math Wiki" } } };
    assert.equal(mergeImportedWikiConfig({}, imported), imported);
});
