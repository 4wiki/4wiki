const assert = require("node:assert/strict");
const test = require("node:test");
const { AuditLogEvent, ButtonStyle, MessageFlags } = require("discord.js");

const { buildIntroPayload, findInviterId } = require("../bot/introduction.js");

test("the welcome message goes to the inviter of this bot rather than the last bot added", async () => {
    const guild = {
        ownerId: "owner",
        client: { user: { id: "our-bot" } },
        async fetchAuditLogs({ type }) {
            assert.equal(type, AuditLogEvent.BotAdd);
            return { entries: [
                { targetId: "another-bot", executorId: "other-inviter" },
                { targetId: "our-bot", executorId: "actual-inviter" }
            ] };
        }
    };
    assert.equal(await findInviterId(guild), "actual-inviter");
});

test("the owner is the fallback when no matching audit entry is accessible", async () => {
    const guild = { ownerId: "owner", client: { user: { id: "our-bot" } } };
    assert.equal(await findInviterId({
        ...guild, fetchAuditLogs: async () => ({ entries: [{ targetId: "another-bot", executorId: "other-inviter" }] })
    }), "owner");
    assert.equal(await findInviterId({
        ...guild, fetchAuditLogs: async () => { throw new Error("Missing access"); }
    }), "owner");
});

test("the welcome card links setup and config-transfer docs, with a button to the docs site", () => {
    const appId = "123456789012345678";
    const commandId = "987654321012345678";
    const withCommand = buildIntroPayload("Wikiguy", appId, commandId);
    const withoutCommand = buildIntroPayload("Wikiguy", appId, null);
    const welcome = payload => payload.components[0].toJSON().components[0].content;
    const docsButton = payload => payload.components[1].toJSON().components[0];
    assert.equal(withCommand.flags, MessageFlags.IsComponentsV2);
    assert.ok(welcome(withCommand).includes(`</panel:${commandId}>`));
    assert.ok(welcome(withoutCommand).includes("`/panel`"));
    assert.doesNotMatch(welcome(withoutCommand), /<\/panel:/);
    assert.ok(welcome(withCommand).includes("run `/config export` there and import the code here"));
    assert.ok(welcome(withCommand).includes(
        "[export, import and reset](https://4wiki.gitbook.io/wiki/config/panel/config-transfer)"
    ));
    assert.equal(docsButton(withCommand).label, "Documentation");
    assert.equal(docsButton(withCommand).emoji.name, "📰");
    assert.equal(docsButton(withCommand).style, ButtonStyle.Link);
    assert.equal(docsButton(withCommand).url, "https://4wiki.github.io/docs");
    assert.ok(withCommand.components[2].toJSON().content.includes(`client_id=${appId}`));
});
