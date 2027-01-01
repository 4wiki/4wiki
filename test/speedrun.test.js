const assert = require("node:assert/strict");
const test = require("node:test");

const {
    SR_CATEGORY_IDS,
    SR_DEFAULTS,
    SR_FILTER_CHOICES,
    SR_VARIABLES,
    getSrLeaderboardOptions
} = require("../integrations/speedrun/speedrun.js");

test("full-game Superstar Racers requests always use the only accepted version", () => {
    for (const version of [undefined, "v10", "v12", "v13"]) {
        const options = getSrLeaderboardOptions("full_game", version, "ignored-level");

        assert.equal(options.categoryId, SR_CATEGORY_IDS.ALL_MAPS);
        assert.equal(options.levelId, null);
        assert.equal(options.variables[SR_VARIABLES.VERSIONS], SR_DEFAULTS.VERSION_V13);
        assert.equal(options.variables[SR_VARIABLES.EVENTS], SR_DEFAULTS.EVENTS);
    }
});

test("individual-map Superstar Racers uses the matching level category without a version variable", () => {
    const cases = [
        ["v10", SR_CATEGORY_IDS.INDIVIDUAL_LEVELS_V10],
        ["v12", SR_CATEGORY_IDS.INDIVIDUAL_LEVELS_V12],
        ["v13", SR_CATEGORY_IDS.INDIVIDUAL_LEVELS_V13]
    ];

    for (const [version, categoryId] of cases) {
        const options = getSrLeaderboardOptions("individual_map", version, "wkkp8rvw", "q75rpkv1");

        assert.equal(options.categoryId, categoryId);
        assert.equal(options.levelId, "wkkp8rvw");
        assert.deepEqual(options.variables, { [SR_VARIABLES.EVENTS]: "q75rpkv1" });
    }
});

test("unsupported full-game lobby filter is not offered", () => {
    assert.deepEqual(SR_FILTER_CHOICES.map(choice => choice.value), ["full_game", "individual_map"]);
});
