// periodically watches the wiki's talk namespaces (except User talk, Blog talk
// and User blog talk) for new topics and mirrors
// only the opening post of each topic to a discord channel.
//
// how it works:
//   1. on bot ready (and then every TALK_CHECK_INTERVAL_MS), it asks the
//      mediawiki API for recent changes in every talk namespace (discovered
//      from siteinfo, excluding User talk, Blog talk and User blog talk).
//      changes tagged
//      `discussiontools-newtopic` — or whose edit summary is a "new section"
//      summary — are new topics. replies (`discussiontools-reply`) are ignored.
//   2. processed recent-change ids are stored in a gitignored state file, so a
//      topic is only announced once. the query overlaps the previous check by
//      a minute to cope with recent changes being inserted slightly out of order.
//      on a fresh deployment (no state file), only topics from the last 15
//      minutes are considered, so a restart doesn't spam old discussions.
//   3. the revision that created the topic is fetched by id. because parsing
//      happens at that exact revision, replies added later never leak in, even
//      if the bot is running behind.
//   4. the topic's section wikitext is converted to discord markdown, images
//      are attached with an alt text (falling back to the file name), and the
//      signature date is converted to a discord `<t:unix:F>` timestamp.
//   5. the message is sent through a webhook so the author's name and wiki
//      profile avatar can be used as per-message overrides.

const fs = require("fs");
const { AttachmentBuilder, ChannelType, LabelBuilder, StringSelectMenuBuilder } = require("discord.js");

const { fetch, encodeWikiTitle } = require("../utils/index.js");
const { resolveStateFile, writeStateFile } = require("../utils/state.js");
const { getUserProfile } = require("../user.js");
const { getBotUserAgent } = require("../../bot/name.js");
const { registerPanelModal } = require("../../bot/panel/registry.js");
const { textInput } = require("../../bot/panel/fields.js");
const { TALK_WIKI, UPLOAD } = require("../../config.js");
const { getServerFeature, getServerWiki, getServerWikis, getWatcherChannel, getWatcherInterval, getTalkWikis } = require("../serverConfig.js");
const { resolveForumPost } = require("./watchers.js");

// mediawiki convention: even namespaces are subject pages, odd ones are their
// talk pages. user talk (3), blog talk and user blog talk are deliberately
// excluded.
const EXCLUDED_TALK_NAMESPACES = new Set([3]);
const EXCLUDED_TALK_NAMESPACE_NAMES = new Set(["blog talk", "user blog talk"]);
const FALLBACK_TALK_NAMESPACES = [1, 5, 7, 9, 11, 13, 15];
const NAMESPACE_CACHE_MS = 60 * 60 * 1000;
// apiEndpoint -> { ids, expiresAt }, so each wiki keeps its own discovery result.
const talkNamespacesCache = new Map();

const STATE_FILE = resolveStateFile("talk-watch-state.json", ["talk-watch-state.json"]);
const MAX_MESSAGE_LENGTH = 2000;
const MAX_PROCESSED_IDS = 500;
const MAX_ATTACHMENTS = 10;
// the ten-file cap is not a byte budget: bound each download and the whole post.
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_ATTACHMENTS_TOTAL_BYTES = 20 * 1024 * 1024;
const OVERLAP_MS = 60 * 1000;
const FRESH_DEPLOYMENT_WINDOW_MS = 15 * 60 * 1000;
const WEBHOOK_NAME = "Talk Page Watcher (Fih bot)";
const FORUM_POST_TITLE = "Talk page watcher";
const FORUM_STARTER_MESSAGE = "New topics from the wiki's talk pages will be posted here.";
const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
];

// the first scan's lower bound is kept across failed retries: recomputing it
// from Date.now() would slide the window forward and drop topics.
let freshScanStartMs = null;

function getTalkChannelId() {
    return getWatcherChannel(UPLOAD?.guildId, "talk");
}

// --- state file ---

// {
//   webhookId, forumThreadId, lastCheck: ISO timestamp,
//   processedIds: string[],               // delivered topic ids
//   processedTimestamps: { [id]: ms },    // when each id was delivered (replay window)
//   endpoints: { [wikiKey]: apiEndpoint } // where each id set came from
// }
// `fresh` is runtime-only (it's not saved): true when there's no usable state
// file yet, meaning the watcher should limit its first check to a short window.
function getReplayWindowStartMs(state) {
    const lastCheckMs = Date.parse(state?.lastCheck);
    return Number.isFinite(lastCheckMs) ? lastCheckMs - OVERLAP_MS : null;
}

// keeps every delivered ID whose topic is still within the replay window so a
// held checkpoint can never cause successful deliveries to be replayed.
function pruneProcessedIds(state, windowStartMs = getReplayWindowStartMs(state)) {
    const ids = Array.isArray(state?.processedIds) ? [...new Set(state.processedIds.map(String))] : [];
    const timestamps = state?.processedTimestamps && typeof state.processedTimestamps === "object"
        ? { ...state.processedTimestamps }
        : {};

    const inWindow = [];
    const outsideWindow = [];
    for (const id of ids) {
        const ts = Number(timestamps[id]);
        if (Number.isFinite(windowStartMs) && Number.isFinite(ts) && ts >= windowStartMs) {
            inWindow.push(id);
        } else {
            outsideWindow.push(id);
        }
    }

    const keptOutside = outsideWindow.slice(-MAX_PROCESSED_IDS);
    const keptSet = new Set([...keptOutside, ...inWindow]);
    state.processedIds = ids.filter(id => keptSet.has(id));
    for (const key of Object.keys(timestamps)) {
        if (!keptSet.has(key)) delete timestamps[key];
    }
    state.processedTimestamps = timestamps;
    return state;
}

function loadState() {
    try {
        const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
        const fresh = !(parsed && typeof parsed === "object"
            && (typeof parsed.lastCheck === "string" || Array.isArray(parsed.processedIds)));
        const loaded = {
            webhookId: parsed?.webhookId ? String(parsed.webhookId) : null,
            forumThreadId: parsed?.forumThreadId ? String(parsed.forumThreadId) : null,
            processedIds: Array.isArray(parsed?.processedIds)
                ? parsed.processedIds.map(String)
                : [],
            processedTimestamps: parsed?.processedTimestamps && typeof parsed.processedTimestamps === "object" && !Array.isArray(parsed.processedTimestamps)
                ? Object.fromEntries(Object.entries(parsed.processedTimestamps).map(([k, v]) => [String(k), Number(v)]).filter(([, v]) => Number.isFinite(v)))
                : {},
            // wikiKey -> api endpoint its processed ids were recorded for.
            endpoints: parsed?.endpoints && typeof parsed.endpoints === "object" && !Array.isArray(parsed.endpoints)
                ? Object.fromEntries(Object.entries(parsed.endpoints).map(([key, value]) => [String(key), String(value)]))
                : {},
            lastCheck: typeof parsed?.lastCheck === "string" ? parsed.lastCheck : null,
            fresh,
        };
        return pruneProcessedIds(loaded);
    } catch (err) {
        if (err.code !== "ENOENT") {
            console.warn("talkWatch: failed to read state file, starting fresh:", err.message);
            // keep the unreadable file for diagnosis instead of overwriting it.
            try {
                fs.renameSync(STATE_FILE, `${STATE_FILE}.corrupt-${Date.now()}`);
            } catch {}
        }
        return { webhookId: null, forumThreadId: null, processedIds: [], processedTimestamps: {}, endpoints: {}, lastCheck: null, fresh: true };
    }
}

function saveState(state) {
    const data = {
        webhookId: state.webhookId || null,
        forumThreadId: state.forumThreadId || null,
        processedIds: (pruneProcessedIds(state).processedIds || []),
        // kept so the replay-window retention still works after a restart.
        processedTimestamps: state.processedTimestamps || {},
        endpoints: state.endpoints || {},
        lastCheck: state.lastCheck || null,
    };
    try {
        writeStateFile(STATE_FILE, data);
    } catch (err) {
        console.error("talkWatch: failed to write state file:", err.message);
    }
}

// --- wiki api ---

// discovers the wiki's talk namespaces from siteinfo so custom talk namespaces
// are included automatically. cached for an hour. an API failure fails the scan
// (see the catch); only an empty answer falls back to the built-ins.
async function getTalkNamespaces(wikiConfig) {
    const cached = talkNamespacesCache.get(wikiConfig.apiEndpoint);
    if (cached?.ids && Date.now() < cached.expiresAt) {
        return cached.ids;
    }
    try {
        const params = new URLSearchParams({
            action: "query",
            meta: "siteinfo",
            siprop: "namespaces",
            format: "json",
        });
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() },
            validateDestination: true,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        const json = await res.json();
        if (json.error) throw new Error(json.error.info || json.error.code || "MediaWiki error");
        if (!json.query?.namespaces || typeof json.query.namespaces !== "object" || Array.isArray(json.query.namespaces)) {
            throw new Error("Unexpected MediaWiki response (no namespaces)");
        }
        const namespaces = json.query.namespaces;
        const ids = Object.values(namespaces)
            .filter(namespace => {
                const id = Number(namespace.id);
                const canonical = String(namespace.canonical || "").trim().toLowerCase();
                return Number.isInteger(id) && id > 0 && id % 2 === 1
                    && !EXCLUDED_TALK_NAMESPACES.has(id)
                    && !EXCLUDED_TALK_NAMESPACE_NAMES.has(canonical);
            })
            .map(namespace => Number(namespace.id))
            .sort((left, right) => left - right);
        if (ids.length) {
            talkNamespacesCache.set(wikiConfig.apiEndpoint, { ids, expiresAt: Date.now() + NAMESPACE_CACHE_MS });
            return ids;
        }
    } catch (err) {
        // A fallback scan would look complete while missing custom namespaces,
        // letting the checkpoint skip their changes. Fail the scan instead; the
        // next retry discovers them again.
        console.warn("talkWatch: failed to discover talk namespaces:", err.message);
        throw err;
    }
    return FALLBACK_TALK_NAMESPACES;
}

function isNewTopic(change) {
    const tags = Array.isArray(change.tags) ? change.tags : [];
    if (tags.includes("discussiontools-reply")) return false;
    if (tags.includes("discussiontools-newtopic")) return true;
    // fallback for topics started in a plain wikitext editor: mediawiki's
    // standard summary for those is "/* Section */ new section".
    return /\/\*[\s\S]*?\*\/\s*new section\b/i.test(String(change.comment || ""));
}

function sectionNameFromSummary(change) {
    const match = String(change.comment || "").match(/\/\*\s*([\s\S]*?)\s*\*\/\s*new section\b/i);
    if (!match) return null;
    return decodeEntities(match[1]).replace(/\s+/g, " ").trim() || null;
}

function sectionNameFromRevision(wikitext) {
    const headings = [...String(wikitext || "").matchAll(/^(={2,6})\s*(.*?)\s*\1\s*$/gm)]
        .map(match => ({ level: match[1].length, name: cleanInline(match[2]) }));
    const topLevel = headings.filter(heading => heading.level === 2);
    return (topLevel.at(-1) || headings.at(-1))?.name || null;
}

function buildRecentChangesParams(namespaces, sinceMs = null) {
    const ids = Array.isArray(namespaces) && namespaces.length
        ? namespaces
        : FALLBACK_TALK_NAMESPACES;
    const params = new URLSearchParams({
        action: "query",
        list: "recentchanges",
        format: "json",
        rcnamespace: ids.join("|"),
        rctype: "edit|new",
        rcprop: "title|ids|timestamp|user|comment|tags",
        rclimit: "500",
    });

    // rcstart is the LOWER bound: with rcdir=newer, mediawiki returns changes
    // from rcstart up to now. using rcdir=older here would walk backwards from
    // that bound into months-old history instead of the recent window.
    let startMs = Date.now() - FRESH_DEPLOYMENT_WINDOW_MS;
    if (Number.isFinite(sinceMs)) startMs = sinceMs;
    params.set("rcstart", new Date(startMs).toISOString());
    params.set("rcdir", "newer");
    return params;
}

async function getNewTopicChanges(wikiConfig, wikiKey, state, sinceMs = null) {
    const namespaces = await getTalkNamespaces(wikiConfig);
    const baseParams = buildRecentChangesParams(namespaces, sinceMs);
    const processed = new Set(state.processedIds);
    const changes = [];
    let rccontinue = null;

    // drain every continuation page for the same window before advancing.
    do {
        const params = new URLSearchParams(baseParams);
        if (rccontinue) params.set("rccontinue", rccontinue);

        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() },
            validateDestination: true,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        const json = await res.json();
        if (json.error) throw new Error(json.error.info || json.error.code || "MediaWiki error");
        if (!Array.isArray(json.query?.recentchanges)) {
            throw new Error("Unexpected MediaWiki response (no recentchanges)");
        }
        changes.push(...json.query.recentchanges);
        rccontinue = json.continue?.rccontinue || null;
    } while (rccontinue);

    return changes
        .filter(isNewTopic)
        .filter(change => {
            const endpoint = String(wikiConfig.apiEndpoint || "");
            // new ids carry their source endpoint.
            if (processed.has(`${endpoint}|${change.rcid}`)) return false;
            // legacy ids are reused only when the endpoint they were recorded
            // for is still the one being queried.
            if (state.endpoints?.[wikiKey] === endpoint && processed.has(`${wikiKey}:${change.rcid}`)) return false;
            // plain ids predate multi-wiki support and belonged to the default wiki.
            if (state.endpoints?.[TALK_WIKI] === endpoint && processed.has(String(change.rcid))) return false;
            return true;
        })
        .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
}

function readRevisionText(revision) {
    const mainSlot = revision?.slots?.main;
    const wikitext = mainSlot?.["*"] ?? revision?.["*"];
    const textHidden = Object.hasOwn(revision || {}, "texthidden")
        || (mainSlot && Object.hasOwn(mainSlot, "texthidden"));
    const textAvailable = !textHidden && typeof wikitext === "string";
    return {
        wikitext: textAvailable ? wikitext : null,
        textAvailable,
    };
}

async function getRevision(wikiConfig, revid) {
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        prop: "revisions",
        revids: String(revid),
        rvprop: "content|ids|timestamp|user",
        rvslots: "main",
    });
    const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
        headers: { "User-Agent": getBotUserAgent() },
        validateDestination: true,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    const page = Object.values((await res.json()).query?.pages || {})[0];
    const revision = page?.revisions?.[0];
    if (!revision) return null;
    return {
        ...readRevisionText(revision),
        timestamp: revision.timestamp,
        user: revision.user,
        parentId: Number(revision.parentid) || null,
    };
}

// --- wikitext parsing ---

// decodes the entities mediawiki leaves in edit summaries and wikitext without
// running the text through an html parser, which would eat the `<url>` part of
// generated discord markdown links.
function decodeEntities(value) {
    return String(value ?? "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&");
}

function cleanInline(value) {
    return decodeEntities(value)
        .replace(/'{2,}/g, "")
        .replace(/\[\[|\]\]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeHeading(value) {
    return cleanInline(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

// returns only the wikitext of the topic's section at the revision that
// created it. later replies are on a different revision and can't appear here.
function extractSectionWikitext(wikitext, sectionName) {
    const wanted = normalizeHeading(sectionName);
    const rawWanted = cleanInline(sectionName).toLowerCase();
    if (!wanted && !rawWanted) return null;

    const lines = String(wikitext || "").split(/\r?\n/);
    const headings = [];
    lines.forEach((line, index) => {
        const match = line.match(/^(={2,6})\s*(.*?)\s*\1\s*$/);
        if (match) headings.push({ index, level: match[1].length, name: match[2] });
    });
    if (!headings.length) return null;

    // exact cleaned heading first, then the lossy normalized form (which maps
    // "A-B" and "AB" together), then a substring match. Prefer the last match
    // because newly added sections are appended to the bottom of a talk page.
    const findLast = predicate => {
        for (let i = headings.length - 1; i >= 0; i--) {
            if (predicate(headings[i])) return headings[i];
        }
        return null;
    };
    const section = findLast(h => cleanInline(h.name).toLowerCase() === rawWanted)
        || (wanted && findLast(h => normalizeHeading(h.name) === wanted))
        || (wanted && findLast(h => {
            const name = normalizeHeading(h.name);
            return name.includes(wanted) || wanted.includes(name);
        }));
    if (!section) return null;

    const next = headings.find(h => h.index > section.index && h.level <= section.level);
    return lines.slice(section.index + 1, next ? next.index : lines.length).join("\n").trim();
}

function extractAddedWikitext(previousWikitext, currentWikitext) {
    const previous = String(previousWikitext || "").split(/\r?\n/);
    const current = String(currentWikitext || "").split(/\r?\n/);
    if (!String(previousWikitext || "").trim()) return String(currentWikitext || "").trim() || null;

    let previousIndex = 0;
    const added = [];
    for (const line of current) {
        if (previousIndex < previous.length && line === previous[previousIndex]) {
            previousIndex += 1;
        } else {
            added.push(line);
        }
    }
    if (previousIndex !== previous.length) return null;
    return added.join("\n").trim() || null;
}

const MONTH_LOOKUP = new Map();
MONTHS.forEach((name, index) => {
    MONTH_LOOKUP.set(name.toLowerCase(), index);
    MONTH_LOOKUP.set(name.slice(0, 3).toLowerCase(), index);
});

// offsets in minutes from UTC for common signature timezones. CST is treated
// as US Central (wiki signatures are overwhelmingly US-centric); numeric
// offsets such as (UTC+2) and (GMT-05:00) are handled separately below.
const NAMED_OFFSETS = {
    UTC: 0, GMT: 0, Z: 0,
    EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360,
    PST: -480, PDT: -420, AKST: -540, AKDT: -480, HST: -600,
    WET: 0, WEST: 60, CET: 60, CEST: 120, EET: 120, EEST: 180,
    MSK: 180, IST: 330, JST: 540, KST: 540,
    AEST: 600, AEDT: 660, ACST: 570, ACDT: 630, NZST: 720, NZDT: 780,
};

function timezoneOffsetMinutes(token) {
    const value = String(token || "").trim().toUpperCase();
    if (!value) return 0;
    if (Object.prototype.hasOwnProperty.call(NAMED_OFFSETS, value)) return NAMED_OFFSETS[value];
    const match = value.match(/^(?:UTC|GMT)?\s*([+-])(\d{1,2})(?::?(\d{2}))?$/);
    if (match) {
        const sign = match[1] === "-" ? -1 : 1;
        return sign * (Number(match[2]) * 60 + Number(match[3] || 0));
    }
    return 0;
}

function partsToUnix(parts, offsetMinutes) {
    if (!parts || parts.month === undefined || parts.month < 0 || parts.month > 11) return null;
    let hour = parts.hour;
    if (parts.meridiem) {
        if (parts.meridiem === "PM" && hour < 12) hour += 12;
        if (parts.meridiem === "AM" && hour === 12) hour = 0;
    }
    if (parts.day < 1 || parts.day > 31 || hour > 23 || parts.minute > 59 || parts.second > 59) return null;

    const localMs = Date.UTC(parts.year, parts.month, parts.day, hour, parts.minute, parts.second);
    const local = new Date(localMs);
    // Date.UTC rolls invalid values over (e.g. month 13), so verify the parts.
    if (local.getUTCFullYear() !== parts.year
        || local.getUTCMonth() !== parts.month
        || local.getUTCDate() !== parts.day) return null;
    return Math.floor((localMs - offsetMinutes * 60 * 1000) / 1000);
}

// converts a wiki signature date into unix seconds, accepting mediawiki's
// default format as well as american and ISO-style dates. discord renders
// `<t:unix:F>` in each viewer's own timezone, so the signature's timezone
// abbreviation/offset is applied when computing the instant.
function parseSignatureTimestamp(raw, fallback) {
    const fallbackMs = Date.parse(fallback);
    const fallbackUnix = Number.isFinite(fallbackMs) ? Math.floor(fallbackMs / 1000) : null;

    let text = String(raw || "").trim();
    if (!text) return fallbackUnix;

    let offset = 0;
    const parenthesized = text.match(/\(([^)]+)\)\s*$/);
    if (parenthesized) {
        offset = timezoneOffsetMinutes(parenthesized[1]);
        text = text.slice(0, parenthesized.index).trim();
    } else {
        const trailing = text.match(/\s+([A-Z]{2,6}|(?:UTC|GMT)[+-]\d{1,2}(?::?\d{2})?)$/i);
        // AM/PM is the time's meridiem, not a timezone.
        if (trailing && !/^(?:AM|PM)$/i.test(trailing[1])) {
            offset = timezoneOffsetMinutes(trailing[1]);
            text = text.slice(0, trailing.index).trim();
        }
    }
    text = text.replace(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day)?[,. ]+/i, "");
    text = text.replace(/\s+at\s+/i, " ");

    // put time-first signatures (01:13, 20 November 2026 / 1:13 PM, November 20,
    // 2026) into date-first order so the patterns below handle both styles.
    const timeFirst = text.match(/^(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?),\s*(.+)$/i);
    if (timeFirst) text = `${timeFirst[2]} ${timeFirst[1]}`.trim();

    let parts = null;
    let m;

    // 20 November 2026, 01:13
    if (!parts) {
        m = text.match(/^(\d{1,2})\s+([A-Za-z]{3,12})\.?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
        if (m) {
            parts = {
                year: +m[3], month: MONTH_LOOKUP.get(m[2].toLowerCase()), day: +m[1],
                hour: +m[4], minute: +m[5], second: +(m[6] || 0), meridiem: m[7]?.toUpperCase(),
            };
        }
    }

    // November 20, 2026 01:13 (american month-first)
    if (!parts) {
        m = text.match(/^([A-Za-z]{3,12})\.?\s+(\d{1,2}),?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
        if (m) {
            parts = {
                year: +m[3], month: MONTH_LOOKUP.get(m[1].toLowerCase()), day: +m[2],
                hour: +m[4], minute: +m[5], second: +(m[6] || 0), meridiem: m[7]?.toUpperCase(),
            };
        }
    }

    // 11/20/2026 1:13 AM (american month-first, with a day-first guard)
    if (!parts) {
        m = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
        if (m) {
            const first = +m[1];
            const second = +m[2];
            const dayFirst = first > 12 && second <= 12;
            parts = {
                year: +m[3], month: dayFirst ? second - 1 : first - 1, day: dayFirst ? first : second,
                hour: +m[4], minute: +m[5], second: +(m[6] || 0), meridiem: m[7]?.toUpperCase(),
            };
        }
    }

    // 2026-11-20 01:13 / 2026-11-20T01:13:56
    if (!parts) {
        m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
        if (m) {
            parts = {
                year: +m[1], month: +m[2] - 1, day: +m[3],
                hour: +m[4], minute: +m[5], second: +(m[6] || 0),
            };
        }
    }

    if (parts) {
        const unix = partsToUnix(parts, offset);
        if (unix !== null) return unix;
    }

    // last resort for anything else. parse explicitly as UTC so the result
    // doesn't depend on the machine running the bot, then apply any offset.
    const asUtc = Date.parse(`${text} UTC`);
    const loose = Number.isFinite(asUtc) ? asUtc : Date.parse(text);
    return Number.isFinite(loose) ? Math.floor((loose - offset * 60 * 1000) / 1000) : fallbackUnix;
}

// signatures can use any of the formats parseSignatureTimestamp understands,
// not just mediawiki's default. the last date-like string in the section is
// the signature; the same regexes are used globally, so each is reset first.
const SIGNATURE_DATE_PATTERNS = [
    /\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?,\s*[A-Za-z]{3,12}\s+\d{1,2},?\s+\d{4}(?:\s*\([^)]*\))?/gi,
    /\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?,\s*\d{1,2}\s+[A-Za-z]{3,12}\s+\d{4}(?:\s*\([^)]*\))?/gi,
    /\d{1,2}\s+[A-Za-z]{3,12}\s+\d{4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?(?:\s*\([^)]*\))?/gi,
    /[A-Za-z]{3,12}\s+\d{1,2},?\s+\d{4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?(?:\s*\([^)]*\))?/gi,
    /\d{1,2}[/-]\d{1,2}[/-]\d{4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?(?:\s*\([^)]*\))?/gi,
    /\d{4}-\d{1,2}-\d{1,2}[T ,]+\d{1,2}:\d{2}(?::\d{2})?Z?(?:\s*\([^)]*\))?/gi,
];

function findSignatureDate(text) {
    let best = null;
    for (const pattern of SIGNATURE_DATE_PATTERNS) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(text)) !== null) {
            if (!best || match.index > best.index) {
                best = { index: match.index, value: match[0] };
            }
        }
    }
    return best;
}

// splits the opening post into its body and the signature's date. the
// signature is kept in wikitext (mediawiki expands ~~~~ on save), so any
// timezone the user chose is preserved instead of forcing UTC.
function extractSignatureAndBody(sectionWikitext, revisionTimestamp) {
    const signature = findSignatureDate(String(sectionWikitext || ""));
    const timestamp = signature ? signature.value.trim() : "";
    const unix = parseSignatureTimestamp(timestamp, revisionTimestamp);
    if (!signature) return { body: String(sectionWikitext || "").trim(), timestamp, unix };

    let cut = signature.index;
    // cut the signature off at its user link, not just at the timestamp, so
    // nothing like `[[User:X|X]] ([[User talk:X|talk]])` survives in the body.
    // `lastIndexOf` keeps an earlier user link in the actual post intact.
    const lookback = Math.max(0, cut - 1000);
    const before = String(sectionWikitext).slice(lookback, cut).toLowerCase();
    const starts = [
        before.lastIndexOf("[[user:"),
        before.lastIndexOf("[[special:contributions/"),
        before.lastIndexOf("[[user_talk:"),
    ].filter(index => index !== -1);
    if (starts.length) cut = lookback + Math.max(...starts);

    const body = String(sectionWikitext).slice(0, cut)
        .replace(/--*\s*~~~~?\s*$/, "")
        .trim();
    return { body, timestamp, unix };
}

function wikitextToDiscord(wikitext, wikiConfig) {
    let text = String(wikitext || "");
    text = text.replace(/<!--[\s\S]*?-->/g, "");
    // strip literal html before inserting discord links: otherwise the
    // `<...>` around a URL would be mistaken for an html tag and removed.
    text = text.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "");

    // pull file links out first so they become discord attachments, not links.
    const images = [];
    text = text.replace(/\[\[\s*(?:File|Image)\s*:\s*([^\]|]+)((?:\|[^\]]*)?)\]\]/gi, (_, rawName, rawParams) => {
        const fileName = String(rawName).trim();
        if (!fileName) return "";
        const params = String(rawParams).split("|").map(part => part.trim()).filter(Boolean);
        const altParam = params.find(part => /^alt\s*=/i.test(part));
        images.push({
            fileName,
            alt: altParam ? altParam.replace(/^alt\s*=\s*/i, "") : null,
        });
        return "";
    });

    text = text.replace(/\[\[([^\]|#]+)(#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_, rawTarget, fragment, rawLabel) => {
        const page = String(rawTarget).replace(/^:/, "").trim();
        if (!page) return "";
        const parts = page.split(":").map(part => encodeURIComponent(part.trim().replace(/ /g, "_")));
        const anchor = fragment ? `#${encodeURIComponent(String(fragment).slice(1).trim().replace(/ /g, "_"))}` : "";
        const label = cleanInline(rawLabel || page);
        return label ? `[${label}](<${buildWikiPageUrl(wikiConfig, parts.join(":"))}${anchor}>)` : "";
    });

    text = text.replace(/\[(https?:\/\/[^\s\]]+)(?:\s+([^\]]+))?\]/g, (_, url, rawLabel) => {
        const label = cleanInline(rawLabel || url);
        return label ? `[${label}](<${url}>)` : "";
    });

    text = text
        .replace(/'''([^']+)'''/g, "**$1**")
        .replace(/''([^']+)''/g, "*$1*");

    text = decodeEntities(text);
    text = text.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
    return { text, images };
}

async function buildAttachments(wikiConfig, images) {
    const files = [];
    let totalBytes = 0;
    for (const image of images.slice(0, MAX_ATTACHMENTS)) {
        const fileName = String(image.fileName).split(/[\\/]/).pop().trim();
        if (!fileName) continue;
        try {
            const params = new URLSearchParams({
                action: "query",
                format: "json",
                prop: "imageinfo",
                titles: `File:${fileName}`,
                iiprop: "url",
                iiurlwidth: "1024",
            });
            const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
                headers: { "User-Agent": getBotUserAgent() },
                validateDestination: true,
            });
            if (!res.ok) {
                console.warn(`talkWatch: could not look up "${fileName}": HTTP ${res.status}`);
                continue;
            }
            const json = await res.json();
            if (json.error) {
                console.warn(`talkWatch: could not look up "${fileName}": ${json.error.info || json.error.code}`);
                continue;
            }
            const page = Object.values(json.query?.pages || {})[0];
            const info = page?.imageinfo?.[0];
            const url = info?.thumburl || info?.url;
            if (!url) continue;

            const imageResponse = await fetch(url, { headers: { "User-Agent": getBotUserAgent() }, validateDestination: true });
            if (!imageResponse.ok) {
                imageResponse.body?.destroy?.();
                console.warn(`talkWatch: could not attach "${fileName}": HTTP ${imageResponse.status}`);
                continue;
            }
            const declared = Number(imageResponse.headers.get("content-length"));
            if (Number.isFinite(declared) && (declared > MAX_ATTACHMENT_BYTES || totalBytes + declared > MAX_ATTACHMENTS_TOTAL_BYTES)) {
                imageResponse.body?.destroy?.();
                console.warn(`talkWatch: skipping "${fileName}": ${declared} bytes is over the attachment limit.`);
                continue;
            }

            // read incrementally and stop as soon as either limit is crossed,
            // instead of buffering an unbounded body first.
            const chunks = [];
            let size = 0;
            let tooLarge = false;
            for await (const chunk of imageResponse.body) {
                size += chunk.length;
                if (size > MAX_ATTACHMENT_BYTES || totalBytes + size > MAX_ATTACHMENTS_TOTAL_BYTES) {
                    tooLarge = true;
                    break;
                }
                chunks.push(Buffer.from(chunk));
            }
            if (tooLarge) {
                console.warn(`talkWatch: skipping "${fileName}": over the attachment limit.`);
                continue;
            }
            totalBytes += size;

            const buffer = Buffer.concat(chunks);
            const alt = String(image.alt || "").trim() || fileName;
            files.push(
                new AttachmentBuilder(buffer)
                    .setName(fileName)
                    .setDescription(alt)
            );
        } catch (err) {
            console.warn(`talkWatch: could not attach "${fileName}":`, err.message);
        }
    }
    return files;
}

// --- discord target ---

async function resolveTarget(client, state) {
    let channel;
    try {
        channel = await client.channels.fetch(getTalkChannelId());
    } catch (err) {
        console.error("talkWatch: failed to fetch channel:", err.message);
        return null;
    }

    // the destination must stay in the upload server.
    if (channel?.guildId && String(channel.guildId) !== String(UPLOAD?.guildId)) {
        console.error(`talkWatch: channel ${channel.id} is not in the configured server; skipping.`);
        return null;
    }

    if (channel?.type === ChannelType.GuildForum) {
        const post = await resolveForumPost(client, channel, {
            preferredId: state.forumThreadId,
            title: FORUM_POST_TITLE,
            starterMessage: FORUM_STARTER_MESSAGE,
            label: "talkWatch"
        });
        if (!post) return null;
        // persist the verified post so later runs reuse it.
        state.forumThreadId = post.id;
        return { channel, threadId: post.id };
    }
    // a direct channel must not reuse a thread from a previous forum destination.
    return { channel, threadId: null };
}

// webhooks allow the per-message `username` / `avatarURL` overrides that a
// regular bot message can't use. the webhook is created once and its id is
// persisted so restarts reuse it. when the watcher channel changes, the stored
// webhook is moved to the new channel instead of being left behind and a new
// one being created.
async function resolveWebhook(client, channel, state) {
    if (state.webhookId) {
        try {
            const webhook = await client.fetchWebhook(state.webhookId);
            if (webhook?.channelId === channel.id) return webhook;
            try {
                return await webhook.edit({
                    channel,
                    reason: "Talk page watcher channel changed",
                });
            } catch (err) {
                // no fallback to a new webhook: retry the move on the next check.
                console.error("talkWatch: failed to move webhook to the new channel:", err.message);
                return null;
            }
        } catch (err) {
            console.warn("talkWatch: stored webhook not usable, looking for another:", err.message);
        }
    }

    try {
        const existing = (await channel.fetchWebhooks()).find(webhook =>
            webhook.name === WEBHOOK_NAME
            && (webhook.applicationId === client.application?.id || webhook.owner?.id === client.user?.id)
        );
        if (existing) {
            state.webhookId = existing.id;
            return existing;
        }
    } catch (err) {
        console.warn("talkWatch: could not list channel webhooks:", err.message);
    }

    try {
        const webhook = await channel.createWebhook({
            name: WEBHOOK_NAME,
            reason: "Talk page watcher notifications",
        });
        state.webhookId = webhook.id;
        return webhook;
    } catch (err) {
        console.error("talkWatch: failed to create webhook (needs Manage Webhooks permission):", err.message);
        return null;
    }
}

// --- message building ---

function buildMessage({ sectionName, body, unix, sectionUrl, pageLabel, talkPageUrl }) {
    const build = ({ heading = sectionName, includePageLink = true } = {}) => {
        const header = `## ${heading}\n`;
        const parts = [`[Reply here](<${sectionUrl}>)`];
        if (includePageLink && pageLabel && talkPageUrl) parts.push(`[${pageLabel}](<${talkPageUrl}>)`);
        if (unix) parts.push(`<t:${unix}:F>`);
        const footer = `\n-# ${parts.join(" · ")}`;
        const maxBody = Math.max(0, MAX_MESSAGE_LENGTH - header.length - footer.length - 3);
        let content = String(body || "");
        if (content.length > maxBody) {
            content = content.slice(0, maxBody).replace(/\s+\S*$/, "") + "...";
        }
        return `${header}${content}${footer}`.trim();
    };

    const message = build();
    if (message.length <= MAX_MESSAGE_LENGTH) return message;

    // the heading or footer alone can exceed the limit: retry compactly,
    // without the optional page link and with a bounded heading.
    const compact = build({ heading: String(sectionName).slice(0, 80), includePageLink: false });
    if (compact.length <= MAX_MESSAGE_LENGTH) return compact;

    // final guard: never hand Discord a payload over the limit.
    return compact.length > MAX_MESSAGE_LENGTH
        ? `${compact.slice(0, MAX_MESSAGE_LENGTH - 3)}...`
        : compact;
}

function discordUsername(name) {
    return String(name || "Anonymous").replace(/[\r\n]+/g, " ").trim().slice(0, 32) || "Anonymous";
}

function buildWikiPageUrl(wikiConfig, encodedTitle) {
    const path = String(wikiConfig?.articlePath || "");
    if (path.includes("$1")) return path.replace("$1", () => encodedTitle);
    return `${path}${encodedTitle}`;
}

function sectionUrl(pageTitle, sectionName, wikiConfig) {
    const anchor = encodeURIComponent(sectionName.replace(/ /g, "_"));
    return `${buildWikiPageUrl(wikiConfig, encodeWikiTitle(pageTitle))}#${anchor}`;
}

function talkPageUrl(pageTitle, wikiConfig) {
    return buildWikiPageUrl(wikiConfig, encodeWikiTitle(pageTitle));
}

function displayPageName(pageTitle) {
    const title = String(pageTitle || "");
    return title.replace(/^Talk\s*:/i, "").trim() || title;
}

function markChangeProcessed(state, wikiConfig, change, sinceMs) {
    const processedId = `${wikiConfig.apiEndpoint}|${change.rcid}`;
    const changeMs = Date.parse(change.timestamp);
    state.processedIds.push(processedId);
    state.processedTimestamps = state.processedTimestamps || {};
    state.processedTimestamps[processedId] = Number.isFinite(changeMs) ? changeMs : Date.now();
    pruneProcessedIds(state, sinceMs);
    saveState(state);
}

// --- main check ---

async function checkForNewTopics(client) {
    const wikiKeys = getTalkWikis(UPLOAD?.guildId);
    if (wikiKeys.length === 0) {
        console.error("talkWatch: no wiki configured, skipping check.");
        return;
    }

    const state = loadState();
    // capture the scan start so the checkpoint never moves past changes that a
    // slow wiki query didn't cover yet.
    const scanStartedAt = new Date().toISOString();
    // one shared time window for every watched wiki.
    const lastCheckMs = Date.parse(state.lastCheck);
    const hasCheckpoint = !state.fresh && Number.isFinite(lastCheckMs);
    // Retain the first scan's lower bound across failed retries until a
    // complete query succeeds; Date.now() would otherwise slide the window.
    if (!hasCheckpoint && freshScanStartMs === null) {
        freshScanStartMs = Date.now() - FRESH_DEPLOYMENT_WINDOW_MS;
    }
    const sinceMs = hasCheckpoint ? lastCheckMs - OVERLAP_MS : freshScanStartMs;

    const pending = [];
    let hadFailure = false;
    for (const wikiKey of wikiKeys) {
        const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
        if (!wikiConfig) continue;
        try {
            const changes = await getNewTopicChanges(wikiConfig, wikiKey, state, sinceMs);
            // remember the endpoint a wiki's legacy ids belong to. once
            // recorded it is not overwritten: after a move to another endpoint
            // those ids must stay attributed to the old one.
            state.endpoints = state.endpoints || {};
            if (!state.endpoints[wikiKey]) state.endpoints[wikiKey] = wikiConfig.apiEndpoint;
            if (changes.length) pending.push({ wikiKey, wikiConfig, changes });
        } catch (err) {
            hadFailure = true;
            console.error(`talkWatch: failed to fetch recent changes for ${wikiKey}:`, err.message);
        }
    }

    let deliveryFailed = false;
    if (pending.length > 0) {
        const resolved = await resolveTarget(client, state);
        if (!resolved) {
            saveState(state); // keep webhook/forum ids, but allow a retry next check
            return;
        }
        const webhook = await resolveWebhook(client, resolved.channel, state);
        if (!webhook) {
            saveState(state);
            return;
        }

        for (const { wikiKey, wikiConfig, changes } of pending) {
            for (const change of changes) {
                let sectionName = sectionNameFromSummary(change);

                try {
                    const revision = await getRevision(wikiConfig, change.revid);
                    if (!revision) {
                        deliveryFailed = true;
                        continue;
                    }
                    if (!revision.textAvailable) {
                        console.warn(`talkWatch: skipping topic "${sectionName || change.title}" on ${change.title}: revision ${change.revid} text is unavailable.`);
                        markChangeProcessed(state, wikiConfig, change, sinceMs);
                        continue;
                    }
                    const isTaggedNewTopic = change.tags?.includes("discussiontools-newtopic");
                    let sectionWikitext;
                    if (isTaggedNewTopic) {
                        sectionWikitext = sectionName
                            ? extractSectionWikitext(revision.wikitext, sectionName)
                            : null;
                        if (!sectionName || sectionWikitext === null) {
                            let previousWikitext = "";
                            if (revision.parentId) {
                                const parent = await getRevision(wikiConfig, revision.parentId);
                                if (!parent?.textAvailable) {
                                    console.warn(`talkWatch: skipping topic "${sectionName || change.title}" on ${change.title}: parent revision ${revision.parentId} text is unavailable.`);
                                    markChangeProcessed(state, wikiConfig, change, sinceMs);
                                    continue;
                                }
                                previousWikitext = parent.wikitext;
                            }
                            const addedWikitext = extractAddedWikitext(previousWikitext, revision.wikitext);
                            sectionName = sectionNameFromRevision(addedWikitext) || sectionName || displayPageName(change.title);
                            const addedSection = extractSectionWikitext(addedWikitext, sectionName);
                            sectionWikitext = addedSection === null ? addedWikitext : addedSection;
                        }
                    }
                    if (!sectionName) {
                        deliveryFailed = true;
                        continue;
                    }
                    if (sectionWikitext === undefined) {
                        sectionWikitext = extractSectionWikitext(revision.wikitext, sectionName);
                    }
                    if (sectionWikitext === null) continue;

                    const { body: rawBody, unix } = extractSignatureAndBody(sectionWikitext, revision.timestamp);
                    const { text, images } = wikitextToDiscord(rawBody, wikiConfig);
                    const author = revision.user || change.user || "Anonymous";
                    const profile = await getUserProfile(author, wikiConfig);
                    const files = await buildAttachments(wikiConfig, images);

                    await webhook.send({
                        content: buildMessage({
                            sectionName,
                            body: text,
                            unix,
                            sectionUrl: sectionUrl(change.title, sectionName, wikiConfig),
                            pageLabel: displayPageName(change.title),
                            talkPageUrl: talkPageUrl(change.title, wikiConfig),
                        }),
                        username: discordUsername(author),
                        ...(profile?.avatarUrl ? { avatarURL: profile.avatarUrl } : {}),
                        ...(files.length ? { files } : {}),
                        ...(resolved.threadId ? { threadId: resolved.threadId } : {}),
                        allowedMentions: { parse: [] },
                    });

                    // the source endpoint is part of the id: the same rcid on
                    // another wiki is a different change.
                    markChangeProcessed(state, wikiConfig, change, sinceMs);
                } catch (err) {
                    // leave the change unprocessed so the next check can retry it.
                    deliveryFailed = true;
                    console.error(`talkWatch: failed to post topic "${sectionName}" on ${change.title}:`, err.message);
                }
            }
        }
    }

    // advance the replay boundary only when the whole window was read and
    // delivered; undelivered topics stay inside it for the next retry.
    if (!hadFailure && !deliveryFailed) {
        state.lastCheck = scanStartedAt;
        freshScanStartMs = null;
        pruneProcessedIds(state);
    } else {
        pruneProcessedIds(state, sinceMs);
    }
    saveState(state);
}

function startTalkWatch(client) {
    // reschedules itself so /admin changes (channel, interval, enabled) apply
    // without a restart - even when no channel was configured at startup.
    const loop = async () => {
        if (getTalkChannelId() && getServerFeature(UPLOAD?.guildId, "talkWatch")) {
            try {
                await checkForNewTopics(client);
            } catch (error) {
                console.error("talkWatch: check failed:", error.message);
            }
        }
        const delay = Math.min(2 ** 31 - 1, Math.max(60 * 1000, Number(getWatcherInterval(UPLOAD?.guildId, "talk")) || 5 * 60 * 1000));
        setTimeout(loop, delay);
    };
    loop();
    console.log("talkWatch: watching talk namespaces (except User talk, Blog talk and User blog talk).");
}

// the talk watcher settings editor belongs to the watcher.
registerPanelModal("talkwatcher", (guild, { modal, minutesValue }) => {
    const catalogue = getServerWikis(guild.id);
    const talkLabels = [
        new LabelBuilder().setLabel("Talk page watcher channel ID").setDescription("A channel, forum post or thread ID").setTextInputComponent(
            textInput({ id: "talkChannelId", value: getWatcherChannel(guild.id, "talk") || "" })
        ),
        new LabelBuilder().setLabel("Talk check interval (minutes)").setTextInputComponent(
            textInput({ id: "talkIntervalMinutes", value: minutesValue(getWatcherInterval(guild.id, "talk")) })
        )
    ];
    // a select needs at least one option.
    if (Object.keys(catalogue).length > 0) {
        talkLabels.push(
            new LabelBuilder().setLabel("Talk pages to watch").setStringSelectMenuComponent(
                new StringSelectMenuBuilder()
                    .setCustomId("talkWikis")
                    .setPlaceholder("Wikis (empty = default wiki)")
                    .setMinValues(0)
                    .setMaxValues(Math.min(25, Object.keys(catalogue).length))
                    .setRequired(false)
                    .addOptions(Object.entries(catalogue).slice(0, 25).map(([key, wiki]) => ({
                        label: String(wiki.name).slice(0, 100),
                        value: key,
                        default: getTalkWikis(guild.id).includes(key)
                    })))
            )
        );
    }
    modal.setTitle("Talk watcher").addLabelComponents(talkLabels);
    return modal;
});

module.exports = {
    startTalkWatch,
    checkForNewTopics,
    getTalkNamespaces,
    buildRecentChangesParams,
    isNewTopic,
    sectionNameFromSummary,
    sectionNameFromRevision,
    extractSectionWikitext,
    extractAddedWikitext,
    getRevision,
    readRevisionText,
    extractSignatureAndBody,
    parseSignatureTimestamp,
    wikitextToDiscord,
    buildMessage,
    displayPageName,
};
