// periodically checks a wiki's "Candidates for deletion" category and posts
// newly added pages to a discord channel. every server can run it with its own
// channel, wiki, category and ping role.
//
// how it works:
//   1. on bot ready (and then on each server's configured interval), it asks the
//      mediawiki API for the current members of that server's deletion category
//      (Category:Candidates_for_deletion by default).
//   2. it diffs the members against a small json state file (gitignored).
//      anything that wasn't in the previous check counts as new. on a fresh
//      deployment (no state file) every current member counts as new, so the
//      first check is sent immediately; later checks run every interval.
//   3. for each new page it fetches the rendered page html and reads the
//      reason from `.notice-template .doorswiki-deletion-reason`.
//   4. mediawiki formatting inside the reason (bold, italic, links, code, ...)
//      rendered as html is converted to discord markdown.
//   5. one message (chunked to respect discord's 2000 char limit) is sent to
//      the server's deletion channel. if that channel is a forum channel,
//      notifications go into a dedicated "New pages for deletion" post
//      (created on demand, unlocked and reopened if necessary) instead of the
//      forum itself. when a ping role is configured, the message starts with a
//      "-# <@&role>" subtext line below the heading and is sent silently
//      (MessageFlags.SuppressNotifications). wiki text can never ping anyone.
//   6. if the check announces new candidates and members from the previous
//      check are still present, an extra plain message is sent afterwards
//      (no heading, no role ping): "[Name](<url>), [Name](<url>) have not been
//      deleted since the previous check." when the category is empty again
//      after having members, a plain "all files have been deleted. congrats!"
//      is sent instead.
//   7. every check also edits previously sent messages: candidates that
//      disappeared from the category get their line (or link in the stale
//      reminder) wrapped in ||~~...~~|| to comment them out. when a message's
//      edit would exceed discord's 2000 char limit, the message is instead
//      overwritten with a summary ("N files are remaining [candidates for
//      deletion](<url>)").

const fs = require("fs");
const cheerio = require("cheerio");

const { fetch } = require("../utils/index.js");
const { resolveStateFile, writeStateFile } = require("../utils/state.js");
const { getServerWiki, getServerWikis, resolveWikiKey, getServerConfig, formatCategoryName, getWatcherChannel, getWatcherInterval, getDeletionWiki, getDeletionCategory, getDeletionRoleId, normalizeCategoryTitle, getServerFeature } = require("../serverConfig.js");
const { resolveForumPost, ensureOpen } = require("./watchers.js");
const { getBotUserAgent } = require("../../bot/name.js");
const { MessageFlags, ChannelType, ChannelSelectMenuBuilder, LabelBuilder, RoleSelectMenuBuilder, StringSelectMenuBuilder } = require("discord.js");
const { UPLOAD } = require("../../config.js");
const { registerPanelModal } = require("../../bot/panel/registry.js");
const { textInput } = require("../../bot/panel/fields.js");

// how often the scheduler looks for servers whose check is due.
const TICK_MS = 60 * 1000;
const STATE_FILE = resolveStateFile("deletion-watch-state.json", ["deletion-watch-state.json"]);
const MAX_MESSAGE_LENGTH = 2000;
const HEADER = "## New pages for deletion";
// when the server's deletion channel is a forum, all notifications go into a
// single post with this title. the starter message is only sent when creating it.
const FORUM_POST_TITLE = "New pages for deletion";
const FORUM_STARTER_MESSAGE = "This post will notify future files that are candidates for deletion.";
// plain message sent when the category becomes empty again.
const ALL_DELETED_MESSAGE = "all files have been deleted. congrats!";

function buildRemainingSummary(count, wikiConfig, categoryTitle) {
    const categoryUrl = wikiConfig && categoryTitle ? pageUrl(categoryTitle, "", wikiConfig) : null;
    const label = "candidates for deletion";
    return `${count} files are remaining ${categoryUrl ? `[${label}](<${categoryUrl}>)` : label}`;
}

const warnedMissingWiki = new Set();

function getDefaultWiki(guildId) {
    const wikiKey = getDeletionWiki(guildId);
    const configured = getServerWiki(guildId, wikiKey);
    if (configured) {
        warnedMissingWiki.delete(String(guildId));
        return configured;
    }
    if (!warnedMissingWiki.has(String(guildId))) {
        warnedMissingWiki.add(String(guildId));
        console.error(`deletionWatch: wiki "${wikiKey}" is not in the wiki catalogue of ${guildId}; pick one in /panel or add it.`);
    }
    return null;
}

function getDeletionChannelId(guildId) {
    return getWatcherChannel(guildId, "deletion");
}

// normalizes a configured role (an id, a "<@&id>" mention, ...) to the
// "<@&id>" form; returns null when nothing is configured.
function normalizeRolePing(value) {
    const raw = String(value || "").trim();
    if (!raw) return null;
    if (raw.includes("<@&")) return raw;
    return `<@&${raw}>`;
}

function rolePingId(rolePing) {
    return rolePing?.match(/\d+/)?.[0] || null;
}

function buildHeader(rolePing) {
    return rolePing ? `${HEADER}\n-# ${rolePing}` : HEADER;
}

// --- state file ---

// state shape (one entry per server, so several servers can watch at once):
// {
//   guilds: {
//     "<guildId>": {
//       wikiKey: string | null,        // api endpoint + category the members came from
//       members: string[],            // wiki titles from the previous check
//       forumThreadId: string | null, // forum post to post into, when the channel is a forum
//       messages: [{ id, channelId, units: [{ title, text, struck }] }],
//     }
//   }
// }
// `messages` tracks messages the bot sent, so deleted candidates can be
// struck through (||~~...~~||) by editing those messages afterwards. an old
// single-server file (members at the root) is read as the upload server's entry.

function parseStateEntry(parsed) {
    if (!Array.isArray(parsed?.members)) return null;
    const messages = Array.isArray(parsed.messages)
        ? parsed.messages.map(message => ({
            id: String(message?.id || ""),
            channelId: message?.channelId ? String(message.channelId) : null,
            units: Array.isArray(message?.units)
                ? message.units.map(unit => ({
                    title: String(unit?.title || ""),
                    text: String(unit?.text || ""),
                    struck: Boolean(unit?.struck),
                }))
                : [],
        })).filter(message => message.id)
        : [];
    return {
        members: parsed.members.map(String),
        forumThreadId: parsed.forumThreadId ? String(parsed.forumThreadId) : null,
        messages,
        wikiKey: parsed.wikiKey ? String(parsed.wikiKey) : null,
        ...(parsed.pendingAllDeleted ? { pendingAllDeleted: true } : {}),
    };
}

// returns { "<guildId>": state }.
function loadStates() {
    try {
        const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
        if (parsed?.guilds && typeof parsed.guilds === "object" && !Array.isArray(parsed.guilds)) {
            const states = {};
            for (const [guildId, entry] of Object.entries(parsed.guilds)) {
                const state = parseStateEntry(entry);
                if (state) states[String(guildId)] = state;
            }
            return states;
        }
        // legacy single-server file: the watcher used to run only in the
        // upload server, so its checkpoint belongs there.
        const legacy = parseStateEntry(parsed);
        if (legacy && UPLOAD?.guildId) return { [String(UPLOAD.guildId)]: legacy };
    } catch (err) {
        if (err.code !== "ENOENT") {
            console.warn("deletionWatch: failed to read state file, starting fresh:", err.message);
            // keep the unreadable file for diagnosis instead of overwriting it.
            try {
                fs.renameSync(STATE_FILE, `${STATE_FILE}.corrupt-${Date.now()}`);
            } catch {}
        }
    }
    return {};
}

function saveStates(states) {
    try {
        writeStateFile(STATE_FILE, { guilds: states });
    } catch (err) {
        console.error("deletionWatch: failed to write state file:", err.message);
    }
}

// the members only belong together when wiki and category are unchanged.
function stateSource(wikiConfig, categoryTitle) {
    return `${wikiConfig.apiEndpoint}|${categoryTitle}`;
}

function isSameSource(state, source) {
    if (!state?.wikiKey) return false;
    const key = String(state.wikiKey);
    if (key === source) return true;
    const separator = source.indexOf("|");
    if (separator === -1) return false;
    const sourceApi = source.slice(0, separator);
    const sourceCategory = source.slice(separator + 1);
    // spaces and underscores are the same title to mediawiki, and the prefix is
    // optional, so states saved before the category form changed still match.
    const sameCategory = (title) => normalizeCategoryTitle(title) === normalizeCategoryTitle(sourceCategory);
    if (key.includes("|")) {
        const keySeparator = key.indexOf("|");
        return key.slice(0, keySeparator) === sourceApi && sameCategory(key.slice(keySeparator + 1));
    }
    // legacy files stored just the api endpoint: the category was fixed to
    // Category:Candidates_for_deletion back then, so match that explicitly.
    return key === sourceApi && sameCategory("Category:Candidates_for_deletion");
}

// --- wiki api ---

async function getCategoryMembers(wikiConfig, categoryTitle) {
    const members = [];
    let cmcontinue = null;

    // follow mediawiki continuation tokens so every member is collected; the
    // caller only commits the snapshot once this returns successfully.
    do {
        const params = new URLSearchParams({
            action: "query",
            list: "categorymembers",
            cmtitle: categoryTitle,
            cmlimit: "500",
            format: "json",
        });
        if (cmcontinue) params.set("cmcontinue", cmcontinue);

        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() },
            validateDestination: true,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);

        const json = await res.json();
        if (json.error) throw new Error(json.error.info || json.error.code || "MediaWiki error");
        if (!Array.isArray(json.query?.categorymembers)) {
            throw new Error("Unexpected MediaWiki response (no categorymembers)");
        }
        for (const member of json.query.categorymembers) {
            members.push({ title: member.title, ns: member.ns });
        }
        cmcontinue = json.continue?.cmcontinue || null;
    } while (cmcontinue);

    return members;
}

async function getDeletionReason(pageTitle, wikiConfig) {
    const url = pageUrl(pageTitle, "", wikiConfig);

    try {
        const res = await fetch(url, {
            headers: { "User-Agent": getBotUserAgent() },
            validateDestination: true,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);

        const $ = cheerio.load(await res.text());
        const reasonElement = $(".notice-template .doorswiki-deletion-reason").first();
        if (!reasonElement.length) return "No reason provided.";

        return inlineHtmlToDiscord(reasonElement.html(), wikiConfig.baseUrl) || "No reason provided.";
    } catch (err) {
        console.error(`deletionWatch: failed to fetch reason for "${pageTitle}":`, err.message);
        return "Could not fetch the reason from the page.";
    }
}

// --- markup conversion ---
// the reason arrives html-rendered from wikitext. convert the formatting we
// care about into discord markdown and flatten everything else to text.

function inlineHtmlToDiscord(html, baseUrl) {
    if (!html) return "";
    const $ = cheerio.load(html);

    function convertNode(node) {
        if (node.type === "text") return node.data;

        const children = (node.children || []).map(convertNode).join("");
        const trimmed = children.trim();

        switch (node.name) {
            case "b":
            case "strong":
                return trimmed ? `**${trimmed}**` : "";
            case "i":
            case "em":
                return trimmed ? `*${trimmed}*` : "";
            case "code":
            case "tt":
                return trimmed ? `\`${trimmed}\`` : "";
            case "s":
            case "del":
            case "strike":
                return trimmed ? `~~${trimmed}~~` : "";
            case "br":
                return " ";
            case "a": {
                let href = $(node).attr("href") || "";
                if (href && !/^https?:\/\//i.test(href)) {
                    try {
                        href = new URL(href, baseUrl).href;
                    } catch {
                        // keep href as-is
                    }
                }
                const text = trimmed.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
                return text && href ? `[${text}](<${href}>)` : children;
            }
            default:
                return children;
        }
    }

    let text = $("body").contents().map((_, node) => convertNode(node)).get().join("");

    // safety net: convert any literal mediawiki bold/italic markers that reach us unparsed.
    text = text
        .replace(/'''([^']+)'''/g, "**$1**")
        .replace(/''([^']+)''/g, "*$1*");

    return text.replace(/[ \t]+/g, " ").replace(/\n\s*/g, " ").trim();
}

// --- message formatting ---

function pageUrl(title, suffix, wikiConfig) {
    // same title-to-url shape as the rest of the bot: articlePath already
    // contains any /wiki/ segment or query template (e.g. /index.php?title=$1).
    const encoded = String(title)
        .split(":")
        .map(part => encodeURIComponent(part.replace(/ /g, "_")))
        .join(":");
    const template = String(wikiConfig.articlePath || "");
    const base = template.includes("$1")
        ? template.replace(/\$1/g, encoded)
        : `${template}${encoded}`;
    if (!suffix) return base;
    const normalizedSuffix = suffix.startsWith("?") && base.includes("?")
        ? `&${suffix.slice(1)}`
        : suffix;
    return `${base}${normalizedSuffix}`;
}

function displayTitle(title, ns) {
    // strip the namespace prefix for non-article pages (e.g. "File:Icon lighter2.png" -> "Icon lighter2.png").
    if (ns) {
        const index = title.indexOf(":");
        if (index !== -1) return title.slice(index + 1);
    }
    return title;
}

function isDefaultReason(reason) {
    return /^no reason provided\.?$/i.test(String(reason || "").trim());
}

function buildLine(member, reason, wikiConfig) {
    const display = displayTitle(member.title, member.ns);
    const link = `<${pageUrl(member.title, "", wikiConfig)}>`;
    const deleteLink = `<${pageUrl(member.title, "?action=delete", wikiConfig)}>`;
    const base = `* **[${display}](${link})** [(delete)](${deleteLink})`;
    return isDefaultReason(reason) ? base : `${base} — ${reason}`;
}

// entries are comma-separated; only the final message carries the suffix.
// returns [{ text, units }] so each sent message can be tracked for striking later.
function buildStaleReminderMessages(staleMembers, wikiConfig) {
    const entries = staleMembers.map(member => ({
        title: member.title,
        text: `[${displayTitle(member.title, member.ns)}](<${pageUrl(member.title, "", wikiConfig)}>)`,
    }));
    const suffix = " have not been deleted since the previous check.";

    const messages = [];
    let current = "";
    let currentUnits = [];
    for (const entry of entries) {
        const candidate = current ? `${current}, ${entry.text}` : entry.text;
        if (candidate.length + suffix.length > MAX_MESSAGE_LENGTH && current) {
            messages.push({ text: current, units: currentUnits });
            current = entry.text;
            currentUnits = [{ title: entry.title, text: entry.text, struck: false }];
        } else {
            current = candidate;
            currentUnits.push({ title: entry.title, text: entry.text, struck: false });
        }
    }
    if (current) {
        messages.push({ text: current + suffix, units: currentUnits });
    }
    return messages;
}

// items: [{ text, units }]. returns [{ content, units }] chunks; continuation
// chunks carry no ping/heading, just the lines.
function chunkItems(header, items) {
    const chunks = [];
    let currentText = header;
    let currentUnits = [];

    for (const item of items) {
        const candidate = `${currentText}\n${item.text}`;
        if (candidate.length <= MAX_MESSAGE_LENGTH) {
            currentText = candidate;
            currentUnits.push(...item.units);
        } else {
            chunks.push({ content: currentText, units: currentUnits });
            currentText = item.text;
            currentUnits = [...item.units];
        }
    }

    if (currentText) chunks.push({ content: currentText, units: currentUnits });
    return chunks;
}

// wraps the lines/links of candidates that disappeared from the category in
// ||~~...~~|| by editing the previously sent messages. returns the messages
// that still have unstruck units (fully struck ones are dropped from tracking).
async function strikeDeletedCandidates(target, messages, currentMemberSet, client, wikiConfig, categoryTitle) {
    const updated = [];

    for (const message of messages) {
        const units = message.units || [];
        const pending = units.filter(unit => !unit.struck && !currentMemberSet.has(unit.title));

        if (!pending.length) {
            if (units.some(unit => !unit.struck)) updated.push(message);
            continue;
        }

        try {
            // edit the message where it actually lives, not wherever the
            // watcher points now.
            let channel = target;
            if (message.channelId && message.channelId !== target.id && client) {
                channel = await client.channels.fetch(message.channelId).catch(() => null);
                if (!channel) {
                    updated.push(message);
                    continue;
                }
            }

            const fetched = await channel.messages.fetch(message.id);
            message.channelId = channel.id;

            let content = fetched.content;
            const struckNow = [];
            let summaryFallback = false;
            for (const unit of pending) {
                // idempotency: never double-wrap if a previous edit went through
                // but the strike wasn't persisted to the state file.
                if (content.includes(`||~~${unit.text}~~||`)) {
                    struckNow.push(unit);
                    continue;
                }
                if (content.includes(unit.text)) {
                    content = content.replace(unit.text, `||~~${unit.text}~~||`);
                    struckNow.push(unit);
                }
            }

            // discord rejects edits whose content exceeds the 2000 char limit.
            // when striking would push the message over the limit, overwrite
            // the whole message with a summary of the category instead.
            if (content.length > MAX_MESSAGE_LENGTH) {
                content = buildRemainingSummary(currentMemberSet.size, wikiConfig, categoryTitle);
                summaryFallback = true;
            }

            // an edit is a new send as far as mentions go: the stored content
            // can still hold mention text (a former ping role, wiki text like
            // "@everyone"), so never let it ping again.
            if (content !== fetched.content) await fetched.edit({ content, allowedMentions: { parse: [] } });
            if (summaryFallback) {
                units.forEach(unit => { unit.struck = true; });
            } else {
                struckNow.forEach(unit => { unit.struck = true; });
            }
        } catch (err) {
            if (err.code === 10008) {
                // the message is gone for good.
                console.warn(`deletionWatch: message ${message.id} no longer exists, dropping it from tracking.`);
                units.forEach(unit => { unit.struck = true; });
            } else {
                // transient failure: keep the record so the edit is retried.
                console.warn(`deletionWatch: could not edit message ${message.id}, will retry:`, err.message);
            }
        }

        if (units.some(unit => !unit.struck)) updated.push(message);
    }

    return updated;
}

// fetches the server's configured channel and, for forum channels, resolves
// the shared "New pages for deletion" post. returns null on failure (caller
// retries next check).
async function resolveTarget(client, state, guildId) {
    let channel;
    try {
        channel = await client.channels.fetch(getDeletionChannelId(guildId));
    } catch (err) {
        console.error("deletionWatch: failed to fetch channel:", err.message);
        return null;
    }

    // the destination must stay in the server that configured it.
    if (channel?.guildId && String(channel.guildId) !== String(guildId)) {
        console.error(`deletionWatch: channel ${channel.id} is not in server ${guildId}; skipping.`);
        return null;
    }

    if (channel?.type === ChannelType.GuildForum) {
        const post = await resolveForumPost(client, channel, {
            preferredId: state?.forumThreadId,
            title: FORUM_POST_TITLE,
            starterMessage: FORUM_STARTER_MESSAGE,
            label: "deletionWatch"
        });
        if (!post) return null;
        return { target: post, forumThreadId: post.id };
    }

    return { target: channel, forumThreadId: state?.forumThreadId };
}

// --- main check ---

async function checkForNewCandidates(client, guildId = UPLOAD?.guildId) {
    const id = guildId ? String(guildId) : null;
    if (!id) {
        console.error("deletionWatch: no server to check.");
        return;
    }

    const wikiConfig = getDefaultWiki(id);
    if (!wikiConfig) return;
    const categoryTitle = getDeletionCategory(id);

    let members;
    try {
        members = await getCategoryMembers(wikiConfig, categoryTitle);
    } catch (err) {
        console.error("deletionWatch: failed to fetch category members:", err.message);
        return;
    }

    const titles = members.map(member => member.title);
    const currentMemberSet = new Set(titles);
    const states = loadStates();
    const state = states[id] || null;
    const source = stateSource(wikiConfig, categoryTitle);
    // a different wiki or category starts a fresh baseline, so notices from
    // the old source are neither struck nor suppressed by the new one.
    const sameWiki = isSameSource(state, source);
    const previousMembers = sameWiki ? state.members : null; // null = fresh deployment
    let trackedMessages = sameWiki ? state.messages : [];

    const persist = (memberTitles, forumThreadId, messages, pendingAllDeleted = false) => {
        states[id] = {
            wikiKey: source,
            members: memberTitles,
            forumThreadId: forumThreadId || null,
            messages: messages || [],
            ...(pendingAllDeleted ? { pendingAllDeleted: true } : {})
        };
        saveStates(states);
    };

    // no state file means a fresh deployment: every current member counts as new,
    // so the first check is sent immediately instead of seeding silently.
    const previous = new Set(previousMembers || []);
    const newMembers = members.filter(member => !previous.has(member.title));

    const rolePing = normalizeRolePing(getDeletionRoleId(id));
    const roleId = rolePingId(rolePing);
    // mentions are disabled so wiki text can't ping anyone; only the configured
    // role may be mentioned, and even then the message is sent silently.
    const allowedMentions = roleId ? { parse: [], roles: [roleId] } : { parse: [] };
    const sendOptions = rolePing ? { flags: [MessageFlags.SuppressNotifications] } : {};

    const hasPendingStrike = trackedMessages.some(message =>
        message.units.some(unit => !unit.struck && !currentMemberSet.has(unit.title))
    );

    if (newMembers.length === 0) {
        // a restored pending flag only retries the notice for its original source.
        const wantsAllDeleted = members.length === 0 && (Boolean(sameWiki && state?.pendingAllDeleted) || previousMembers?.length > 0);
        // nothing to announce or strike: quiet check, just refresh member list.
        if (!wantsAllDeleted && !hasPendingStrike) {
            persist(titles, state?.forumThreadId, trackedMessages);
            return;
        }

        const resolved = await resolveTarget(client, state, id);
        if (!resolved) {
            persist(titles, state?.forumThreadId, trackedMessages, wantsAllDeleted);
            return;
        }
        let allDeletedDelivered = !wantsAllDeleted;
        if (resolved.target.isTextBased()) {
            trackedMessages = await strikeDeletedCandidates(resolved.target, trackedMessages, currentMemberSet, client, wikiConfig, categoryTitle);
            if (wantsAllDeleted) {
                try {
                    await resolved.target.send({
                        content: ALL_DELETED_MESSAGE,
                        allowedMentions: { parse: [] },
                    });
                    allDeletedDelivered = true;
                } catch (err) {
                    console.error("deletionWatch: failed to send all-deleted message:", err.message);
                }
            }
        }
        persist(titles, resolved.forumThreadId, trackedMessages, wantsAllDeleted && !allDeletedDelivered);
        return;
    }

    const items = [];
    for (const member of newMembers) {
        const reason = await getDeletionReason(member.title, wikiConfig);
        let line = buildLine(member, reason, wikiConfig);
        if (line.length > MAX_MESSAGE_LENGTH) line = `${line.slice(0, MAX_MESSAGE_LENGTH - 3)}...`;
        items.push({
            text: line,
            units: [{ title: member.title, text: line.replace(/^\*\s+/, ""), struck: false }],
        });
    }

    const resolved = await resolveTarget(client, state, id);
    if (!resolved) return; // state isn't saved, so the next check retries

    const { target, forumThreadId } = resolved;
    if (!target.isTextBased()) {
        console.error("deletionWatch: configured channel is missing or not text-based.");
        // don't advance the baseline: these candidates were never announced.
        return;
    }

    // strike through deleted candidates in the previously sent messages first,
    // so edits land before the new announcement.
    if (hasPendingStrike) {
        trackedMessages = await strikeDeletedCandidates(target, trackedMessages, currentMemberSet, client, wikiConfig, categoryTitle);
    }

    // candidates whose announcement Discord did not accept stay "new" for
    // the next check instead of being silently marked as observed.
    const undelivered = new Set();
    for (const chunk of chunkItems(buildHeader(rolePing), items)) {
        try {
            const message = await target.send({ content: chunk.content, allowedMentions, ...sendOptions });
            if (message?.id) trackedMessages.push({ id: message.id, channelId: message.channelId, units: chunk.units });
            else chunk.units.forEach(unit => undelivered.add(unit.title));
        } catch (err) {
            console.error("deletionWatch: failed to send message:", err.message);
            chunk.units.forEach(unit => undelivered.add(unit.title));
        }
    }

    // candidates from the previous check that are still in the category (files and articles).
    // sent after the announcement, without role ping or heading.
    const staleMembers = members.filter(member => previous.has(member.title));
    for (const staleMessage of buildStaleReminderMessages(staleMembers, wikiConfig)) {
        try {
            const message = await target.send({ content: staleMessage.text, allowedMentions: { parse: [] } });
            if (message?.id) trackedMessages.push({ id: message.id, channelId: message.channelId, units: staleMessage.units });
        } catch (err) {
            console.error("deletionWatch: failed to send stale reminder:", err.message);
        }
    }

    // save state only after the announcement was attempted so a failure retries next check.
    // a candidate Discord rejected is left out of the baseline, so it is new again.
    persist(
        undelivered.size > 0 ? titles.filter(title => !undelivered.has(title)) : titles,
        forumThreadId,
        trackedMessages
    );
}

function startDeletionWatch(client) {
    // one scheduler for every server the bot is in: each server's own interval
    // decides when its check is due, and /admin changes (channel, interval,
    // enabled, wiki, category, ping role) apply without a restart - even when
    // nothing was configured at startup.
    const lastChecked = new Map();
    const loop = async () => {
        try {
            for (const guildId of client.guilds.cache.keys()) {
                if (!getDeletionChannelId(guildId)) continue;
                if (!getServerFeature(guildId, "deletionWatch")) continue;
                const interval = Math.min(
                    2 ** 31 - 1,
                    Math.max(60 * 1000, Number(getWatcherInterval(guildId, "deletion")) || 5 * 60 * 1000)
                );
                if (Date.now() - (lastChecked.get(guildId) || 0) < interval) continue;
                lastChecked.set(guildId, Date.now());
                try {
                    await checkForNewCandidates(client, guildId);
                } catch (error) {
                    console.error(`deletionWatch: check failed for ${guildId}:`, error.message);
                }
            }
        } catch (error) {
            console.error("deletionWatch: scheduler failed:", error.message);
        } finally {
            setTimeout(loop, TICK_MS);
        }
    };
    loop();
    console.log("deletionWatch: watching the configured deletion categories.");
}

// the deletion watcher settings editor belongs to the watcher.
registerPanelModal("deletionwatcher", (guild, {
    modal,
    minutesValue,
    isSelectableDeletionChannel,
    DELETION_CHANNEL_TYPES
}) => {
    const catalogue = getServerWikis(guild.id);
    const deletionRoleId = String(getDeletionRoleId(guild.id) || "").match(/\d+/)?.[0] || "";
    const deletionChannelId = getWatcherChannel(guild.id, "deletion") || "";
    const deletionLabels = [];
    if (Object.keys(catalogue).length > 0) {
        const currentDeletionWiki = resolveWikiKey(guild.id, getDeletionWiki(guild.id));
        deletionLabels.push(
            new LabelBuilder().setLabel("Wiki to watch").setStringSelectMenuComponent(
                new StringSelectMenuBuilder()
                    .setCustomId("deletionWiki")
                    .setPlaceholder("Pick a wiki")
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setRequired(false)
                    .addOptions(Object.entries(catalogue).slice(0, 25).map(([key, wiki]) => ({
                        label: String(wiki.name).slice(0, 100),
                        value: key,
                        default: key === currentDeletionWiki
                    })))
            )
        );
    }
    deletionLabels.push(
        new LabelBuilder().setLabel("Deletion category").setDescription("Empty = Candidates for deletion").setTextInputComponent(
            textInput({
                id: "deletionCategory",
                value: getServerConfig(guild.id).deletionCategory || "",
                placeholder: formatCategoryName(getDeletionCategory(guild.id))
            })
        ),
        new LabelBuilder().setLabel("Ping role").setDescription("Mentioned silently in deletion notices").setRoleSelectMenuComponent(
            new RoleSelectMenuBuilder()
                .setCustomId("deletionRole")
                .setMinValues(0)
                .setMaxValues(1)
                .setRequired(false)
                .setDefaultRoles(...(deletionRoleId ? [deletionRoleId] : []))
        ),
        new LabelBuilder().setLabel("Deletion watcher channel").setDescription("Where deletion notices are posted").setChannelSelectMenuComponent(
            new ChannelSelectMenuBuilder()
                .setCustomId("deletionChannelId")
                .setChannelTypes(...DELETION_CHANNEL_TYPES)
                .setMinValues(0)
                .setMaxValues(1)
                .setRequired(false)
                .setDefaultChannels(...(isSelectableDeletionChannel(guild, deletionChannelId) ? [deletionChannelId] : []))
        ),
        new LabelBuilder().setLabel("Deletion check interval (minutes)").setTextInputComponent(
            textInput({ id: "deletionIntervalMinutes", value: minutesValue(getWatcherInterval(guild.id, "deletion")) })
        )
    );
    modal.setTitle("Deletion watcher").addLabelComponents(deletionLabels);
    return modal;
});

module.exports = {
    startDeletionWatch,
    checkForNewCandidates,
    inlineHtmlToDiscord,
    buildLine,
    displayTitle,
    chunkItems,
    normalizeRolePing,
    buildHeader,
    isDefaultReason,
    resolveForumPost,
    ensureOpen,
    buildStaleReminderMessages,
    strikeDeletedCandidates,
    buildRemainingSummary,
    loadStates,
    saveStates,
    stateSource,
    isSameSource,
    getDeletionChannelId,
};
