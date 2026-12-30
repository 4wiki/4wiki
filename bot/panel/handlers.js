// Modal submission handling plus the reply/save helpers it shares with the
// panel dispatcher.
const { getModalCommands, getAvailableFeatures, hasAdminAccess, firstUploadedFile, getEventChannelDistribution, getExportableSections, exportGroupId, formatWikiKeyList, normalizeEmojiId, getOwnedTrackerDistribution, getRuntimeTrackerChannelIds, getNewTrackerChannelIds, mergeAspectChannels, trackerUniversesEdited, eventChannelsUnchanged, applyTrackerAspect, resolveDeletionChannelSelection, isHttpUrl, PLACEHOLDER_WIKI_MAP, PLACEHOLDER_DISTRIBUTION, MAX_TIMER_MS, MAX_INTERVAL_MINUTES, MAX_DATE_MS, EXPORT_SECTIONS, userGroupSnapshots, SPEEDRUN_GAMES } = require("./shared.js");
const { buildExportView, refreshPanel } = require("./render.js");
const { MODAL_PREFIX, RESET_ID, issuedModals } = require("./ids.js");
const { ADD_WIKI_TEMPLATE, ADD_WIKI_PREFILL, parseKeyValueLayout, formatWikiMap, formatWikiCatalogue, parseJsonFragment, resolveWikiUrls, parseGameShortcuts, parseWikiMap, getTrackerDisplayDistribution, trackerUnionEntries, parseTrackerEntries } = require("./parsers.js");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits, TextDisplayBuilder } = require("discord.js");

const { setServerOverrides, getServerFeature, getServerCommandEnabled, getDefaultWikiKey, getServerProfile, getServerWikis, resolveWikiKey, getServerWikiMap, getWatcherChannel, getTrackerConfig, getEventTrackerConfig, normalizeCategoryTitle, getUserLookupConfig, getGameShortcuts, removeWiki, getRemovedWikiKeys, setWikiMap, getServerConfig, getSavedConfig, isServerConfigured, applyServerProfile } = require("../../functions/serverConfig.js");
const { newContainer } = require("../../functions/container.js");
const { exportConfig, importConfig, mergeImportedWikiConfig, UPLOAD_LIMITS } = require("../../functions/configTransfer.js");
const { syncGuildCommands } = require("../commands.js");

const { getBotUserAgent } = require("../name.js");

const { fetch: safeFetch } = require("../../functions/utils/index.js");
const { ensureTwitterWatchStarted } = require("../../integrations/twitter/twitterWatch.js");
const { getHeatmapConfig, PERIODS } = require("../../functions/utils/heatmap/config.js");

const { MAX_CHECKBOX_OPTIONS, MAX_CHANNEL_SELECT_VALUES } = require("./fields.js");

function replyError(interaction, content) {
    const payload = { content, flags: MessageFlags.Ephemeral };
    return (interaction.deferred || interaction.replied
        ? interaction.followUp(payload)
        : interaction.reply(payload)).catch(() => { });
}

// shows the submitted shortcuts back when they could not be read, so a typo
// never loses the list. text too long for one message is attached in full.
function replyGameShortcutsError(interaction, raw, note) {
    const text = String(raw ?? "");
    // a fence longer than any run of backticks inside the text keeps it intact.
    const fence = text.includes("```") ? "````" : "```";
    const fixedHeaderSuffix = "\nNothing was saved. Your shortcuts:\n";
    const attachmentSuffix = "\nThe full text is attached.";
    const wrapperOverhead = fixedHeaderSuffix.length + fence.length + "json\n".length + "\n".length + fence.length;
    const maxNoteLen = Math.max(0, 2000 - wrapperOverhead - attachmentSuffix.length - 40);
    const rawNote = String(note ?? "Could not save shortcuts.");
    const boundedNote = rawNote.length <= maxNoteLen
        ? rawNote
        : `${rawNote.slice(0, Math.max(0, maxNoteLen - 1))}…`;
    const header = `${boundedNote}${fixedHeaderSuffix}`;
    const budget = Math.max(0, 2000 - header.length - wrapperOverhead + fixedHeaderSuffix.length - attachmentSuffix.length - 20);
    const shown = text.length <= budget
        ? text
        : budget > 0
            ? `${text.slice(0, budget)}\n… (truncated)`
            : "… (truncated)";
    const content = `${header}${fence}json\n${shown}\n${fence}${shown !== text ? attachmentSuffix : ""}`;
    const payload = {
        content: content.length <= 2000 ? content : content.slice(0, 1997) + "…",
        flags: MessageFlags.Ephemeral
    };
    if (shown !== text) {
        payload.files = [{ attachment: Buffer.from(text, "utf8"), name: "game-shortcuts.txt" }];
    }
    return (interaction.deferred || interaction.replied
        ? interaction.followUp(payload)
        : interaction.reply(payload)).catch(() => { });
}

function replySaveError(interaction) {
    return replyError(interaction, "Could not save your settings. Please try again later.");
}

// human-readable names for the permissions checked in the modals.
const PERMISSION_LABELS = {
    [PermissionFlagsBits.CreateEvents]: "Create Events",
    [PermissionFlagsBits.ManageEvents]: "Manage Events",
    [PermissionFlagsBits.ManageWebhooks]: "Manage Webhooks",
    [PermissionFlagsBits.MentionEveryone]: "Mention Everyone",
    [PermissionFlagsBits.ChangeNickname]: "Change Nickname",
    [PermissionFlagsBits.ManageNicknames]: "Manage Nicknames"
};

async function getMissingBotPermissions(interaction, required) {
    let me = interaction.guild?.members?.me;
    if (!me && interaction.guild?.members?.fetchMe) {
        me = await interaction.guild.members.fetchMe().catch(() => null);
    }
    const permissions = me?.permissions;
    // without a resolvable member, report everything as missing.
    if (!permissions) return required.map(permission => PERMISSION_LABELS[permission] || String(permission));
    return required
        .filter(permission => !permissions.has(permission))
        .map(permission => PERMISSION_LABELS[permission] || String(permission));
}

// reverts the panel to the saved state and explains the missing permissions.
async function denyAction(interaction, missing, extra = null) {
    await refreshPanel(interaction);
    return replyError(interaction, [
        `Missing permissions: ${missing.map(label => `**${label}**`).join(", ")}`,
        extra,
        "Configure this action again."
    ].filter(Boolean).join("\n"));
}

function isPermissionError(error) {
    return error?.code === 50013 || /missing permissions/i.test(String(error?.message || ""));
}

// pinging a non-mentionable role needs Mention Everyone. returns the missing
// permission labels, or null when the ping is allowed.
async function rolePingDenied(interaction, roleId) {
    if (!roleId) return null;
    const role = interaction.guild?.roles?.cache?.get?.(roleId);
    if (role?.mentionable) return null;
    const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.MentionEveryone]);
    return missing.length > 0 ? missing : null;
}

// shared check for the watcher interval fields (in minutes).
function intervalMinutesError(minutes) {
    if (!Number.isFinite(minutes) || minutes < 1) return "The check interval must be at least 1 minute.";
    if (minutes > MAX_INTERVAL_MINUTES) return `The check interval must be at most ${MAX_INTERVAL_MINUTES} minutes.`;
    return null;
}

// a newly selected channel gets the universal entries; every other channel
// keeps exactly what it had.
function seedNewChannels(knownDistribution, selectedIds) {
    const added = selectedIds.filter(id => knownDistribution[id] === undefined);
    if (added.length === 0) return null;
    const seeded = structuredClone(knownDistribution);
    const union = trackerUnionEntries(knownDistribution);
    for (const channelId of added) seeded[channelId] = union.map(entry => ({ ...entry }));
    return seeded;
}

// re-registers the server's slash commands and reports a failure instead of
// only logging it, so the panel never claims commands that discord hasn't got.
async function syncGuildCommandsOrReport(guild) {
    try {
        await syncGuildCommands(guild);
        return null;
    } catch (error) {
        console.warn("Failed to re-register commands:", error.rawError ? JSON.stringify(error.rawError) : error.message);
        return `Could not update this server's slash commands: ${error.message}`;
    }
}

// --- wiki config helpers (shared by the combined modal) ---

function getOptionalStringSelectValues(fields, customId) {
    try {
        return fields.getStringSelectValues(customId) || [];
    } catch {
        return [];
    }
}

function normalizeArticlePath(rawPath) {
    const trimmed = String(rawPath || "").trim().replace(/\$1$/, "");
    if (!trimmed) return "";
    if (trimmed.endsWith("/") || trimmed.includes("?") || trimmed.endsWith("=")) return trimmed;
    return `${trimmed}/`;
}

function resolveWikiKeyInCatalogue(catalogue, value) {
    if (!value) return null;
    const input = String(value).trim();
    if (catalogue[input]) return input;

    const lower = input.toLowerCase();
    const byName = Object.keys(catalogue).filter(key => String(catalogue[key].name || "").toLowerCase() === lower);
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) {
        const exact = byName.filter(key => catalogue[key].name === input);
        return exact.length === 1 ? exact[0] : null;
    }

    return Object.keys(catalogue)
        .find(key => String(catalogue[key].prefix || "").toLowerCase() === lower) || null;
}

function applyWikiMapValue(guildId, value, catalogue = getServerWikis(guildId), { dryRun = false } = {}) {
    const parsed = parseWikiMap(value);
    if (parsed.error) return { error: parsed.error };
    // the barebones example is ignored when submitted unchanged.
    if (JSON.stringify(parsed.map) === JSON.stringify(PLACEHOLDER_WIKI_MAP)) return {};

    const resolved = {};
    const unknown = [];
    for (const [channelId, rawKey] of Object.entries(parsed.map)) {
        const key = resolveWikiKeyInCatalogue(catalogue, rawKey);
        if (!key) unknown.push(rawKey);
        else resolved[channelId] = key;
    }
    if (unknown.length > 0) {
        return { error: `Unknown wiki name(s): ${[...new Set(unknown)].map(key => `\`${key}\``).join(", ")}. Add them with Add wiki first.` };
    }

    if (dryRun) {
        return {
            resolved,
            note: Object.keys(resolved).length > 0 ? "Wiki map saved." : "Wiki map cleared."
        };
    }

    return setWikiMap(guildId, resolved)
        ? { note: Object.keys(resolved).length > 0 ? "Wiki map saved." : "Wiki map cleared." }
        : { error: "Could not save your settings. Please try again later." };
}

// resolves the api endpoint and article path from a wiki's base URL using
// siteinfo (api.php always sits next to index.php).
async function discoverWikiEndpoints(baseUrl) {
    const root = String(baseUrl || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(root)) return null;

    for (const apiPath of ["/api.php", "/w/api.php"]) {
        try {
            const res = await safeFetch(`${root}${apiPath}?action=query&meta=siteinfo&siprop=general&format=json&formatversion=2`, {
                headers: { "User-Agent": getBotUserAgent() },
                signal: AbortSignal.timeout(5000),
                validateDestination: true,
                logLabel: "discoverWikiEndpoints"
            });
            if (!res.ok) continue;
            const general = (await res.json()).query?.general;
            if (!general) continue;

            const server = String(general.server || root).replace(/\/+$/, "");
            // api.php is index.php's sibling in $wgScriptPath.
            const script = String(general.script || "");
            const apiScript = script.endsWith("/")
                ? `${script}api.php`
                : script.replace(/index\.php$/i, "api.php");
            if (!/api\.php$/i.test(apiScript)) continue;

            let articlePath = String(general.articlepath || "/").replace(/\$1$/, "");
            if (!articlePath.startsWith("/")) articlePath = `/${articlePath}`;
            if (!articlePath.endsWith("/") && !articlePath.includes("?") && !articlePath.endsWith("=")) {
                articlePath += "/";
            }

            return {
                baseUrl: server,
                apiEndpoint: `${server}${apiScript}`,
                articlePath: `${server}${articlePath}`
            };
        } catch {
            // try the next API path.
        }
    }
    return null;
}

async function applyNewWikis(guildId, raw, setDefault, { dryRun = false } = {}) {
    // the editor is prefilled with the whole catalogue and capped by discord's
    // field length; an unchanged (possibly truncated) value must not be parsed.
    if (raw.trim() === formatWikiCatalogue(guildId).slice(0, 4000).trim()) return {};

    const parsedResult = parseJsonFragment(raw, { restoreSchemes: false });
    if (parsedResult.error) {
        // give the submitted text back so it isn't lost.
        const preview = raw.length > 1200 ? `${raw.slice(0, 1200)}...` : raw;
        return { error: `${parsedResult.error}\nYour input:\n\`\`\`\n${preview}\n\`\`\`` };
    }

    const parsed = parsedResult.value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { error: "The JSON must be an object of wikiName: { ... }." };
    }
    // drop the example entry when it was submitted unchanged.
    if (JSON.stringify(parsed["example-wiki"]) === JSON.stringify(ADD_WIKI_TEMPLATE["example-wiki"])) {
        delete parsed["example-wiki"];
    }
    const entries = Object.entries(parsed);
    if (entries.length === 0) return {};

    const catalogue = getServerWikis(guildId);
    const usedPrefixes = new Map();
    for (const [key, wiki] of Object.entries(catalogue)) {
        usedPrefixes.set(String(wiki.prefix || "").toLowerCase(), key);
    }

    let requestedDefault = null;
    const prepared = []; // { targetKey, data }
    const preparedNames = new Set();

    for (const [rawKey, wiki] of entries) {
        if (!wiki || typeof wiki !== "object" || Array.isArray(wiki)) {
            return { error: `\`${rawKey}\` must be an object.` };
        }
        // the key is the wiki name; a `name` field is optional and wins.
        const name = typeof wiki.name === "string" && wiki.name.trim() ? wiki.name.trim() : rawKey.trim();
        if (!name) return { error: `\`${rawKey}\` needs a name.` };

        // an existing wiki with the same name is updated, not duplicated.
        const sameName = Object.keys(catalogue)
            .filter(item => String(catalogue[item].name || "").toLowerCase() === name.toLowerCase());
        let targetKey = null;
        if (sameName.length > 1) {
            const exact = sameName.filter(item => catalogue[item].name === name);
            if (exact.length !== 1) {
                return { error: `More than one wiki is named like \`${name}\`; use the exact capitalisation.` };
            }
            targetKey = exact[0];
        } else if (sameName.length === 1) {
            targetKey = sameName[0];
        } else if (catalogue[rawKey]) {
            targetKey = rawKey;
        }

        if (!targetKey) {
            // new wikis get a key derived from their name; users never type keys.
            const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "wiki";
            let candidate = base;
            let index = 2;
            while (catalogue[candidate] || prepared.some(item => item.targetKey === candidate)) {
                candidate = `${base.slice(0, 24)}-${index++}`;
            }
            targetKey = candidate;
        }

        // two wikis can't share a name.
        const nameConflict = Object.keys(catalogue)
            .find(item => item !== targetKey && String(catalogue[item].name || "").toLowerCase() === name.toLowerCase());
        if (nameConflict) {
            return { error: `A wiki named \`${catalogue[nameConflict].name || name}\` already exists.` };
        }
        if (preparedNames.has(name.toLowerCase())) {
            return { error: `A wiki named \`${name}\` appears twice in this submission.` };
        }
        preparedNames.add(name.toLowerCase());

        const existing = catalogue[targetKey];
        // the scheme is optional in the field: it keeps the existing wiki's
        // scheme (http stays http) and defaults to https for new wikis.
        const resolvedUrls = resolveWikiUrls(wiki, existing);
        const { baseUrl } = resolvedUrls;
        let { apiEndpoint, articlePath } = resolvedUrls;
        if (!isHttpUrl(baseUrl)) {
            return { error: `\`${name}\`: baseUrl must be an http(s) URL.` };
        }

        let prefix;
        if (typeof wiki.prefix === "string" && wiki.prefix.trim()) {
            prefix = wiki.prefix.trim();
        } else if (existing?.prefix) {
            prefix = existing.prefix;
        } else {
            // must match the inline parser's [A-Za-z][A-Za-z0-9_-]* rule.
            prefix = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "");
            if (!/^[a-z]/.test(prefix)) prefix = `w${prefix || targetKey}`;
        }
        const owner = usedPrefixes.get(prefix.toLowerCase());
        if (owner && owner !== targetKey) {
            return { error: `The prefix \`${prefix}\` is already used by another wiki in this server.` };
        }
        usedPrefixes.set(prefix.toLowerCase(), targetKey);

        if (wiki.default === true && !requestedDefault) requestedDefault = targetKey;

        // emoji IDs are numeric, so the loose prefill may hand them over as numbers.
        const emojiInput = wiki.emoji !== undefined && wiki.emoji !== null ? String(wiki.emoji).trim() : "";
        const emoji = emojiInput || existing?.emoji || "";

        // apiEndpoint and articlePath were resolved with the base URL above:
        // they keep the existing values while it is unchanged.
        if (!apiEndpoint || !articlePath) {
            const discovered = await discoverWikiEndpoints(baseUrl);
            if (!discovered) {
                return { error: `Could not find the MediaWiki API for ${baseUrl}. Add apiEndpoint and articlePath manually.` };
            }
            apiEndpoint = apiEndpoint || discovered.apiEndpoint;
            articlePath = articlePath || discovered.articlePath;
        }
        if (!isHttpUrl(apiEndpoint)) {
            return { error: `\`${name}\`: apiEndpoint must be an http(s) URL.` };
        }
        articlePath = normalizeArticlePath(articlePath);
        if (!isHttpUrl(articlePath)) {
            return { error: `\`${name}\`: articlePath must be an http(s) URL.` };
        }

        // untouched entries (the field is prefilled with the whole catalogue)
        // are not rewritten as overrides.
        if (existing &&
            existing.name === name &&
            existing.baseUrl === baseUrl &&
            existing.apiEndpoint === apiEndpoint &&
            existing.articlePath === articlePath &&
            String(existing.prefix || "") === prefix &&
            String(existing.emoji || "") === emoji) {
            continue;
        }

        prepared.push({
            targetKey,
            data: {
                name,
                baseUrl,
                apiEndpoint,
                articlePath,
                prefix,
                ...(emoji ? { emoji } : {})
            }
        });
    }

    if (prepared.length === 0) return {};

    const current = getServerConfig(guildId);
    const customWikis = { ...(current.customWikis || {}) };
    for (const { targetKey, data } of prepared) customWikis[targetKey] = data;

    const targetKeys = prepared.map(item => item.targetKey);
    const patch = { customWikis };
    if (Array.isArray(current.wikis)) {
        patch.wikis = [...new Set([
            ...current.wikis.filter(item => catalogue[item] || customWikis[item]),
            ...targetKeys
        ])];
    }
    if (setDefault && !requestedDefault && targetKeys.length > 0) requestedDefault = targetKeys[0];
    if (requestedDefault) patch.defaultWiki = requestedDefault;

    if (dryRun) {
        return {
            note: `Saved ${targetKeys.length} wiki${targetKeys.length === 1 ? "" : "s"}.`,
            changed: true,
            patch,
            addedCatalogue: customWikis,
            requestedDefault
        };
    }

    // one write, so a failed batch leaves the wiki list unchanged.
    if (!setServerOverrides(guildId, patch)) {
        return { error: "Could not save your settings. Please try again later.", changed: false };
    }
    return { note: `Saved ${targetKeys.length} wiki${targetKeys.length === 1 ? "" : "s"}.`, changed: true };
}

function applyRemovedWikis(guildId, rawValue) {
    const input = String(rawValue || "").trim();
    if (!input) return { error: "At least one wiki is required." };

    // names may contain commas, so a single matching name wins over splitting.
    const keys = resolveWikiKey(guildId, input)
        ? [input]
        : [...new Set(input.split(",").map(key => key.trim()).filter(Boolean))];

    const catalogue = getServerWikis(guildId);
    const alreadyRemoved = getRemovedWikiKeys(guildId);
    const resolvedKeys = [...new Set(keys.map(key => resolveWikiKey(guildId, key) || key))];
    const problems = [];
    for (const key of resolvedKeys) {
        if (alreadyRemoved.includes(key)) problems.push(`\`${catalogue[key]?.name || key}\` is already removed`);
        else if (!catalogue[key]) problems.push(`\`${key}\` does not exist`);
    }
    if (problems.length > 0) {
        return { error: `${problems.join("\n")}\n${formatWikiKeyList(guildId)}` };
    }

    const removed = resolvedKeys.filter(key => removeWiki(guildId, key));
    const failed = resolvedKeys.filter(key => !removed.includes(key));
    if (failed.length > 0) {
        return {
            error: `Could not remove: ${failed.map(key => `\`${key}\``).join(", ")}${removed.length > 0 ? ` (removed ${removed.length} other${removed.length === 1 ? "" : "s"})` : ""}.`,
            changed: removed.length > 0
        };
    }
    return {
        note: `Removed ${removed.length} wiki${removed.length === 1 ? "" : "s"}.`,
        changed: true
    };
}

function buildNoticePayload(text, guildId = null) {
    const container = newContainer(guildId);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

function buildResetConfirm(guildId = null) {
    const container = newContainer(guildId);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        "## Reset configuration\nThis deletes every saved setting for this server and goes back to `config.js` defaults."
    ));
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${RESET_ID}:confirm`).setLabel("Confirm reset").setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`${RESET_ID}:cancel`).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
        )
    );
    return container;
}

function defaultSaveNote(type, guildId) {
    if (type === "commands") {
        const count = getModalCommands(guildId).filter(name => getServerCommandEnabled(guildId, name)).length;
        return `Enabled ${count} command${count === 1 ? "" : "s"}.`;
    }
    if (type === "features") {
        const count = getAvailableFeatures(guildId).filter(name => getServerFeature(guildId, name)).length;
        return `Enabled ${count} feature${count === 1 ? "" : "s"}.`;
    }
    const labels = {
        profile: "Profile",
        speedrun: "Speedrun",
        talkwatcher: "Talk watcher",
        deletionwatcher: "Deletion watcher",
        twitterwatcher: "Twitter watcher",
        upload: "Upload",
        tracker: "Visit tracker",
        updatetracker: "Update tracker",
        eventtracker: "Event tracker",
        contribs: "Contribution scores",
        cosmetic: "Cosmetic wiki",
        gameshortcuts: "Game shortcuts",
        userlookup: "User lookup",
        wikiconfig: "Wiki configuration",
        permissions: "Permissions",
        import: "Configuration"
    };
    return `${labels[type] || "Settings"} saved.`;
}

async function handleAdminModal(interaction) {
    const rawId = interaction.customId.slice(MODAL_PREFIX.length);
    const separator = rawId.lastIndexOf(":");
    const type = separator === -1 ? rawId : rawId.slice(0, separator);
    const nonce = separator === -1 ? null : rawId.slice(separator + 1);
    const issued = nonce ? issuedModals.get(nonce) : null;

    // A modal opened directly by a slash command has no panel message to edit.
    const fromCommand = issued?.origin === "command";

    if (!fromCommand && !hasAdminAccess(interaction)) {
        return replyError(interaction, "You are not allowed to configure this bot.");
    }

    // reject forms that weren't opened here, or were opened in another server.
    if (nonce && (!issued || issued.type !== type || issued.guildId !== String(interaction.guildId || ""))) {
        return replyError(interaction, "This form is out of date or belongs to another server. Please reopen it from /panel.");
    }
    if (issued) issuedModals.delete(nonce);

    // acknowledge immediately so discord never shows "Bot didn't respond in time".
    // Command modals reply directly instead (there is no message to update).
    if (!fromCommand) await interaction.deferUpdate().catch(() => { });

    const guildId = interaction.guildId;
    const wasConfigured = isServerConfigured(guildId);
    const changed = [];
    let registrationChanged = false;
    let saveOk = true;
    let errorMessage = null;
    let successNote = null;
    let profileRollback = null;

    if (type === "profile") {
        const pfpFile = firstUploadedFile(interaction.fields, "pfp_file");
        const bannerFile = firstUploadedFile(interaction.fields, "banner_file");
        const removeAssets = interaction.fields.getCheckboxGroup("removeAssets");
        const removePfp = removeAssets.includes("pfp");
        const removeBanner = removeAssets.includes("banner");
        const patch = {
            name: interaction.fields.getTextInputValue("name").trim(),
            bio: interaction.fields.getTextInputValue("bio").trim()
        };
        if (pfpFile) patch.pfp = pfpFile.url;
        else if (removePfp) patch.pfp = "";
        if (bannerFile) patch.banner = bannerFile.url;
        else if (removeBanner) patch.banner = "";

        const previousProfile = getServerProfile(guildId);
        if (patch.name !== (previousProfile.name || "")) {
            const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.ChangeNickname]);
            if (missing.length > 0) return denyAction(interaction, missing);
        }

        // restored if discord still rejects the profile update, but only for
        // fields this request wrote that a newer save hasn't replaced.
        profileRollback = {
            previous: {
                name: previousProfile.name,
                bio: previousProfile.bio,
                pfp: previousProfile.pfp,
                banner: previousProfile.banner
            },
            applied: { ...patch }
        };
        saveOk = setServerOverrides(guildId, patch);
        if (patch.name !== (previousProfile.name || "")) changed.push("name");
        if (patch.bio !== (previousProfile.bio || "")) changed.push("bio");
        if (removePfp || pfpFile) changed.push("pfp");
        if (removeBanner || bannerFile) changed.push("banner");
    } else if (type === "commands") {
        const selected = interaction.fields.getCheckboxGroup("commands");
        const commands = {};
        for (const name of getModalCommands(guildId)) commands[name] = selected.includes(name);
        saveOk = setServerOverrides(guildId, { commands });
        registrationChanged = true;
    } else if (type === "features") {
        const names = getAvailableFeatures(guildId);
        const selected = [];
        for (let index = 0; index < names.length; index += MAX_CHECKBOX_OPTIONS) {
            const groupId = index === 0 ? "features" : `features${index / MAX_CHECKBOX_OPTIONS}`;
            selected.push(...interaction.fields.getCheckboxGroup(groupId));
        }
        const features = {};
        for (const name of names) features[name] = selected.includes(name);
        saveOk = setServerOverrides(guildId, { features });
        // /upload is only registered while the uploads feature is on.
        registrationChanged = true;
    } else if (type === "speedrun") {
        const selected = interaction.fields.getCheckboxGroup("speedrunGames");
        const available = SPEEDRUN_GAMES.map(game => game.value);
        const emojiId = normalizeEmojiId(interaction.fields.getTextInputValue("speedrunEmoji"));
        if (emojiId && !/^\d{17,20}$/.test(emojiId)) {
            errorMessage = "The emoji must be a custom emoji or its numeric ID.";
        } else {
            saveOk = setServerOverrides(guildId, {
                speedrunGames: available.filter(value => selected.includes(value)),
                speedrunEmoji: emojiId || null
            });
            registrationChanged = true;
        }
    } else if (type === "talkwatcher") {
        const talkChannelId = interaction.fields.getTextInputValue("talkChannelId").trim();
        const talkInterval = Number(interaction.fields.getTextInputValue("talkIntervalMinutes"));
        const talkWikis = getOptionalStringSelectValues(interaction.fields, "talkWikis");
        const talkIntervalError = intervalMinutesError(talkInterval);
        if (talkChannelId && !/^\d{17,20}$/.test(talkChannelId)) {
            errorMessage = "The channel ID must be a numeric Discord ID (channel, forum post or thread).";
        } else if (talkIntervalError) {
            errorMessage = talkIntervalError;
        } else if (talkChannelId) {
            // posting to a channel needs a webhook there.
            const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.ManageWebhooks]);
            if (missing.length > 0) return denyAction(interaction, missing);
            saveOk = setServerOverrides(guildId, {
                talkChannelId,
                talkCheckIntervalMs: talkInterval * 60000,
                talkWikis: talkWikis.length > 0 ? talkWikis : null
            });
        } else {
            saveOk = setServerOverrides(guildId, {
                talkChannelId: null,
                talkCheckIntervalMs: talkInterval * 60000,
                talkWikis: talkWikis.length > 0 ? talkWikis : null
            });
        }
    } else if (type === "deletionwatcher") {
        const selectedDeletionChannelId = interaction.fields.getSelectedChannels("deletionChannelId", false)?.first?.()?.id || null;
        // a channel select can't offer every forum post or thread: when the
        // stored channel wasn't shown and nothing else was picked, keep it
        // instead of losing it. when it was shown, an empty select clears it.
        const storedDeletionChannelId = getWatcherChannel(guildId, "deletion") || null;
        const deletionChannelId = resolveDeletionChannelSelection({
            selectedChannelId: selectedDeletionChannelId,
            storedChannelId: storedDeletionChannelId,
            guild: interaction.guild
        });
        const deletionInterval = Number(interaction.fields.getTextInputValue("deletionIntervalMinutes"));
        const deletionWiki = getOptionalStringSelectValues(interaction.fields, "deletionWiki")[0] || null;
        const deletionCategoryInput = interaction.fields.getTextInputValue("deletionCategory").trim();
        // stored canonical: "Category:" prefix and underscores, whichever way
        // it was typed (the prefix and underscores are both optional).
        const deletionCategory = deletionCategoryInput ? normalizeCategoryTitle(deletionCategoryInput) : null;
        const selectedRoles = interaction.fields.getSelectedRoles("deletionRole", false);
        const deletionRoleId = selectedRoles?.first?.()?.id || null;
        const deletionIntervalError = intervalMinutesError(deletionInterval);
        if (deletionChannelId && !/^\d{17,20}$/.test(deletionChannelId)) {
            errorMessage = "The channel ID must be a numeric Discord ID (channel, forum post or thread).";
        } else if (deletionIntervalError) {
            errorMessage = deletionIntervalError;
        } else if (deletionCategory && deletionCategory.length > 255) {
            errorMessage = "The deletion category must be at most 255 characters.";
        } else {
            const missing = await rolePingDenied(interaction, deletionRoleId);
            if (missing) return denyAction(interaction, missing);
            saveOk = setServerOverrides(guildId, {
                deletionChannelId: deletionChannelId || null,
                deletionCheckIntervalMs: deletionInterval * 60000,
                deletionWiki: deletionWiki || null,
                deletionCategory: deletionCategory || null,
                deletionRoleId
            });
        }
    } else if (type === "twitterwatcher") {
        const selectedChannels = interaction.fields.getSelectedChannels("twitterChannelIds", false);
        const channelIds = [...(selectedChannels?.keys?.() || [])].slice(0, MAX_CHANNEL_SELECT_VALUES);
        const twitterHandlesRaw = interaction.fields.getTextInputValue("twitterHandles");
        const twitterInterval = Number(interaction.fields.getTextInputValue("twitterIntervalMinutes"));
        const blacklistRaw = interaction.fields.getTextInputValue("twitterKeywordBlacklist");
        const skipFlags = interaction.fields.getCheckboxGroup("twitterSkipFlags") || [];
        const handles = twitterHandlesRaw
            .split(",")
            .map(s => s.trim().replace(/^@+/, ""))
            .filter(Boolean);
        const keywordBlacklist = blacklistRaw
            .split(",")
            .map(s => s.trim())
            .filter(Boolean);
        const skipSet = new Set(
            skipFlags
                .map(s => String(s).trim().toLowerCase())
                .filter(Boolean)
        );
        const invalidPattern = keywordBlacklist.find(item => {
            if (!item.startsWith("re:")) return false;
            try {
                new RegExp(item.slice(3), "i");
                return false;
            } catch {
                return true;
            }
        });
        const twitterIntervalError = intervalMinutesError(twitterInterval);
        if (invalidPattern) {
            errorMessage = `Invalid regex filter \`${invalidPattern.slice(0, 80)}\`.`;
        } else if (twitterIntervalError) {
            errorMessage = twitterIntervalError;
        } else {
            saveOk = setServerOverrides(guildId, {
                twitterWatch: {
                    channelIds,
                    // the single-channel value is replaced by channelIds.
                    channelId: null,
                    handles,
                    intervalMs: twitterInterval * 60000,
                    keywordBlacklist,
                    skipRetweets: skipSet.has("retweets"),
                    skipReplies: skipSet.has("replies"),
                    skipQuotes: skipSet.has("quotes")
                }
            });
            if (saveOk) ensureTwitterWatchStarted(interaction.client);
        }
    } else if (type === "upload") {
        const pending = Number(interaction.fields.getTextInputValue("pendingTtlMinutes"));
        const maxFile = Number(interaction.fields.getTextInputValue("maxFileMb"));
        const maxTotal = Number(interaction.fields.getTextInputValue("maxTotalMb"));
        const session = Number(interaction.fields.getTextInputValue("sessionTtlMinutes"));
        if ([pending, maxFile, maxTotal, session].some(value => !Number.isFinite(value) || value <= 0)) {
            errorMessage = "All upload values must be positive numbers.";
        } else if (pending * 60000 > MAX_TIMER_MS) {
            // storePending schedules the expiry with setTimeout.
            errorMessage = `The pending upload expiry must be at most ${Math.floor(MAX_TIMER_MS / 60000)} minutes.`;
        } else if (maxFile * 1024 * 1024 > UPLOAD_LIMITS.maxBytes || maxTotal * 1024 * 1024 > UPLOAD_LIMITS.maxBytes) {
            errorMessage = `The upload size limits must be at most ${UPLOAD_LIMITS.maxBytes / (1024 * 1024)} MB.`;
        } else if (maxFile > maxTotal) {
            errorMessage = "The max file size cannot be bigger than the max total size.";
        } else {
            saveOk = setServerOverrides(guildId, {
                upload: {
                    pendingTtlMs: pending * 60000,
                    maxFileBytes: maxFile * 1024 * 1024,
                    maxTotalBytes: maxTotal * 1024 * 1024,
                    sessionTtlMs: session * 60000
                }
            });
        }
    } else if (type === "tracker") {
        const frequency = Number(interaction.fields.getTextInputValue("frequency"));
        const selectedChannels = interaction.fields.getSelectedChannels("channels", false);
        const selectedRoles = interaction.fields.getSelectedRoles("role", false);
        const roleId = selectedRoles?.first?.()?.id || null;
        const selectedIds = [...(selectedChannels?.keys?.() || [])];
        const tracker = getTrackerConfig(guildId);
        const displayDistribution = getTrackerDisplayDistribution(guildId);
        const knownDistribution = getOwnedTrackerDistribution(guildId, displayDistribution);
        // the universe field is a union capped at the text input length, so an
        // untouched field must never be applied back over per-channel entries.
        const rawUniverses = interaction.fields.getTextInputValue("universes").trim();
        const universesEdited = trackerUniversesEdited(rawUniverses, displayDistribution, "visit");
        const parsed = universesEdited ? parseTrackerEntries(rawUniverses) : { entries: [] };

        if (parsed.error) {
            errorMessage = parsed.error;
        } else if (!(frequency > 0)) {
            errorMessage = "The visit milestone interval must be positive.";
        } else {
            const savedVisitRole = getServerConfig(guildId).visitPingRoleId || null;
            if (roleId !== savedVisitRole) {
                const missing = await rolePingDenied(interaction, roleId);
                if (missing) return denyAction(interaction, missing);
            }

            const trackerPatch = {
                frequency,
                // channels not selected only stop visit posts, their update
                // routes stay untouched.
                visitChannels: mergeAspectChannels(selectedIds, tracker.visitChannels, knownDistribution),
                updateChannels: Array.isArray(tracker.updateChannels)
                    ? tracker.updateChannels
                    : getRuntimeTrackerChannelIds(
                        guildId,
                        undefined,
                        displayDistribution,
                        getNewTrackerChannelIds(guildId, selectedIds, undefined, displayDistribution)
                    )
            };
            if (universesEdited) {
                trackerPatch.distribution = applyTrackerAspect(knownDistribution, selectedIds, parsed.entries, "visit");
            } else {
                const seeded = seedNewChannels(knownDistribution, selectedIds);
                if (seeded) trackerPatch.distribution = seeded;
            }
            saveOk = setServerOverrides(guildId, { visitPingRoleId: roleId, tracker: trackerPatch });
        }
    } else if (type === "updatetracker") {
        const pingAfterHours = Number(interaction.fields.getTextInputValue("pingAfterHours"));
        const selectedChannels = interaction.fields.getSelectedChannels("channels", false);
        const selectedRoles = interaction.fields.getSelectedRoles("role", false);
        const roleId = selectedRoles?.first?.()?.id || null;
        const selectedIds = [...(selectedChannels?.keys?.() || [])];
        const tracker = getTrackerConfig(guildId);
        const displayDistribution = getTrackerDisplayDistribution(guildId);
        const knownDistribution = getOwnedTrackerDistribution(guildId, displayDistribution);
        // same rule as the visit modal: only an edited union is applied back.
        const rawUniverses = interaction.fields.getTextInputValue("universes").trim();
        const universesEdited = trackerUniversesEdited(rawUniverses, displayDistribution, "update");
        const parsed = universesEdited ? parseTrackerEntries(rawUniverses) : { entries: [] };

        if (parsed.error) {
            errorMessage = parsed.error;
        } else if (!(pingAfterHours >= 0) || pingAfterHours * 3600000 > MAX_DATE_MS) {
            errorMessage = "Ping-after must be a non-negative number of hours that still fits a date.";
        } else {
            const currentRole = getServerConfig(guildId).trackerRoleId || null;
            if (roleId !== currentRole) {
                const missing = await rolePingDenied(interaction, roleId);
                if (missing) return denyAction(interaction, missing);
            }

            const trackerPatch = {
                updatePingAfterMs: pingAfterHours * 3600000,
                updateChannels: mergeAspectChannels(selectedIds, tracker.updateChannels, knownDistribution),
                visitChannels: Array.isArray(tracker.visitChannels)
                    ? tracker.visitChannels
                    : getRuntimeTrackerChannelIds(
                        guildId,
                        undefined,
                        displayDistribution,
                        getNewTrackerChannelIds(guildId, selectedIds, undefined, displayDistribution)
                    )
            };
            if (universesEdited) {
                trackerPatch.distribution = applyTrackerAspect(knownDistribution, selectedIds, parsed.entries, "update");
            } else {
                const seeded = seedNewChannels(knownDistribution, selectedIds);
                if (seeded) trackerPatch.distribution = seeded;
            }
            const patch = { tracker: trackerPatch };
            if (roleId !== currentRole) patch.trackerRoleId = roleId;
            saveOk = setServerOverrides(guildId, patch);
        }
    } else if (type === "eventtracker") {
        const visibility = (interaction.fields.getRadioGroup("visibility") || "").trim().toLowerCase();
        const graceDays = Number(interaction.fields.getTextInputValue("graceDays"));
        const selectedRoles = interaction.fields.getSelectedRoles("role", false);
        const roleId = selectedRoles?.first?.()?.id || null;
        const selectedChannels = interaction.fields.getSelectedChannels("channels", false);
        const selectedIds = [...(selectedChannels?.keys?.() || [])].slice(0, MAX_CHANNEL_SELECT_VALUES);
        const advancedInput = interaction.fields.getTextInputValue("advanced");
        const advancedResult = parseKeyValueLayout(advancedInput);
        const advanced = advancedResult.values || {};
        // the interval moved into Advanced; absent or placeholder keeps the
        // saved value instead of resetting it.
        const intervalProvided = advanced.intervalMinutes !== undefined && advanced.intervalMinutes !== "000";
        const intervalMinutes = intervalProvided ? Number(advanced.intervalMinutes) : null;

        if (!["public", "private"].includes(visibility)) {
            errorMessage = "Visibility must be `public` or `private`.";
        } else if (!(graceDays >= 0)) {
            errorMessage = "Grace may be 0 or more days.";
        } else if (intervalProvided && !(intervalMinutes > 0)) {
            errorMessage = "Interval must be positive.";
        } else if (intervalProvided && intervalMinutes > MAX_INTERVAL_MINUTES) {
            errorMessage = `The check interval must be at most ${MAX_INTERVAL_MINUTES} minutes.`;
        } else if (advancedResult.error) {
            errorMessage = advancedResult.error;
        } else {
            const patch = {
                visibility,
                pastEventGraceDays: graceDays,
                roleId
            };
            if (intervalProvided) patch.intervalMs = intervalMinutes * 60000;

            if (advanced.lookaheadDays !== undefined && advanced.lookaheadDays !== 0 && advanced.lookaheadDays !== "000") {
                const value = Number(advanced.lookaheadDays);
                if (!(value > 0)) errorMessage = "lookaheadDays must be positive.";
                else patch.lookaheadDays = value;
            }

            const advancedDistribution = advanced.distribution;
            const hasAdvancedDistribution = advancedDistribution !== undefined &&
                JSON.stringify(advancedDistribution) !== JSON.stringify(PLACEHOLDER_DISTRIBUTION);

            if (!errorMessage && hasAdvancedDistribution) {
                // an explicit distribution in Advanced wins over the channel select.
                const distribution = advancedDistribution;
                const isEmpty = distribution && typeof distribution === "object" &&
                    !Array.isArray(distribution) && Object.keys(distribution).length === 0;

                if (isEmpty) {
                    patch.distribution = null;
                } else if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) {
                    errorMessage = "distribution must be an object like { \"channelId\": [\"universeId\"] }.";
                } else {
                    const invalid = Object.entries(distribution).find(([channelId, universes]) => {
                        const list = Array.isArray(universes) ? universes : [universes];
                        return !/^\d{17,20}$/.test(channelId) || list.length === 0 || list.some(entry => {
                            const id = entry && typeof entry === "object" ? (entry.id || entry.universeId) : entry;
                            return !/^\d+$/.test(String(id));
                        });
                    });
                    if (invalid) errorMessage = `Invalid distribution entry \`${invalid[0]}\`.`;
                    else patch.distribution = distribution;
                }
            } else if (!errorMessage) {
                // the channel select re-routes the existing event distribution
                // (or the tracker routes it inherits from) without losing the
                // universes already mapped to each channel. an untouched
                // selection saves nothing, so inherited routes stay inherited.
                const base = getEventChannelDistribution(guildId);
                const currentIds = Object.keys(base);
                const unchanged = eventChannelsUnchanged(selectedIds, base);
                if (!unchanged) {
                    const pool = new Map();
                    for (const universes of Object.values(base)) {
                        for (const entry of (Array.isArray(universes) ? universes : [universes])) {
                            const id = String(entry && typeof entry === "object" ? (entry.universeId || entry.id || "") : entry);
                            if (id && !pool.has(id)) pool.set(id, entry);
                        }
                    }
                    const distribution = {};
                    for (const channelId of selectedIds) {
                        const current = base[channelId];
                        const entries = current === undefined
                            ? [...pool.values()]
                            : (Array.isArray(current) ? current : [current]);
                        if (entries.length > 0) distribution[channelId] = entries;
                    }
                    // channels the select can't show keep their routes.
                    for (const channelId of currentIds.slice(MAX_CHANNEL_SELECT_VALUES)) {
                        if (distribution[channelId] === undefined) distribution[channelId] = base[channelId];
                    }
                    // none selected clears the saved routes, so the tracker routes apply again.
                    patch.distribution = Object.keys(distribution).length > 0 ? distribution : null;
                }
            }
            if (!errorMessage && advanced.createDiscordEvents !== undefined) {
                if (typeof advanced.createDiscordEvents !== "boolean") {
                    errorMessage = "createDiscordEvents must be true or false.";
                } else {
                    patch.createDiscordEvents = advanced.createDiscordEvents;
                }
            }
            for (const key of ["maxPages"]) {
                if (errorMessage || advanced[key] === undefined || advanced[key] === "000") continue;
                const value = Number(advanced[key]);
                if (!Number.isFinite(value) || value < 0) errorMessage = `${key} must be a non-negative number.`;
                else patch[key] = value;
            }
            const advancedRole = advanced.roleID ?? advanced.roleId;
            const rolePlaceholder = advancedRole === undefined || advancedRole === 0 || advancedRole === "000";
            if (!errorMessage && !rolePlaceholder) {
                if (!/^\d{17,20}$/.test(String(advancedRole))) errorMessage = "roleID must be a numeric Discord role ID.";
                else patch.roleId = String(advancedRole);
            }
            if (!errorMessage) {
                // mirroring events as discord scheduled events needs these.
                const willCreate = patch.createDiscordEvents === undefined
                    ? getEventTrackerConfig(guildId).createDiscordEvents === true
                    : patch.createDiscordEvents === true;
                if (willCreate) {
                    const missing = await getMissingBotPermissions(interaction, [
                        PermissionFlagsBits.CreateEvents,
                        PermissionFlagsBits.ManageEvents
                    ]);
                    if (missing.length > 0) {
                        return denyAction(interaction, missing, `Advanced:\n\`\`\`\n${advancedInput.slice(0, 1200)}\n\`\`\``);
                    }
                }
                saveOk = setServerOverrides(guildId, { eventTracker: patch });
            }
        }
    } else if (type === "contribs") {
        const emojiId = normalizeEmojiId(interaction.fields.getTextInputValue("contribsEmoji"));
        if (emojiId && !/^\d{17,20}$/.test(emojiId)) {
            errorMessage = "The emoji must be a custom emoji or its numeric ID.";
        } else {
            saveOk = setServerOverrides(guildId, { contribsEmoji: emojiId || null });
        }
    } else if (type === "cosmetic") {
        const key = interaction.fields.getTextInputValue("cosmeticWiki").trim().toLowerCase();
        if (!getServerWikis(guildId)[key]) {
            errorMessage = `Unknown wiki key \`${key}\`.`;
        } else {
            saveOk = setServerOverrides(guildId, { cosmeticWiki: key });
        }
    } else if (type === "gameshortcuts") {
        // a form opened before the feature was disabled must not apply.
        if (!getServerFeature(guildId, "robloxGame")) {
            return replyError(interaction, "Roblox game cards are disabled in this server.");
        }
        const raw = interaction.fields.getTextInputValue("gameShortcuts").trim();
        const current = getGameShortcuts(guildId);
        if (!raw) {
            // an empty field goes back to the config.js defaults instead of
            // shadowing them with an empty list.
            if (getSavedConfig(guildId).gameShortcuts == null) {
                successNote = "Game shortcuts are already the defaults.";
            } else {
                saveOk = setServerOverrides(guildId, { gameShortcuts: null });
                if (saveOk) {
                    successNote = Object.keys(getGameShortcuts(guildId)).length > 0
                        ? "Game shortcuts reset to the defaults."
                        : "Game shortcuts cleared.";
                }
            }
        } else {
            const result = parseGameShortcuts(raw);
            if (result.error) {
                // show the text back: a typo must never lose the list.
                return replyGameShortcutsError(interaction, raw, result.error);
            }
            // an untouched list saves nothing, so it keeps following the
            // config.js defaults instead of pinning today's copy.
            const unchanged = Object.keys(current).length === Object.keys(result.shortcuts).length &&
                Object.entries(current).every(([name, id]) => result.shortcuts[name] === id);
            if (unchanged) {
                successNote = "Game shortcuts unchanged.";
            } else {
                saveOk = setServerOverrides(guildId, { gameShortcuts: result.shortcuts });
                if (saveOk) {
                    const count = Object.keys(result.shortcuts).length;
                    successNote = count > 0
                        ? `Saved ${count} game shortcut${count === 1 ? "" : "s"}.`
                        : "Game shortcuts cleared.";
                }
            }
        }
    } else if (type === "userlookup") {
        // validate the selections against the options this modal actually showed.
        const snapshot = userGroupSnapshots.get(nonce);
        userGroupSnapshots.delete(nonce);
        if (!snapshot || Date.now() - snapshot.createdAt > 15 * 60 * 1000) {
            return replyError(interaction, "This form has expired. Please reopen User lookup from /panel.");
        }
        const shown = snapshot.groups;

        const selected = [];
        for (let index = 0; index < shown.length; index += MAX_CHECKBOX_OPTIONS) {
            selected.push(...interaction.fields.getCheckboxGroup(`groups${index / MAX_CHECKBOX_OPTIONS}`));
        }

        const existingHidden = getUserLookupConfig(guildId).hiddenGroups;
        saveOk = setServerOverrides(guildId, {
            excludeImplicitGroups: interaction.fields.getCheckbox("excludeImplicit"),
            // keep hidden groups that aren't listed right now.
            hiddenGroups: [
                ...existingHidden.filter(group => !shown.includes(group)),
                ...shown.filter(group => !selected.includes(group))
            ]
        });
    } else if (type === "wikiconfig") {
        const notes = [];
        const errors = [];
        const proposedCatalogue = { ...getServerWikis(guildId) };
        let newWikisResult = null;

        // validate all edits against the proposed final catalogue before
        // persisting anything, so an error in any field leaves config untouched.
        const addValue = interaction.fields.getTextInputValue("wikiJson").trim();
        if (addValue && addValue !== ADD_WIKI_PREFILL) {
            newWikisResult = await applyNewWikis(guildId, addValue, false, { dryRun: true });
            if (newWikisResult.error) errors.push(newWikisResult.error);
            else if (newWikisResult.addedCatalogue) {
                Object.assign(proposedCatalogue, newWikisResult.addedCatalogue);
            }
        }

        const removeValue = interaction.fields.getTextInputValue("wikiKey").trim();
        if (removeValue && errors.length === 0) {
            const keys = resolveWikiKeyInCatalogue(proposedCatalogue, removeValue)
                ? [removeValue]
                : [...new Set(removeValue.split(",").map(k => k.trim()).filter(Boolean))];
            const alreadyRemoved = getRemovedWikiKeys(guildId);
            const resolvedKeys = [...new Set(keys.map(k => resolveWikiKeyInCatalogue(proposedCatalogue, k) || k))];
            const problems = [];
            for (const key of resolvedKeys) {
                if (alreadyRemoved.includes(key)) problems.push(`\`${key}\` is already removed`);
                else if (!proposedCatalogue[key]) problems.push(`\`${key}\` does not exist`);
            }
            if (problems.length > 0) {
                errors.push(`${problems.join("\n")}\n${formatWikiKeyList(guildId)}`);
            } else {
                for (const key of resolvedKeys) delete proposedCatalogue[key];
            }
        }

        const currentDefault = getDefaultWikiKey(guildId);
        const defaultKey = getOptionalStringSelectValues(interaction.fields, "defaultWiki")[0];
        let nextDefaultWiki = null;
        if (newWikisResult?.requestedDefault && (!defaultKey || defaultKey === currentDefault)) {
            if (!proposedCatalogue[newWikisResult.requestedDefault]) {
                errors.push(`Cannot set \`${newWikisResult.requestedDefault}\` as default: it is not available.`);
            } else {
                nextDefaultWiki = newWikisResult.requestedDefault;
            }
        } else if (defaultKey) {
            if (!proposedCatalogue[defaultKey]) {
                errors.push(`Cannot set \`${defaultKey}\` as default: it is not available.`);
            } else {
                nextDefaultWiki = defaultKey;
            }
        }

        const mapValue = interaction.fields.getTextInputValue("wikiMap").trim();
        const mapChanged = mapValue !== formatWikiMap(getServerWikiMap(guildId), guildId).slice(0, 4000).trim();
        let validatedMap = null;
        if (mapChanged) {
            validatedMap = applyWikiMapValue(guildId, mapValue, proposedCatalogue, { dryRun: true });
            if (validatedMap.error) errors.push(validatedMap.error);
        }

        if (errors.length > 0) {
            errorMessage = errors.join("\n");
        } else {
            if (newWikisResult?.changed && newWikisResult.patch) {
                if (setServerOverrides(guildId, newWikisResult.patch)) {
                    notes.push(newWikisResult.note);
                    registrationChanged = true;
                } else {
                    errors.push("Could not save your settings. Please try again later.");
                }
            }
            if (removeValue && errors.length === 0) {
                const result = applyRemovedWikis(guildId, removeValue);
                if (result.error) errors.push(result.error);
                if (result.note) notes.push(result.note);
                if (result.changed) registrationChanged = true;
            }
            if (nextDefaultWiki && errors.length === 0) {
                if (setServerOverrides(guildId, { defaultWiki: nextDefaultWiki })) {
                    notes.push(`Default wiki set to \`${proposedCatalogue[nextDefaultWiki]?.name || nextDefaultWiki}\`.`);
                } else {
                    errors.push("Could not save the default wiki.");
                }
            }
            if (validatedMap?.resolved !== undefined && errors.length === 0) {
                if (setWikiMap(guildId, validatedMap.resolved)) {
                    if (validatedMap.note) notes.push(validatedMap.note);
                } else {
                    errors.push("Could not save your settings. Please try again later.");
                }
            }
            if (errors.length > 0) errorMessage = errors.join("\n");
            else successNote = notes.join(" ") || "Wiki configuration saved.";
        }
    } else if (type === "heatmap") {
        const current = getHeatmapConfig(guildId);
        const selected = interaction.fields.getCheckboxGroup("heatmapFlags") || [];
        const defaultPeriod = interaction.fields.getStringSelectValues("heatmapPeriod")?.[0] || current.defaultPeriod;
        const rawMaxHistory = interaction.fields.getTextInputValue("heatmapMaxHistory").trim();
        const maxHistory = Number(rawMaxHistory);
        const selectedColor = interaction.fields.fields.get("heatmapBackground")?.value;
        const hasSelectedColor = selectedColor !== null && selectedColor !== undefined && selectedColor !== "";
        if (!PERIODS.includes(defaultPeriod)) {
            errorMessage = "Choose a valid default heatmap period.";
        } else if (!Number.isInteger(maxHistory) || maxHistory < 100 || maxHistory > 20000) {
            errorMessage = "Maximum history must be a whole number from 100 to 20,000.";
        } else if (hasSelectedColor &&
            (!Number.isInteger(selectedColor) || selectedColor < 0 || selectedColor > 0xFFFFFF)) {
            errorMessage = "Choose a valid background color.";
        } else {
            const heatmap = {
                namespaceFiltering: selected.includes("namespaceFiltering"),
                followProfilePictureAccent: selected.includes("avatarAccent"),
                defaultPeriod,
                maxHistory,
                backgroundColor: hasSelectedColor
                    ? `#${selectedColor.toString(16).padStart(6, "0")}`
                    : null
            };
            saveOk = setServerOverrides(guildId, { heatmap });
            successNote = "Heatmap settings saved.";
        }
    } else if (type === "export") {
        const selected = [];
        const sectionCount = getExportableSections(guildId).length;
        for (let index = 0; index * MAX_CHECKBOX_OPTIONS < sectionCount; index++) {
            const groupId = exportGroupId(index);
            try {
                selected.push(...(interaction.fields.getCheckboxGroup(groupId) || []));
            } catch {
                // ignore absent group
            }
        }
        const saved = getSavedConfig(guildId);
        const filtered = {};
        for (const section of selected) {
            for (const key of EXPORT_SECTIONS[section]?.keys || []) {
                if (saved[key] !== undefined) filtered[key] = saved[key];
            }
        }
        if (Object.keys(filtered).length === 0) {
            return replyError(interaction, "Nothing selected has saved settings to export.");
        }
        const code = exportConfig(filtered);
        if (fromCommand) {
            const body = `\`\`\`\n${code}\n\`\`\``;
            const payload = body.length <= 2000
                ? { content: body, flags: MessageFlags.Ephemeral }
                : {
                    content: "The configuration code is too long for a message, so it is attached.",
                    files: [{ attachment: Buffer.from(code, "utf8"), name: "config-export.txt" }],
                    flags: MessageFlags.Ephemeral
                };
            return interaction.reply(payload).catch(error => console.warn("Failed to send the config export:", error.message));
        }
        return interaction.editReply({ components: [buildExportView(interaction.guild, code)] }).catch(() => { });
    } else if (type === "permissions") {
        const roles = [...(interaction.fields.getSelectedRoles("interwikiRoles", false)?.keys?.() || [])];
        // @everyone (the guild ID) or an empty selection means everyone; store
        // explicit empty lists so the decision can be exported.
        const everyone = roles.includes(String(guildId));
        saveOk = setServerOverrides(guildId, {
            interwikiRoles: everyone ? [] : roles
        });
    } else if (type === "import") {
        try {
            const imported = mergeImportedWikiConfig(
                getServerConfig(guildId),
                importConfig(interaction.fields.getTextInputValue("code"))
            );
            saveOk = setServerOverrides(guildId, imported);
            if (saveOk) {
                registrationChanged = true;
                const count = Object.keys(imported).length;
                successNote = `Configuration imported (${count} setting${count === 1 ? "" : "s"}).`;
                // commands only register when they're enabled in the code.
                if (imported.commands === undefined) {
                    successNote += " The code had no command settings, so this server's defaults apply.";
                }
                for (const key of ["name", "bio", "pfp", "banner"]) {
                    if (key in imported) changed.push(key);
                }
            }
        } catch (error) {
            errorMessage = error.message;
        }
    } else if (type === "appearance") {
        let value = null;
        try {
            value = interaction.fields.getField("containerColor").value;
        } catch {
            // the picker was not part of this submission: treat it as cleared.
        }
        if (value === null || value === undefined) {
            saveOk = setServerOverrides(guildId, { containerColor: null });
            if (saveOk) successNote = "Container color cleared.";
        } else if (!Number.isInteger(value) || value < 0 || value > 0xFFFFFF) {
            errorMessage = "Pick a color between #000000 and #FFFFFF.";
        } else {
            saveOk = setServerOverrides(guildId, { containerColor: value });
            if (saveOk) successNote = `Container color set to #${value.toString(16).padStart(6, "0").toUpperCase()}.`;
        }
    } else {
        return;
    }

    if (errorMessage) {
        return replyError(interaction, errorMessage);
    }

    if (!saveOk) {
        return replySaveError(interaction);
    }

    if (!successNote) successNote = defaultSaveNote(type, guildId);

    if (registrationChanged || !wasConfigured) {
        const syncWarning = await syncGuildCommandsOrReport(interaction.guild);
        if (syncWarning) successNote = [successNote, syncWarning].filter(Boolean).join(" ");
    }

    let note = successNote;
    if (changed.length > 0) {
        try {
            await applyServerProfile(interaction.guild, changed);
        } catch (error) {
            console.warn("Failed to apply server profile:", error.message);
            if (type === "profile" && profileRollback && isPermissionError(error)) {
                // discord refused the change: restore the previous values, but
                // never overwrite a newer profile save from another request.
                const currentProfile = getServerProfile(guildId);
                const restore = {};
                for (const key of ["name", "bio", "pfp", "banner"]) {
                    if (profileRollback.applied[key] === undefined) continue;
                    if (String(currentProfile[key] || "") !== String(profileRollback.applied[key] || "")) continue;
                    if (String(profileRollback.previous[key] || "") === String(currentProfile[key] || "")) continue;
                    restore[key] = profileRollback.previous[key];
                }
                const rollbackOk = Object.keys(restore).length === 0 || setServerOverrides(guildId, restore);

                const attempted = [];
                if (changed.includes("name")) attempted.push("nickname");
                if (changed.includes("pfp")) attempted.push("server avatar");
                if (changed.includes("banner")) attempted.push("server banner");
                if (changed.includes("bio")) attempted.push("bio");

                const missing = await getMissingBotPermissions(interaction, [
                    PermissionFlagsBits.ChangeNickname,
                    PermissionFlagsBits.ManageNicknames
                ]);

                await refreshPanel(interaction);
                return replyError(interaction, [
                    `Discord rejected the profile update (${error.message}).`,
                    `Tried to change: ${attempted.join(", ") || "profile"}.`,
                    missing.length > 0
                        ? `The bot is missing: ${missing.map(label => `**${label}**`).join(", ")}.`
                        : "No profile permission looks missing, so Discord may be rate-limiting this change. Try again later.",
                    rollbackOk ? null : "The previous profile values could not be restored, so the saved profile may not match Discord.",
                    "Configure this action again."
                ].filter(Boolean).join("\n"));
            }
            note = `Saved, but Discord rejected the profile update: ${error.message}`;
        }
    }

    // the result is shown under the panel heading instead of replacing it.
    if (type === "profile") {
        return refreshPanel(interaction, note || "✅ Profile updated.");
    }

    return refreshPanel(interaction, note);
}

module.exports = {
    replyGameShortcutsError,
    syncGuildCommandsOrReport,
    buildNoticePayload,
    buildResetConfirm,
    defaultSaveNote,
    handleAdminModal
};
