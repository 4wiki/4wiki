const fs = require("fs");
const path = require("path");
const { ActionRowBuilder, AuditLogEvent, ButtonBuilder, ButtonStyle, MessageFlags, TextDisplayBuilder } = require("discord.js");
const { getBotName } = require("./name.js");
const { newContainer } = require("../functions/container.js");

const CONFIG_TRANSFER_DOCS_URL = "https://4wiki.gitbook.io/wiki/config/panel/config-transfer";

// remember which dm was sent to which user, so the message can be edited
// instead of sent again.
const STATE_PATH = path.join(__dirname, "..", "data", "intro-messages.json");

let lastKnownState = {};

function loadState() {
    try {
        const parsed = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
        lastKnownState = parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
        // keep the last readable snapshot; an empty state would drop records.
        if (error.code !== "ENOENT") {
            console.warn("introduction: could not read state, keeping the last snapshot:", error.message);
        }
    }
    return lastKnownState;
}

function saveState(record) {
    const tempPath = `${STATE_PATH}.tmp`;
    try {
        fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
        // merge into the latest file so a concurrent welcome send isn't lost.
        const current = loadState();
        Object.assign(current, record);
        // write the merged snapshot aside first: a failed write leaves the
        // live file (and its message ids) readable after a restart.
        fs.writeFileSync(tempPath, `${JSON.stringify(current, null, 2)}\n`);
        fs.renameSync(tempPath, STATE_PATH);
    } catch (error) {
        try {
            fs.rmSync(tempPath, { force: true });
        } catch {}
        console.warn("introduction: could not save state:", error.message);
    }
}

// one welcome at a time per inviter, so overlapping joins can't duplicate DMs.
const pendingSends = new Map();

function withUserLock(userId, task) {
    const previous = pendingSends.get(userId) || Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    pendingSends.set(userId, next);
    next.finally(() => {
        if (pendingSends.get(userId) === next) pendingSends.delete(userId);
    }).catch(() => {});
    return next;
}

async function findInviterId(guild) {
    try {
        const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 5 });
        const entry = logs.entries.find(item => item.targetId === guild.client?.user?.id);
        if (entry?.executorId) return entry.executorId;
    } catch {
        // no View Audit Log permission: fall back to the owner.
    }
    return guild.ownerId;
}

function buildIntroPayload(botName, applicationId, adminCommandId, guildId = null) {
    const container = newContainer(guildId);
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent([
            "## Getting started ^_^",
            `Thanks for using ${botName}! I can embed wiki pages from \`[[Page]]\` or \`{{Template}}\` links and Roblox games from \`[[game:...]]\`, search wikis, show speedrun leaderboards, user profiles and more.`,
            adminCommandId
                ? `Get started using the bot by setting up </panel:${adminCommandId}> now.`
                : "Get started using the bot by setting up `/panel` now.",
            `To use another server's config, run \`/config export\` there and import the code here. See [export, import and reset](${CONFIG_TRANSFER_DOCS_URL}) for details.`
        ].join("\n\n"))
    );

    const docsRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setLabel("Documentation")
            .setEmoji("📰")
            .setStyle(ButtonStyle.Link)
            .setURL("https://4wiki.github.io/docs")
    );

    const note = new TextDisplayBuilder().setContent(
        `-# Note: You are receiving this message because you authorized [${botName}](<https://discord.com/oauth2/authorize?client_id=${applicationId}>) to your profile or a server you manage.`
    );

    return { components: [container, docsRow, note], flags: MessageFlags.IsComponentsV2 };
}

// sends (or refreshes) the welcome dm to whoever added the bot.
async function sendIntroMessage(client, guild, adminCommandId = null) {
    const inviterId = await findInviterId(guild);
    if (!inviterId) return null;
    return withUserLock(inviterId, () => deliverIntro(client, inviterId, adminCommandId, guild.id));
}

async function deliverIntro(client, inviterId, adminCommandId, guildId = null) {
    const user = await client.users.fetch(inviterId).catch(() => null);
    if (!user) return null;

    let dm;
    try {
        dm = await user.createDM();
    } catch {
        // dms closed or blocked: leave it.
        return null;
    }

    const payload = buildIntroPayload(getBotName(), client.user?.id, adminCommandId, guildId);
    const state = loadState();
    const previous = state[inviterId];

    if (previous?.messageId && previous.channelId === dm.id) {
        try {
            const message = await dm.messages.fetch(previous.messageId);
            await message.edit(payload);
            return message;
        } catch {
            // gone or unreadable: fall through and send a new one.
        }
    }

    try {
        const message = await dm.send(payload);
        saveState({ [inviterId]: { channelId: dm.id, messageId: message.id } });
        return message;
    } catch {
        // dms blocked: leave it.
        return null;
    }
}

module.exports = { sendIntroMessage, buildIntroPayload, findInviterId };
