const assert = require("node:assert/strict");
const test = require("node:test");

const { getInteractionErrorContext, logInteractionError, sendMessageReply } = require("../bot/interactions.js");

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

test("message replies fall back to a channel post when Discord denies message references", async () => {
    const sent = [];
    const missingPermissions = Object.assign(new Error("Missing Permissions"), { code: 50013 });
    const message = {
        async reply() {
            throw missingPermissions;
        },
        channel: {
            async send(payload) {
                sent.push(payload);
                return { id: "channel-message" };
            }
        }
    };
    const originalConsoleWarn = console.warn;
    console.warn = () => {};

    try {
        const payload = { content: "Page card" };
        const result = await sendMessageReply(message, payload);
        assert.deepEqual(sent, [payload]);
        assert.equal(result.id, "channel-message");
    } finally {
        console.warn = originalConsoleWarn;
    }
});

test("message replies only fall back for Discord missing-permissions errors", async () => {
    const originalError = Object.assign(new Error("Unknown Message"), { code: 10008 });
    let channelSendCalled = false;
    const message = {
        async reply() {
            throw originalError;
        },
        channel: {
            async send() {
                channelSendCalled = true;
            }
        }
    };

    await assert.rejects(sendMessageReply(message, {}), error => error === originalError);
    assert.equal(channelSendCalled, false);
});
