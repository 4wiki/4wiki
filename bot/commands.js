const { WIKIS, COSMETIC, UPLOAD } = require("../config.js");
const { LabelBuilder } = require("discord.js");
const { registerPanelModal } = require("./panel/registry.js");
const { checkboxGroup, MAX_CHECKBOX_OPTIONS } = require("./panel/fields.js");
const { getEnabledWikiKeys, getServerWikis, getServerCommandEnabled, isSpeedrunGameEnabled, getServerFeature, isServerConfigured, getDefaultWikiKey } = require("../functions/serverConfig.js");
const { uploadCommand } = require("../exclusive/doorswiki/uploadfile.js");
const { hasContributionScores } = require("../functions/contribs.js");
const { getEditCountExtensionStatus } = require("../functions/editCountNeue.js");
const { SB64_CATEGORIES, SB64_CHARACTER_CHOICES, SR_FILTER_CHOICES, SR_VERSION_CHOICES, SR_LEVELS, SR_EVENTS_CHOICES, ABJ_CATEGORIES, UTG_CATEGORIES, UTG_FIRST_TO_THE_TOKEN_SUBCATEGORIES, UFG_CATEGORIES } = require("../integrations/speedrun/speedrun.js");

const wikiChoices = Object.entries(WIKIS).map(([key, wiki]) => ({
    name: wiki.name,
    value: key
}));
const wikiOption = (required = true) => ({
    name: 'wiki',
    description: 'The wiki to search in',
    type: 3,
    required,
    choices: wikiChoices
});
const ephemeralOption = {
    name: 'ephemeral',
    description: 'Only show the response to you',
    type: 5,
    required: false
};

const commands = [
    {
        name: 'speedrun',
        description: 'View speedrun leaderboards. Made for specific Roblox servers.',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            {
                name: 'sb64',
                description: 'SUPER BLOX 64\'s speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'category',
                        description: 'The category to view',
                        type: 3, // string
                        required: true,
                        choices: SB64_CATEGORIES
                    },
                    {
                        name: 'character',
                        description: 'Filter by character',
                        type: 3, // string
                        required: false,
                        choices: SB64_CHARACTER_CHOICES
                    },
                    {
                        name: 'glitches',
                        description: 'Filter by glitch category',
                        type: 5, // boolean
                        required: false
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'sr',
                description: 'Superstar Racers\' speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'filter',
                        description: 'The filter to apply',
                        type: 3, // string
                        required: true,
                        choices: SR_FILTER_CHOICES
                    },
                    {
                        name: 'version',
                        description: 'Only applies to Individual map; full-game runs use Version 13',
                        type: 3, // string
                        required: false,
                        choices: SR_VERSION_CHOICES
                    },
                    {
                        name: 'level',
                        description: 'The level to view (only works with Individual map filter)',
                        type: 3, // string
                        required: false,
                        choices: SR_LEVELS
                    },
                    {
                        name: 'events',
                        description: 'Filter by events',
                        type: 3, // string
                        required: false,
                        choices: SR_EVENTS_CHOICES
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'abj',
                description: 'A Block\'s Journey\'s speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'category',
                        description: 'The category to view',
                        type: 3, // string
                        required: true,
                        choices: ABJ_CATEGORIES
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'utg',
                description: 'untitled tag game\'s speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'category',
                        description: 'The category to view',
                        type: 3, // string
                        required: true,
                        choices: UTG_CATEGORIES
                    },
                    {
                        name: 'subcategory',
                        description: 'The subcategory to view (if applicable)',
                        type: 3, // string
                        required: false,
                        choices: UTG_FIRST_TO_THE_TOKEN_SUBCATEGORIES
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'ufg',
                description: 'untitled farming game\'s speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'category',
                        description: 'The category to view',
                        type: 3, // string
                        required: true,
                        choices: UFG_CATEGORIES
                    },
                    ephemeralOption
                ]
            }
        ]
    },
    {
        name: 'contribs',
        description: 'View wiki contribution scores',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(true),
            {
                name: 'category',
                description: 'The time period to view contribution scores for',
                type: 3, // string
                required: false,
                choices: [
                    { name: 'Last 7 days', value: '7' },
                    { name: 'Last 30 days', value: '30' },
                    { name: 'All time', value: '0' }
                ]
            },
            ephemeralOption
        ]
    },
    {
        name: 'wiki',
        description: 'Get a link to a wiki',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(true),
            ephemeralOption
        ]
    },
    {
        name: 'game',
        description: 'View details about a Roblox game',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            {
                name: 'game',
                description: 'A Roblox game name, link, place ID or shortcut',
                type: 3, // string
                required: true,
                autocomplete: true
            }
        ]
    },
    {
        name: 'parse',
        description: 'Search for a page or file on a wiki',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            {
                name: 'page',
                description: 'Search for a wiki page',
                type: 1, // subcommand
                options: [
                    wikiOption(true),
                    {
                        name: 'page',
                        description: 'The page to search for',
                        type: 3, // string
                        required: true,
                        autocomplete: true
                    },
                    {
                        name: 'section',
                        description: 'An optional section to search for',
                        type: 3, // string
                        required: false,
                        autocomplete: true
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'file',
                description: 'Search for a wiki file',
                type: 1, // subcommand
                options: [
                    wikiOption(true),
                    {
                        name: 'file',
                        description: 'The file to search for',
                        type: 3, // string
                        required: true,
                        autocomplete: true
                    },
                    ephemeralOption
                ]
            }
        ]
    },
    {
        name: 'user',
        description: 'View a wiki user profile',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(true),
            { name: 'username', description: 'The wiki username', type: 3, required: true, autocomplete: true },
            ephemeralOption
        ]
    },
    {
        name: 'random',
        description: 'View a random wiki page',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(false),
            {
                name: 'category',
                description: 'Random page from a category',
                type: 3, // string
                required: false,
                autocomplete: true
            },
            {
                name: 'redirect',
                description: 'Only random redirect pages',
                type: 5, // boolean
                required: false
            },
            {
                name: 'rootpage',
                description: 'Only choose pages without subpages',
                type: 5,
                required: false
            },
            ephemeralOption
        ]
    },
    {
        name: 'stats',
        description: 'View statistics about a wiki',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(true),
            ephemeralOption
        ]
    },
    {
        name: 'docs',
        description: 'Get a link to the 4wiki documentation',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: []
    },
    {
        name: 'recent-changes',
        description: 'Manage MediaWiki Recent Changes notifications for this server',
        integrationTypes: [0],
        contexts: [0],
        options: [
            {
                name: 'add',
                description: 'Subscribe a channel to a MediaWiki wiki',
                type: 1,
                options: [
                    { name: 'wiki', description: 'Wiki URL or api.php URL', type: 3, required: true },
                    { name: 'channel', description: 'Notification destination (defaults to this channel)', type: 7, required: false },
                    {
                        name: 'format',
                        description: 'Notification format',
                        type: 3,
                        required: false,
                        choices: [{ name: 'Embed', value: 'embed' }, { name: 'Compact', value: 'compact' }]
                    },
                    { name: 'namespaces', description: 'Comma-separated namespace IDs, or all', type: 3, required: false },
                    { name: 'users', description: 'Comma-separated editor names, or all', type: 3, required: false },
                    { name: 'types', description: 'Comma-separated change types, or all', type: 3, required: false },
                    { name: 'ignore-bots', description: 'Ignore edits marked as bot edits by the wiki API', type: 5, required: false },
                    { name: 'ignore-minor', description: 'Ignore minor edits', type: 5, required: false }
                ]
            },
            {
                name: 'remove',
                description: 'Remove a subscription',
                type: 1,
                options: [{ name: 'id', description: 'Subscription ID from /recent-changes list', type: 4, required: true, min_value: 1 }]
            },
            {
                name: 'list',
                description: 'List this server subscriptions',
                type: 1,
                options: []
            },
            {
                name: 'set',
                description: 'Change a subscription destination, format or filters',
                type: 1,
                options: [
                    { name: 'id', description: 'Subscription ID from /recent-changes list', type: 4, required: true, min_value: 1 },
                    { name: 'channel', description: 'New notification destination', type: 7, required: false },
                    {
                        name: 'format',
                        description: 'Notification format',
                        type: 3,
                        required: false,
                        choices: [{ name: 'Embed', value: 'embed' }, { name: 'Compact', value: 'compact' }]
                    },
                    { name: 'namespaces', description: 'Comma-separated namespace IDs, or all', type: 3, required: false },
                    { name: 'users', description: 'Comma-separated editor names, or all', type: 3, required: false },
                    { name: 'types', description: 'Comma-separated change types, or all', type: 3, required: false },
                    { name: 'ignore-bots', description: 'Ignore edits marked as bot edits by the wiki API', type: 5, required: false },
                    { name: 'ignore-minor', description: 'Ignore minor edits', type: 5, required: false }
                ]
            }
        ]
    },
    {
        name: 'editcount',
        description: "View a user's EditCountNeue edits",
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(true),
            { name: 'username', description: 'The wiki username', type: 3, required: true, autocomplete: true },
            ephemeralOption
        ]
    },
    {
        name: 'heatmap',
        description: "View a user's contribution heatmap",
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(true),
            { name: 'username', description: 'The wiki username', type: 3, required: true, autocomplete: true },
            ephemeralOption
        ]
    },
    {
        name: 'panel',
        description: 'Configure & setup the bot for this server in an admin panel',
        integrationTypes: [0],
        contexts: [0],
        // visible to everyone; the handler checks MANAGE_SERVER + the allowlist.
        options: []
    },
    {
        name: 'config',
        description: 'Configuration utilities',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            {
                name: 'export',
                description: 'Export this server configuration as a code',
                type: 1, // SUB_COMMAND
                options: []
            }
        ]
    }
];

// commands that are registered in a single server instead of globally.
const cosmeticCommand = {
    name: 'cosmetic',
    description: 'View untitled tag game cosmetics',
    integrationTypes: [0, 1],
    contexts: [0, 1, 2],
    options: [
        {
            name: 'outfit',
            description: 'View an outfit',
            type: 1, // subcommand
            options: [
                { name: 'name', description: 'The outfit to view', type: 3, required: true, autocomplete: true },
                {
                    name: 'game',
                    description: 'Filter by game',
                    type: 3,
                    required: false,
                    choices: [{ name: 'Legacy', value: 'Legacy' }, { name: 'Recode', value: 'Recode' }]
                },
                ephemeralOption
            ]
        }
    ]
};

// slash command descriptions, reused by the /admin commands checkbox group.
const COMMAND_DESCRIPTIONS = Object.fromEntries(
    [...commands, cosmeticCommand, uploadCommand].map(command => [command.name, command.description])
);

// --- per-server registration ---
// commands are registered per server, so a command that's disabled for a
// server simply doesn't exist there. dms get their own global registration.

// apiEndpoint -> whether the wiki has the ContributionScores extension.
const contribsSupport = new Map();

function getWikiChoicesFor(guildId, commandName = null) {
    const catalogue = getServerWikis(guildId);
    return getEnabledWikiKeys(guildId)
        // /contribs only offers wikis that have the ContributionScores extension.
        .filter(key => commandName !== "contribs" || contribsSupport.get(catalogue[key]?.apiEndpoint) !== false)
        .filter(key => commandName !== "editcount" || editCountSupport.get(catalogue[key]?.apiEndpoint) !== false)
        .filter(key => commandName !== "heatmap" ||
            getServerFeature(guildId, "heatmaps"))
        .map(key => ({ name: catalogue[key].name, value: key }));
}

// Fills the cache for one server before its commands are registered.
async function refreshContribsSupport(guildId) {
    const catalogue = getServerWikis(guildId);
    await Promise.all(getEnabledWikiKeys(guildId).map(async key => {
        const wiki = catalogue[key];
        if (!wiki?.apiEndpoint) return;
        contribsSupport.set(wiki.apiEndpoint, await hasContributionScores(wiki));
    }));
}

// apiEndpoint -> whether the wiki has the EditCount extension.
const editCountSupport = new Map();

async function refreshEditCountSupport(guildId) {
    if (!getServerFeature(guildId, "editCountNeue")) return;
    const catalogue = getServerWikis(guildId);
    await Promise.all(getEnabledWikiKeys(guildId).map(async key => {
        const wiki = catalogue[key];
        if (!wiki?.apiEndpoint) return;
        const enabled = await getEditCountExtensionStatus(wiki, { refresh: true });
        editCountSupport.set(wiki.apiEndpoint, enabled);
    }));
}

// keeps only the wiki choices this server enabled; hides the option when the
// server has a single wiki (that wiki is used automatically). commands with
// autocomplete show every wiki name as the user types.
function applyWikiChoices(options, wikiChoices, useAutocomplete = true, keepWhenSingle = false) {
    return (options || [])
        .filter(option => !(option.name === 'wiki' && wikiChoices.length <= 1 && !keepWhenSingle))
        .map(option => {
            const copy = { ...option };
            if (Array.isArray(option.options)) {
                copy.options = applyWikiChoices(option.options, wikiChoices, useAutocomplete, keepWhenSingle);
            }
            if (option.name === 'wiki') {
                if (useAutocomplete || option.autocomplete || wikiChoices.length > 25) {
                    copy.autocomplete = true;
                    delete copy.choices;
                } else {
                    copy.choices = wikiChoices;
                }
            }
            return copy;
        });
}

// dm replies are already private, so the ephemeral option is dropped there.
function stripEphemeral(options) {
    return (options || [])
        .filter(option => option.name !== 'ephemeral')
        .map(option => Array.isArray(option.options)
            ? { ...option, options: stripEphemeral(option.options) }
            : option);
}

function scopeCommand(command, dm) {
    return {
        ...command,
        // global user-installed commands are available in guilds, DMs and private channels.
        integrationTypes: dm ? [0, 1] : [0],
        contexts: dm ? [0, 1, 2] : [0]
    };
}

function buildGuildCommands(guildId) {
    // a server that hasn't been set up yet only gets the setup commands.
    if (!isServerConfigured(guildId)) {
        return commands
            .filter(command => command.name === "panel")
            .map(command => scopeCommand(structuredClone(command), false));
    }

    const list = [];

    for (const base of commands) {
        if (!getServerCommandEnabled(guildId, base.name)) continue;
        // /game only exists while Roblox game cards are enabled.
        if (base.name === 'game' && !getServerFeature(guildId, 'robloxGame')) continue;
        // /contribs only exists while contribution scores are enabled.
        if (base.name === 'contribs' && !getServerFeature(guildId, 'contributionScores')) continue;
        if (base.name === 'editcount' && !getServerFeature(guildId, 'editCountNeue')) continue;
        if (base.name === 'heatmap' && !getServerFeature(guildId, 'heatmaps')) continue;
        const command = structuredClone(base);
        const wikiChoices = getWikiChoicesFor(guildId, base.name);
        if (['editcount', 'heatmap'].includes(base.name) && wikiChoices.length === 0) continue;
        // Keep /heatmap's explicit wiki parameter even on single-wiki servers.
        // /contribs and /editcount also keep it when only a non-default wiki is supported.
        const keepWhenSingle = ['contribs', 'editcount', 'heatmap'].includes(base.name) &&
            wikiChoices.length === 1 &&
            (base.name === 'heatmap' || wikiChoices[0].value !== getDefaultWikiKey(guildId));
        command.options = command.name === 'recent-changes'
            ? command.options
            : applyWikiChoices(command.options, wikiChoices, command.name !== 'random', keepWhenSingle);
        if (command.name === 'speedrun') {
            command.options = command.options.filter(option => isSpeedrunGameEnabled(guildId, option.name));
            // discord rejects a command with no options left.
            if (command.options.length === 0) continue;
        }
        list.push(scopeCommand(command, false));
    }

    if (String(guildId) === String(UPLOAD?.guildId) && getServerCommandEnabled(guildId, 'upload') && getServerFeature(guildId, 'uploads')) {
        list.push(scopeCommand(structuredClone(uploadCommand), false));
    }
    if (String(guildId) === String(COSMETIC?.guildId) && getServerCommandEnabled(guildId, 'cosmetic')) {
        list.push(scopeCommand(structuredClone(cosmeticCommand), false));
    }

    return list;
}

// dms use a url option instead of the wiki key option.
function toUrlOptions(options) {
    return (options || []).map(option => {
        if (option.name === 'wiki') {
            const { choices, ...rest } = option;
            return {
                ...rest,
                name: 'url',
                description: 'The wiki URL (https:// is optional)',
                autocomplete: true
            };
        }
        if (Array.isArray(option.options)) {
            return { ...option, options: toUrlOptions(option.options) };
        }
        return option;
    });
}

// dm/private-channel copies of the commands. server-only commands stay out,
// and deployment-disabled commands must not remain available in private contexts.
function buildDmCommands() {
    const list = [];

    for (const base of commands) {
        if (base.name === 'panel') continue;
        if (base.name === 'recent-changes') continue;
        if (!getServerCommandEnabled(null, base.name)) continue;
        if (base.name === 'game' && !getServerFeature(null, 'robloxGame')) continue;
        if (base.name === 'contribs' && !getServerFeature(null, 'contributionScores')) continue;
        if (base.name === 'editcount' && !getServerFeature(null, 'editCountNeue')) continue;
        if (base.name === 'heatmap' && !getServerFeature(null, 'heatmaps')) continue;
        const command = structuredClone(base);
        // keep the wiki option even with a single wiki, and drop ephemeral.
        command.options = stripEphemeral(applyWikiChoices(
            command.options,
            getWikiChoicesFor(null, base.name),
            base.name !== 'random',
            true
        ));
        // dms take the wiki as a URL instead of a preset key.
        command.options = toUrlOptions(command.options);
        if (command.name === 'speedrun') {
            command.options = command.options.filter(option => isSpeedrunGameEnabled(null, option.name));
            if (command.options.length === 0) continue;
        }
        list.push(scopeCommand(command, true));
    }

    return list;
}

async function syncGuildCommands(guild) {
    if (!guild?.commands?.set) return null;
    // Know which wikis support contribution scores before building the choices.
    await refreshContribsSupport(guild.id);
    await refreshEditCountSupport(guild.id);
    return guild.commands.set(buildGuildCommands(guild.id));
}

// the command and feature toggles belong to the command definitions.
registerPanelModal("commands", (guild, { modal, getModalCommands }) => {
    modal.setTitle("Commands").addLabelComponents(
        new LabelBuilder().setLabel("Enabled commands").setCheckboxGroupComponent(
            checkboxGroup({
                id: "commands",
                options: getModalCommands(guild.id).map(name => ({
                    label: `/${name}`,
                    value: name,
                    description: COMMAND_DESCRIPTIONS[name],
                    default: getServerCommandEnabled(guild.id, name)
                }))
            })
        )
    );
    return modal;
});

registerPanelModal("features", (guild, { modal, getAvailableFeatures, FEATURE_LABELS, FEATURE_DESCRIPTIONS }) => {
    const names = getAvailableFeatures(guild.id);
    // a checkbox group holds at most 10 options, so the features are split
    // over several groups (same id scheme as the handler that reads them).
    const labels = [];
    for (let index = 0; index < names.length; index += MAX_CHECKBOX_OPTIONS) {
        const group = names.slice(index, index + MAX_CHECKBOX_OPTIONS);
        labels.push(
            new LabelBuilder()
                .setLabel(index === 0 ? "Enabled features" : "Enabled features (more)")
                .setCheckboxGroupComponent(
                    checkboxGroup({
                        id: index === 0 ? "features" : `features${index / MAX_CHECKBOX_OPTIONS}`,
                        options: group.map(name => ({
                            label: FEATURE_LABELS[name] || name,
                            value: name,
                            description: FEATURE_DESCRIPTIONS[name],
                            default: getServerFeature(guild.id, name)
                        }))
                    })
                )
        );
    }
    modal.setTitle("Features").addLabelComponents(labels);
    return modal;
});

module.exports = {
    commands,
    buildGuildCommands,
    buildDmCommands,
    syncGuildCommands,
    getWikiChoicesFor
};
