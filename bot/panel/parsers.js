// Parsers and formatters for the values edited in the /panel modals: loose
// JSON, wiki maps, game shortcuts and tracker distributions.
const { getServerWikis, getTrackerConfig } = require("../../functions/serverConfig.js");
const { parsePlaceId } = require("../../functions/robloxGame.js");

const ADD_WIKI_TEMPLATE = {
    "example-wiki": {
        name: "Example Wiki",
        baseUrl: "example.com",
        prefix: "example"
    }
};

// the field is shown without quote characters or URL schemes; they are
// restored when parsed.
function formatLooseJson(value) {
    return JSON.stringify(value, null, 2)
        .replace(/"([A-Za-z0-9_$-]+)":/g, "$1:")
        .replace(/: "([^"\\]*)"/g, ": $1")
        // only URL fields lose their scheme: other values (such as a wiki name)
        // must come back exactly as they were.
        .replace(/^(\s*"?(?:baseUrl|apiEndpoint|articlePath)"?\s*:\s*)https?:\/\//gim, "$1");
}

// the field shows the entries without the outer braces; the parser adds them.
// the common indentation is removed from every line, so the first line isn't
// left at column 0 while the lines after it stay indented.
function stripOuterBraces(text) {
    const trimmed = String(text).trim();
    const inner = trimmed.startsWith("{") && trimmed.endsWith("}") ? trimmed.slice(1, -1) : trimmed;
    const lines = inner.split(/\r?\n/);
    while (lines.length > 0 && !lines[0].trim()) lines.shift();
    while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
    const indents = lines
        .filter(line => line.trim())
        .map(line => line.match(/^[ \t]*/)[0].length);
    const indent = indents.length > 0 ? Math.min(...indents) : 0;
    return lines
        .map(line => line.slice(Math.min(indent, line.match(/^[ \t]*/)[0].length)))
        .join("\n")
        .trim();
}

// place ID values read better as bare numbers, matching the placeholder; the
// parser accepts them quoted or not.
function formatGameShortcuts(shortcuts) {
    return stripOuterBraces(JSON.stringify(shortcuts, null, 2)).replace(/(:\s*)"(\d+)"/g, "$1$2");
}

const ADD_WIKI_PREFILL = stripOuterBraces(formatLooseJson(ADD_WIKI_TEMPLATE));

function countBraces(text) {
    let depth = 0;
    for (const ch of String(text)) {
        if (ch === "{" || ch === "[") depth++;
        else if (ch === "}" || ch === "]") depth--;
    }
    return depth;
}

function parseLayoutValue(text) {
    const raw = String(text).trim().replace(/,\s*$/, "");
    try {
        return { value: JSON.parse(normalizeLooseJson(raw)) };
    } catch {
        // keep placeholder-style numbers ("000") as text so they can be told
        // apart from a real 0, and keep snowflakes exact.
        if (/^0\d+$/.test(raw) || /^\d{15,}$/.test(raw)) return { value: raw };
        const num = Number(raw);
        if (raw !== "" && Number.isFinite(num)) return { value: num };
        return { error: `Could not read the value \`${raw.slice(0, 40)}\`.` };
    }
}

// parses "key: value," lines (json values may span several lines).
function parseKeyValueLayout(text) {
    const values = {};
    let pendingKey = null;
    let pendingValue = "";
    let depth = 0;

    const finish = () => {
        const parsed = parseLayoutValue(pendingValue);
        if (parsed.error) return parsed.error;
        values[pendingKey] = parsed.value;
        pendingKey = null;
        pendingValue = "";
        depth = 0;
        return null;
    };

    for (const rawLine of String(text || "").split(/\r?\n/)) {
        const line = rawLine.trim();

        if (pendingKey) {
            pendingValue += ` ${line}`;
            depth += countBraces(line);
            if (depth <= 0) {
                const error = finish();
                if (error) return { error };
            }
            continue;
        }

        if (!line || line === "{" || line === "}") continue;
        const match = line.match(/^"?([A-Za-z0-9_]+)"?\s*:\s*(.*)$/);
        if (!match) return { error: `Line \`${line.slice(0, 60)}\` must look like \`key: value,\`.` };

        pendingKey = match[1];
        pendingValue = match[2];
        depth = countBraces(pendingValue);
        if (depth <= 0) {
            const error = finish();
            if (error) return { error };
        }
    }

    if (pendingKey) {
        const error = finish();
        if (error) return { error };
    }
    return { values };
}

function formatWikiMap(map, guildId = null) {
    const catalogue = guildId ? getServerWikis(guildId) : null;
    return Object.entries(map || {})
        .map(([id, value]) => {
            const label = catalogue ? (catalogue[value]?.name || value) : value;
            // quote labels with separators so the line stays parseable.
            return `${id}: ${/[,"\n]/.test(label) ? `"${label}"` : label}`;
        })
        .join(",\n");
}

function normalizeLooseJson(text) {
    let out = "";
    let inString = false;
    let escaped = false;
    let lastSignificant = "";

    const append = ch => {
        out += ch;
        if (!/\s/.test(ch)) lastSignificant = ch;
    };
    // a value end directly followed by a new key means the comma is missing.
    const needsComma = () => /[}\]"\dA-Za-z]/.test(lastSignificant);

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (inString) {
            out += ch;
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') {
                inString = false;
                lastSignificant = '"';
            }
            continue;
        }

        if (ch === '"') {
            if (needsComma()) append(",");
            inString = true;
            append(ch);
            continue;
        }

        if (ch === "{" || ch === "[") {
            if (needsComma()) append(",");
            append(ch);
            continue;
        }

        if (ch === ",") {
            let j = i + 1;
            while (j < text.length && /\s/.test(text[j])) j++;
            if (text[j] === "}" || text[j] === "]") continue; // trailing comma
            append(ch);
            continue;
        }

        if (/[A-Za-z_$]/.test(ch)) {
            let j = i;
            while (j < text.length && /[A-Za-z0-9_$-]/.test(text[j])) j++;
            let k = j;
            while (k < text.length && /\s/.test(text[k])) k++;
            if (text[k] === ":") {
                if (lastSignificant !== "" && !["{", "[", ",", ":"].includes(lastSignificant)) append(",");
                append(`"${text.slice(i, j)}"`);
                i = j - 1;
                continue;
            }
            // not a key: copy the whole token instead of rescanning it.
            append(text.slice(i, j));
            i = j - 1;
            continue;
        }

        append(ch);
    }

    return out;
}

// quotes bare string values (leaves numbers, booleans, objects and arrays).
function quoteBareValues(text) {
    return String(text).split(/\r?\n/).map(line => {
        const match = line.match(/^(\s*)([A-Za-z0-9_$-]+|"[^"]+")\s*:\s*(.*?)(,?)(\s*)$/);
        if (!match) return line;
        const [, indent, rawKey, rawValue, comma, tail] = match;
        const key = rawKey.replace(/^"|"$/g, "");
        let value = rawValue.trim();
        if (!value || value.startsWith("{") || value.startsWith("[")) return line;

        const isUrlKey = /^(baseUrl|apiEndpoint|articlePath)$/i.test(key);
        const quoted = value.startsWith('"') && value.endsWith('"');
        const inner = quoted ? value.slice(1, -1) : value;

        if (isUrlKey) {
            // quote URLs so the loose parser keeps their "://" together; a
            // missing scheme is restored later (restoreUrlSchemes, or the wiki
            // editor, which knows the existing wiki's scheme).
            value = `"${inner}"`;
        } else if (!quoted) {
            if (/^\d{15,}$/.test(value)) {
                // snowflake IDs must stay strings; numbers lose precision.
                return `${indent}${key}: "${value}"${comma}${tail}`;
            }
            if (/^-?\d+(\.\d+)?$/.test(value) || /^(true|false|null)$/i.test(value)) return line;
            value = `"${value}"`;
        }
        return `${indent}${key}: ${value}${comma}${tail}`;
    }).join("\n");
}

// appends the closing brackets for a fragment that was pasted without them.
function closeOpenBraces(text) {
    const stack = [];
    let inString = false;
    let escaped = false;

    for (const ch of String(text)) {
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === "{" || ch === "[") stack.push(ch);
        else if (ch === "}" || ch === "]") stack.pop();
    }

    return text + stack.reverse().map(open => (open === "{" ? "}" : "]")).join("");
}

// restores https:// for URL fields that were entered without a scheme.
function restoreUrlSchemes(value) {
    if (Array.isArray(value)) return value.map(restoreUrlSchemes);
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
        if (["baseUrl", "apiEndpoint", "articlePath"].includes(key) &&
            typeof item === "string" && item && !/^[a-z][a-z0-9+.-]*:\/\//i.test(item)) {
            out[key] = `https://${item.replace(/^\/+/, "")}`;
        } else {
            out[key] = restoreUrlSchemes(item);
        }
    }
    return out;
}

// adds the scheme that was left off an entered URL: the existing value's
// scheme first, so an http:// wiki isn't silently switched to https://, then
// https. an explicit scheme always wins.
function resolveUrlInput(value, existingValue) {
    const raw = String(value ?? "").trim();
    if (!raw) return "";
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
    const existingScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(String(existingValue ?? "").trim())?.[1];
    return `${existingScheme || "https"}://${raw.replace(/^\/+/, "")}`;
}

// resolves one wiki entry's URL fields against its saved version: a scheme
// that was left off keeps the existing wiki's (http stays http), the saved
// spelling is kept when nothing changed, and apiEndpoint/articlePath stay with
// the old host only while the base URL is unchanged.
function resolveWikiUrls(wiki, existing) {
    const baseInput = String(wiki?.baseUrl ?? "").trim() || existing?.baseUrl || "";
    let baseUrl = resolveUrlInput(baseInput, existing?.baseUrl).replace(/\/+$/, "");
    const savedBase = existing ? resolveUrlInput(existing.baseUrl).replace(/\/+$/, "") : "";
    const baseChanged = !existing || savedBase !== baseUrl;
    if (!baseChanged && /^https?:\/\//i.test(String(existing.baseUrl || ""))) {
        baseUrl = String(existing.baseUrl).trim();
    }
    return {
        baseUrl,
        baseChanged,
        apiEndpoint: resolveUrlInput(String(wiki?.apiEndpoint ?? "").trim() || (!baseChanged ? existing?.apiEndpoint : ""), existing?.apiEndpoint),
        articlePath: resolveUrlInput(String(wiki?.articlePath ?? "").trim() || (!baseChanged ? existing?.articlePath : ""), existing?.articlePath)
    };
}

// splits braces, brackets and commas onto their own lines (outside strings) so
// the line-based tolerant passes also work for one-line input.
function expandForEditing(text) {
    let out = "";
    let inString = false;
    let escaped = false;
    for (const ch of String(text)) {
        if (inString) {
            out += ch;
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            out += ch;
        } else if (ch === "{" || ch === "[" || ch === ",") {
            out += `${ch}\n`;
        } else if (ch === "}" || ch === "]") {
            out += `\n${ch}`;
        } else {
            out += ch;
        }
    }
    return out;
}

function quoteBareObjectKeys(text) {
    return String(text).replace(/^(\s*)([^"{}\[\]:,]+?)\s*:(\s*\{)/gm, (match, indent, rawKey, opening) => {
        const key = rawKey.trim();
        return /\s/.test(key) ? `${indent}${JSON.stringify(key)}:${opening}` : match;
    });
}

// accepts a full json object or a bare fragment like
//   "en": { ... },
//   "zh": { ... }
// indentation, unquoted keys/values and trailing commas don't matter.
// restoreSchemes adds https:// to scheme-less URL fields; the wiki editor turns
// it off because it resolves schemes against the existing wiki instead.
function parseJsonFragment(raw, { restoreSchemes = true } = {}) {
    const text = String(raw || "").trim();

    const prepare = source => {
        const expanded = quoteBareObjectKeys(expandForEditing(source));
        const normalized = normalizeLooseJson(quoteBareValues(expanded)).replace(/,\s*$/, "");
        const closed = closeOpenBraces(normalized);
        const wrapped = closed.startsWith("{") ? closed : `{${closed}}`;
        // normalize again after wrapping so a trailing comma before the closing
        // brace is removed too.
        return normalizeLooseJson(wrapped);
    };

    const candidates = [];
    const add = value => {
        if (value && !candidates.includes(value)) candidates.push(value);
    };

    // the unmodified input is tried first, so smart quotes inside string
    // contents are preserved. quote normalization is only a fallback.
    add(text);
    add(prepare(text));
    const smart = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    if (smart !== text) add(prepare(smart));

    let lastError = null;
    for (const candidate of candidates) {
        try {
            const value = JSON.parse(candidate);
            return { value: restoreSchemes ? restoreUrlSchemes(value) : value };
        } catch (error) {
            lastError = error;
        }
    }
    return { error: `Invalid JSON: ${lastError.message}` };
}

// shortens JSON.parse's message to the useful part and adds a hint for the
// usual mistakes in the shortcuts field.
function describeJsonError(error) {
    const message = String(error || "invalid JSON").replace(/^Invalid JSON:\s*/, "");
    const reason = message.replace(/\s*in JSON at position.*$/i, "").trim();
    const hints = [
        [/Expected double-quoted property name/i, "a name is missing its quotes, or a comma is missing before it"],
        [/Expected ',' or '}'/i, "an entry is missing a comma after it"],
        [/Expected ':'/i, "a name is missing its colon"],
        [/Unterminated string/i, "a quote is not closed"],
        [/Unexpected token/i, "there is an extra character or a missing quote"]
    ];
    const hint = hints.find(([pattern]) => pattern.test(reason))?.[1];
    return `${reason}${hint ? ` - ${hint}` : ""}`;
}

function validateGameShortcuts(entries) {
    const shortcuts = {};
    const seen = new Set();
    for (const [name, value] of Object.entries(entries || {})) {
        const key = String(name).trim();
        const lower = key.toLowerCase();
        const id = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
        if (!/^[A-Za-z][A-Za-z0-9 _-]{0,31}$/.test(key)) {
            return { error: `Invalid shortcut name \`${name}\`: start with a letter; up to 32 letters, numbers, spaces, dashes or underscores.` };
        }
        if (seen.has(lower)) {
            return { error: `The shortcut \`${key}\` is listed twice (names ignore case).` };
        }
        if (!parsePlaceId(id)) {
            return { error: `\`${key}\` needs a Roblox place ID or game link.` };
        }
        seen.add(lower);
        shortcuts[key] = id;
    }
    return { shortcuts };
}

// splits one line into its name: value entries, so a forgotten comma between
// entries on the same line still reads. quoted and bare names are accepted.
function splitShortcutEntries(line) {
    const text = String(line).trim()
        .replace(/^[{[]\s*/, "")
        .replace(/\s*[}\]]\s*,?\s*$/, "");
    if (!text) return [];

    const keyPattern = /(?:^|[\s,])(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9 _-]*?))\s*:/g;
    const keys = [];
    for (let match; (match = keyPattern.exec(text)) !== null;) {
        const name = (match[1] ?? match[2] ?? "").trim();
        // a url's scheme is a value, not the next key.
        if (!match[1] && /^(https?|ftp)$/i.test(name)) continue;
        keys.push({ name, start: match.index, end: keyPattern.lastIndex });
    }

    return keys.map((key, index) => {
        const end = index + 1 < keys.length ? keys[index + 1].start : text.length;
        const value = text.slice(key.end, end).trim().replace(/,\s*$/, "");
        return `${key.name}: ${value}`;
    });
}

// reads the shortcuts field as a whole first, then line by line so one broken
// line doesn't hide the entries around it. returns { shortcuts } or
// { error } with the first unreadable line and the entries that still read.
function parseGameShortcuts(text) {
    const raw = String(text || "");
    const whole = parseJsonFragment(raw);
    const wholeResult = !whole.error && whole.value && typeof whole.value === "object" && !Array.isArray(whole.value)
        ? validateGameShortcuts(whole.value)
        : null;
    if (wholeResult && !wholeResult.error) return wholeResult;

    const readable = {};
    const problems = [];
    raw.split(/\r?\n/).forEach((line, index) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed === "{" || trimmed === "}") return;
        // a line may hold several entries: read them one by one so one
        // forgotten comma doesn't discard the rest of the line.
        const entries = splitShortcutEntries(trimmed);
        if (entries.length === 0) {
            problems.push({ line: index + 1, text: trimmed });
            return;
        }
        for (const entry of entries) {
            const parsed = parseJsonFragment(entry);
            if (parsed.error || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
                problems.push({ line: index + 1, text: entry });
                break;
            }
            Object.assign(readable, parsed.value);
        }
    });

    const firstProblem = problems[0];
    const readableNames = Object.keys(readable);

    if (!firstProblem && readableNames.length > 0) {
        const salvaged = validateGameShortcuts(readable);
        // a line-by-line reading that validates wins over a mangled whole parse.
        if (!salvaged.error) return salvaged;
        return wholeResult || salvaged;
    }

    // structurally valid JSON with invalid entries: its error is clearer.
    if (wholeResult) return wholeResult;

    const parts = [
        `Could not read the shortcuts JSON${firstProblem ? ` (line ${firstProblem.line})` : ""}: ${describeJsonError(whole.error)}.`,
        firstProblem ? `The line \`${firstProblem.text.slice(0, 80)}\` is the first that could not be read.` : null,
        readableNames.length > 0
            ? `${readableNames.length} entr${readableNames.length === 1 ? "y" : "ies"} could still be read: ${readableNames.slice(0, 10).map(name => `\`${name}\``).join(", ")}.`
            : null,
        "Each line should look like `name: place ID`; commas between entries are optional."
    ].filter(Boolean);
    return { error: parts.join("\n") };
}

function parseWikiMap(value) {
    const map = {};
    for (const rawLine of String(value || "").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line === "{" || line === "}") continue;
        const match = line.match(/^"?(\d{17,20})"?\s*:\s*"?([^"]+?)"?\s*,?$/);
        if (!match) {
            return { error: `Line \`${line.slice(0, 60)}\` must look like \`123456789012345678: wiki-key,\`.` };
        }
        map[match[1]] = match[2];
    }
    return { map };
}

function toEntryList(universes) {
    if (universes === undefined || universes === null) return [];
    return Array.isArray(universes) ? universes : [universes];
}

function entryUniverseId(entry) {
    // universeId is the legacy field name; it is migrated to id.
    return String(entry && typeof entry === "object" ? (entry.id || entry.universeId || "") : entry);
}

function entryObject(entry) {
    if (!entry || typeof entry !== "object") return { id: String(entry) };
    const object = { ...entry };
    if (object.id === undefined && object.universeId !== undefined) object.id = object.universeId;
    delete object.universeId;
    return object;
}

// routes the tracker actually has for this server: the distribution, or the
// original channelId/universeId arrays when none was saved yet. shared by the
// visit/update modals so legacy routes stay visible and editable.
function foldLegacyTrackerRoutes(tracker) {
    const distribution = tracker?.distribution;
    const isMap = distribution && typeof distribution === "object" && !Array.isArray(distribution);
    if (isMap && Object.keys(distribution).length > 0) return distribution;

    const universeIds = toEntryList(tracker?.universeId)
        .filter(item => item !== undefined && item !== null && item !== "");
    const channelIds = toEntryList(tracker?.channelId)
        .filter(item => item !== undefined && item !== null && item !== "");
    if (universeIds.length === 0 || channelIds.length === 0) return isMap ? distribution : {};

    // same pairing as getGames in tracker.js: one channel may hold every
    // universe, otherwise entries line up by index.
    const folded = {};
    universeIds.forEach((entry, index) => {
        const channelId = String(channelIds[index] || (channelIds.length === 1 ? channelIds[0] : "") || "");
        if (!channelId) return;
        (folded[channelId] ||= []).push(entry);
    });
    return Object.keys(folded).length > 0 ? folded : (isMap ? distribution : {});
}

function getTrackerDisplayDistribution(guildId) {
    return foldLegacyTrackerRoutes(getTrackerConfig(guildId));
}

// one entry per universe across every route, used to seed a channel that is
// newly selected in a modal.
function trackerUnionEntries(distribution) {
    const union = new Map();
    for (const universes of Object.values(distribution || {})) {
        for (const entry of toEntryList(universes)) {
            const universeId = entryUniverseId(entry);
            if (universeId && !union.has(universeId)) union.set(universeId, entryObject(entry));
        }
    }
    return [...union.values()];
}

// prefill for one aspect of the tracker entries.
function formatTrackerAspect(distribution, aspect) {
    const entries = new Map();
    for (const universes of Object.values(distribution || {})) {
        for (const entry of toEntryList(universes)) {
            const universeId = entryUniverseId(entry);
            if (!universeId || entries.has(universeId)) continue;
            const object = entryObject(entry);
            const out = { id: universeId };
            if (aspect === "visit") {
                if ((object.visitSet ?? object.visit) === false) out.visitSet = false;
                if ((object.visitPing ?? object.ping) === true) out.visitPing = true;
                if (Number(object.frequency) > 0) out.frequency = Number(object.frequency);
            } else {
                if ((object.updateSet ?? object.update) === false) out.updateSet = false;
                if ((object.updatePing ?? object.ping) === false) out.updatePing = false;
            }
            // shown in both modals: it can be set from either one.
            if (object.rootPlaceOnly === true) out.rootPlaceOnly = true;
            entries.set(universeId, Object.keys(out).length === 1 ? universeId : out);
        }
    }
    // multiline so the entries are easy to edit.
    return JSON.stringify([...entries.values()], null, 2);
}

function parseTrackerEntries(raw) {
    let input = [];
    if (raw) {
        try {
            const parsed = JSON.parse(normalizeLooseJson(raw));
            input = Array.isArray(parsed) ? parsed : [parsed];
        } catch {
            // plain comma separated IDs still work.
            input = raw.split(/[,\s]+/).filter(Boolean);
        }
    }

    const entries = [];
    for (const item of input) {
        const object = entryObject(item);
        const universeId = entryUniverseId(object);
        if (!/^\d+$/.test(universeId)) {
            return { error: `Invalid universe \`${String(universeId).slice(0, 40)}\`.` };
        }
        entries.push({ ...object, id: universeId });
    }
    return { entries };
}

// full wiki catalogue as loose json, keyed by wiki name, for manual editing.
function formatWikiCatalogue(guildId) {
    const catalogue = getServerWikis(guildId);
    const entries = Object.entries(catalogue);
    if (entries.length === 0) return ADD_WIKI_PREFILL;

    const out = {};
    const usedNames = new Set();
    for (const [key, wiki] of entries) {
        let label = wiki.name || key;
        // duplicate names fall back to the internal key, which also resolves.
        if (usedNames.has(label.toLowerCase())) label = key;
        usedNames.add(label.toLowerCase());

        out[label] = {
            baseUrl: wiki.baseUrl,
            prefix: wiki.prefix || key,
            ...(wiki.emoji ? { emoji: wiki.emoji } : {})
        };
    }
    return stripOuterBraces(formatLooseJson(out));
}

module.exports = {
    ADD_WIKI_TEMPLATE, ADD_WIKI_PREFILL, formatLooseJson, stripOuterBraces, formatGameShortcuts, countBraces, parseLayoutValue, parseKeyValueLayout, formatWikiMap, normalizeLooseJson, quoteBareValues, closeOpenBraces, restoreUrlSchemes, resolveUrlInput, resolveWikiUrls, expandForEditing, parseJsonFragment, describeJsonError, validateGameShortcuts, splitShortcutEntries, parseGameShortcuts, parseWikiMap, toEntryList, entryUniverseId, entryObject, foldLegacyTrackerRoutes, getTrackerDisplayDistribution, trackerUnionEntries, formatTrackerAspect, parseTrackerEntries, formatWikiCatalogue
};
