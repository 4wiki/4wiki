const assert = require("node:assert/strict");
const test = require("node:test");

const { getInteractionErrorContext, logInteractionError } = require("../bot/interactions.js");

test("interaction error context includes command inputs and operation details", () => {
    const interaction = {
        commandName: "parse",
        options: {
            getSubcommand: () => "page",
            getString: name => ({
                wiki: "test-wiki",
                page: "Main Page",
                section: "History"
            })[name] ?? null
        }
    };

    assert.deepEqual(getInteractionErrorContext(interaction, {
        operation: "fetching wiki page",
        apiEndpoint: "https://wiki.example/api.php"
    }), {
        command: "/parse",
        subcommand: "page",
        wiki: "test-wiki",
        page: "Main Page",
        section: "History",
        operation: "fetching wiki page",
        apiEndpoint: "https://wiki.example/api.php"
    });
});

test("interaction errors log context alongside the original error", () => {
    const originalError = new Error("request timed out");
    const logged = [];
    const originalConsoleError = console.error;
    console.error = (...args) => logged.push(args);

    try {
        logInteractionError({ commandName: "wiki", options: { getString: () => null } }, originalError, "wiki", {
            operation: "fetching wiki page",
            page: "Main Page"
        });
    } finally {
        console.error = originalConsoleError;
    }

    assert.equal(logged.length, 1);
    assert.match(logged[0][0], /"operation":"fetching wiki page"/);
    assert.match(logged[0][0], /"page":"Main Page"/);
    assert.equal(logged[0][1], originalError);
});
