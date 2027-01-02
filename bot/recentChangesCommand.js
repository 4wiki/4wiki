const {
    ChannelType,
    MessageFlags,
    PermissionFlagsBits,
    WebhookClient
} = require("discord.js");
const { hasAdminAccess } = require("./panel/shared.js");
const { validateWiki } = require("../functions/watchers/recentChangesApi.js");
const { getRecentChangesStore, safeErrorMessage } = require("../functions/watchers/recentChanges.js");

const DEFAULT_TYPES = ["edit", "new", "log", "categorize", "external"];
const ALLOWED_TYPES = new Set(DEFAULT_TYPES);
const MAX_SUBSCRIPTIONS_PER_GUILD = 25;

function readFilterOptions(options, current = null) {
    const filters = current
        ? { ...current, namespaces: current.namespaces ? [...current.namespaces] : null, users: current.users ? [...current.users] : null, types: [...(current.types || DEFAULT_TYPES)] }
        : { namespaces: null, users: null, types: [...DEFAULT_TYPES], ignoreBots: false, ignoreMinor: false };

    const namespacesRaw = options.getString("namespaces");
    if (namespacesRaw !== null) {
        if (namespacesRaw.trim().toLowerCase() === "all") {
            filters.namespaces = null;
        } else {
            const values = namespacesRaw.split(",").map(value => value.trim());
            const namespaces = values.map(Number);
            if (values.length > 50 || namespaces.some((value, index) =>
                !/^-?\d+$/.test(values[index]) || !Number.isInteger(value) || Math.abs(value) > 1000)) {
                throw new Error("Namespaces must be comma-separated namespace IDs, or `all`.");
            }
            filters.namespaces = [...new Set(namespaces)];
        }
    }

    const usersRaw = options.getString("users");
    if (usersRaw !== null) {
        if (usersRaw.trim().toLowerCase() === "all") {
            filters.users = null;
        } else {
            const users = usersRaw.split(",").map(value => value.trim()).filter(Boolean);
            if (users.length > 20 || users.some(user => user.length > 80)) {
                throw new Error("User filters can contain up to 20 names of 80 characters each.");
            }
            filters.users = [...new Set(users)];
        }
    }

    const typesRaw = options.getString("types");
    if (typesRaw !== null) {
        if (typesRaw.trim().toLowerCase() === "all") {
            filters.types = [...DEFAULT_TYPES];
        } else {
            const types = typesRaw.split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
            if (types.length === 0 || types.some(type => !ALLOWED_TYPES.has(type))) {
                throw new Error(`Change types can be ${DEFAULT_TYPES.join(", ")}, or \`all\`.`);
            }
            filters.types = [...new Set(types)];
        }
    }

    const ignoreBots = options.getBoolean("ignore-bots");
    if (ignoreBots !== null) filters.ignoreBots = ignoreBots;
    const ignoreMinor = options.getBoolean("ignore-minor");
    if (ignoreMinor !== null) filters.ignoreMinor = ignoreMinor;
    return filters;
}

function isTextChannel(channel) {
    return channel && [
        ChannelType.GuildText,
        ChannelType.GuildAnnouncement
    ].includes(channel.type);
}

async function resolveDestination(interaction, requestedChannel = null) {
    const channel = requestedChannel || interaction.channel;
    if (!isTextChannel(channel) || String(channel.guildId) !== String(interaction.guildId)) {
        throw new Error("Choose a text or announcement channel in this server.");
    }

    const botMember = interaction.guild.members.me || await interaction.guild.members.fetchMe();
    if (!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ManageWebhooks)) {
        throw new Error(`I need Manage Webhooks in <#${channel.id}>.`);
    }
    return channel;
}

async function createWebhook(channel) {
    return channel.createWebhook({
        name: "4wiki Recent Changes",
        reason: "Recent Changes notification subscription"
    });
}

async function deleteWebhook(id, token) {
    try {
        await new WebhookClient({ id, token }).delete("Recent Changes subscription updated");
        return true;
    } catch (error) {
        console.warn(`recentChanges: could not delete webhook ${id}:`, safeErrorMessage(error, token));
        return false;
    }
}

function subscriptionSummary(subscription) {
    const filters = subscription.filters || {};
    const clauses = [];
    if (Array.isArray(filters.namespaces) && filters.namespaces.length) {
        clauses.push(`namespaces ${filters.namespaces.join(", ")}`);
    }
    if (Array.isArray(filters.users) && filters.users.length) clauses.push(`users ${filters.users.join(", ")}`);
    if (Array.isArray(filters.types) && filters.types.length < DEFAULT_TYPES.length) {
        clauses.push(`types ${filters.types.join(", ")}`);
    }
    if (filters.ignoreBots) clauses.push("ignores bot edits when the API identifies them");
    if (filters.ignoreMinor) clauses.push("ignores minor edits");
    return `\`${subscription.id}\` **${subscription.wiki_name}** · <#${subscription.channel_id}> · ${subscription.format}${clauses.length ? ` · ${clauses.join("; ")}` : ""}`;
}

async function reply(interaction, content) {
    if (interaction.deferred || interaction.replied) {
        return interaction.editReply({ content, allowedMentions: { parse: [] } });
    }
    return interaction.reply({
        content,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] }
    });
}

async function handleRecentChangesCommand(interaction, {
    store = getRecentChangesStore(),
    validate = validateWiki
} = {}) {
    if (!interaction.inGuild?.() || !interaction.guild) {
        return reply(interaction, "Recent Changes subscriptions can only be managed in a server.");
    }
    if (!hasAdminAccess(interaction)) {
        return reply(interaction, "You need Manage Server permission to manage Recent Changes subscriptions.");
    }

    const subcommand = interaction.options.getSubcommand();
    const guildId = String(interaction.guildId);
    if (subcommand === "list") {
        const subscriptions = store.listSubscriptions(guildId);
        const lines = subscriptions.slice(0, 15).map(subscriptionSummary);
        if (subscriptions.length > lines.length) lines.push(`…and ${subscriptions.length - lines.length} more.`);
        return reply(interaction, lines.length
            ? `**Recent Changes subscriptions**\n${lines.join("\n")}`
            : "This server has no Recent Changes subscriptions.");
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
        if (subcommand === "add") {
            const input = interaction.options.getString("wiki", true);
            const wiki = await validate(input);
            if (store.listSubscriptions(guildId).some(subscription => subscription.api_endpoint === wiki.apiEndpoint)) {
                return reply(interaction, "This server already has a subscription for that wiki.");
            }
            if (store.listSubscriptions(guildId).length >= MAX_SUBSCRIPTIONS_PER_GUILD) {
                return reply(interaction, `A server can have up to ${MAX_SUBSCRIPTIONS_PER_GUILD} Recent Changes subscriptions.`);
            }

            const requestedChannel = interaction.options.getChannel("channel");
            const channel = await resolveDestination(interaction, requestedChannel);
            const format = interaction.options.getString("format") || "embed";
            const filters = readFilterOptions(interaction.options);
            const webhook = await createWebhook(channel);
            try {
                const id = store.addSubscription({
                    guild_id: guildId,
                    channel_id: channel.id,
                    webhook_id: webhook.id,
                    webhook_token: webhook.token,
                    api_endpoint: wiki.apiEndpoint,
                    base_url: wiki.baseUrl,
                    article_path: wiki.articlePath,
                    wiki_name: wiki.wikiName,
                    format,
                    filters
                }, wiki.baseline);
                return reply(interaction, `Added Recent Changes subscription \`${id}\` for **${wiki.wikiName}** in <#${channel.id}> (${format}).`);
            } catch (error) {
                await webhook.delete("Recent Changes subscription could not be saved").catch(() => {});
                throw error;
            }
        }

        const id = interaction.options.getInteger("id", true);
        const subscription = store.getSubscription(id, guildId);
        if (!subscription) return reply(interaction, "That subscription does not exist in this server.");

        if (subcommand === "remove") {
            if (!store.deleteSubscription(id, guildId)) {
                return reply(interaction, "The subscription could not be removed from storage.");
            }
            const deleted = await deleteWebhook(subscription.webhook_id, subscription.webhook_token);
            return reply(interaction, deleted
                ? `Removed Recent Changes subscription \`${id}\`.`
                : `Removed subscription \`${id}\`, but its Discord webhook could not be deleted. Remove it manually from <#${subscription.channel_id}>.`);
        }

        const patch = {};
        const format = interaction.options.getString("format");
        if (format !== null) {
            if (!["compact", "embed"].includes(format)) return reply(interaction, "Choose compact or embed format.");
            patch.format = format;
        }

        const filters = readFilterOptions(interaction.options, subscription.filters);
        if (["namespaces", "users", "types", "ignore-bots", "ignore-minor"].some(name =>
            interaction.options.getString(name) !== null || interaction.options.getBoolean(name) !== null)) {
            patch.filters = filters;
        }

        const requestedChannel = interaction.options.getChannel("channel");
        let replacementWebhook = null;
        if (requestedChannel) {
            const channel = await resolveDestination(interaction, requestedChannel);
            replacementWebhook = await createWebhook(channel);
            patch.channel_id = channel.id;
            patch.webhook_id = replacementWebhook.id;
            patch.webhook_token = replacementWebhook.token;
        }

        if (Object.keys(patch).length === 0) {
            return reply(interaction, "Choose at least one setting to change.");
        }

        try {
            if (!store.updateSubscription(id, guildId, patch)) {
                if (replacementWebhook) await replacementWebhook.delete("Recent Changes settings could not be saved").catch(() => {});
                return reply(interaction, "The subscription could not be updated.");
            }
        } catch (error) {
            if (replacementWebhook) await replacementWebhook.delete("Recent Changes settings could not be saved").catch(() => {});
            throw error;
        }

        if (replacementWebhook) {
            await deleteWebhook(subscription.webhook_id, subscription.webhook_token);
        }
        return reply(interaction, `Updated Recent Changes subscription \`${id}\`.`);
    } catch (error) {
        const knownMessage = error instanceof Error && (
            error.message.startsWith("Enter a valid wiki") ||
            error.message.startsWith("Wiki URLs") ||
            error.message.startsWith("That wiki URL") ||
            error.message.startsWith("Could not reach") ||
            error.message.startsWith("This installation") ||
            error.message.startsWith("MediaWiki API error") ||
            error.message.startsWith("MediaWiki returned") ||
            error.message.startsWith("The wiki did not return valid") ||
            error.message.startsWith("Unexpected MediaWiki response") ||
            error.message.startsWith("Namespaces") ||
            error.message.startsWith("User filters") ||
            error.message.startsWith("Change types") ||
            error.message.startsWith("Choose a text") ||
            error.message.startsWith("I need Manage Webhooks") ||
            error.message.startsWith("This server already")
        );
        if (knownMessage) return reply(interaction, error.message);
        console.error("recentChanges: subscription command failed:", safeErrorMessage(error));
        return reply(interaction, "The subscription could not be saved. Check the bot's permissions and try again.");
    }
}

module.exports = {
    DEFAULT_TYPES,
    MAX_SUBSCRIPTIONS_PER_GUILD,
    readFilterOptions,
    isTextChannel,
    resolveDestination,
    subscriptionSummary,
    handleRecentChangesCommand
};
