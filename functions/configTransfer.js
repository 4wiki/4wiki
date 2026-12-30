const crypto = require("crypto");
const zlib = require("zlib");
const { LabelBuilder, TextInputStyle } = require("discord.js");
const { registerPanelModal } = require("../bot/panel/registry.js");
const { textInput, checkboxGroup, MAX_CHECKBOX_OPTIONS } = require("../bot/panel/fields.js");

// a configuration code is a self-contained snapshot:
//   WGC1.<brotli-compressed base64url JSON>.<checksum>
// because the settings are embedded in the code itself, changing the exporting
// server's configuration later never changes an already exported code.
const CODE_PREFIX = "WGC1";
const CODE_VERSION = 3;
const MAX_CODE_LENGTH = 20000;

// shared by the /panel editor and the import sanitizer so both enforce the
// same saved-value bounds.
const UPLOAD_LIMITS = {
    minTtlMs: 1000,
    maxTtlMs: 7 * 24 * 60 * 60 * 1000,
    minBytes: 1024,
    maxBytes: 2 * 1024 * 1024 * 1024
};

// Date's range; offsets beyond it make toISOString() throw.
const MAX_DATE_MS = 8.64e15;

// short keys keep the payload small; the code is compressed afterwards anyway.
const SHORT_KEYS = {
    name: "n",
    bio: "b",
    pfp: "p",
    banner: "bn",
    defaultWiki: "d",
    wikis: "w",
    customWikis: "cw",
    wikiMap: "wm",
    commands: "c",
    features: "f",
    trackerRoleId: "tr",
    deletionChannelId: "dc",
    talkChannelId: "tc",
    upload: "u",
    tracker: "t",
    eventTracker: "e",
    cosmeticWiki: "ck",
    contribsEmoji: "co",
    deletionWiki: "dw",
    deletionCategory: "dcy",
    deletionRoleId: "dr",
    speedrunEmoji: "se",
    speedrunGames: "sg",
    gameShortcuts: "gs",
    removedWikis: "rw",
    deletionCheckIntervalMs: "di",
    talkCheckIntervalMs: "ti",
    talkWikis: "tw",
    excludeImplicitGroups: "ei",
    hiddenGroups: "hg",
    interwikiRoles: "ir",
    containerColor: "cc",
    visitPingRoleId: "vp",
    twitterWatch: "twt",
    heatmap: "hm"
};
const LONG_KEYS = Object.fromEntries(Object.entries(SHORT_KEYS).map(([long, short]) => [short, long]));

function checksum(body) {
    return crypto.createHash("sha256").update(body).digest("hex").slice(0, 8);
}

// empty arrays that are a real choice (e.g. no games selected) must survive.
const MEANINGFUL_EMPTY_ARRAYS = new Set([
    "speedrunGames", "hiddenGroups", "interwikiRoles", "talkWikis", "removedWikis"
]);
// an empty profile field is a real choice too: it clears the value on Discord.
const MEANINGFUL_EMPTY_STRINGS = new Set(["name", "bio", "pfp", "banner"]);

// empty objects that are a real choice (e.g. clearing all shortcuts) must survive.
const MEANINGFUL_EMPTY_OBJECTS = new Set(["gameShortcuts"]);
// explicit nulls that clear destination settings (or reset shortcuts to the
// defaults) on import must survive.
const MEANINGFUL_NULLS = new Set(["containerColor", "deletionRoleId", "visitPingRoleId", "gameShortcuts"]);

function compactConfig(config) {
    const out = {};
    for (const [key, short] of Object.entries(SHORT_KEYS)) {
        // older saves stored null for "everyone"; export it as an explicit list.
        let value = config?.[key];
        if (value === null && key === "interwikiRoles") value = [];
        if (value === undefined) continue;
        if (value === null) {
            if (MEANINGFUL_NULLS.has(key)) out[short] = null;
            continue;
        }
        if (value === "" && !MEANINGFUL_EMPTY_STRINGS.has(key)) continue;
        if (Array.isArray(value) && value.length === 0 && !MEANINGFUL_EMPTY_ARRAYS.has(key)) continue;
        if (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0 && !MEANINGFUL_EMPTY_OBJECTS.has(key)) continue;
        out[short] = value;
    }
    return out;
}

function expandConfig(compact) {
    const out = {};
    for (const [short, value] of Object.entries(compact || {})) {
        const key = LONG_KEYS[short];
        if (!key) throw new Error("That configuration code contains unsupported settings.");
        out[key] = value;
    }
    return out;
}

function exportConfig(config) {
    const compact = compactConfig(config);
    const version = compact.hm === undefined ? 2 : CODE_VERSION;
    const payload = JSON.stringify({ v: version, c: compact });
    const body = zlib.brotliCompressSync(Buffer.from(payload, "utf8"), {
        params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
            [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT
        }
    }).toString("base64url");
    return `${CODE_PREFIX}.${body}.${checksum(body)}`;
}

function tryDecompress(raw) {
    // current codes are brotli; older ones used zlib deflate.
    for (const decompress of [zlib.brotliDecompressSync, zlib.inflateSync]) {
        try {
            return decompress(raw).toString("utf8");
        } catch {
            // try the next format.
        }
    }
    return null;
}

function decodePayload(body) {
    const text = tryDecompress(Buffer.from(body, "base64url"));
    if (text === null) throw new Error("The configuration code could not be read.");
    try {
        return JSON.parse(text);
    } catch {
        throw new Error("The configuration code is damaged.");
    }
}

function parseCode(code) {
    const raw = String(code || "").trim();
    if (!raw) throw new Error("Paste a configuration code first.");
    if (raw.length > MAX_CODE_LENGTH) throw new Error("That configuration code is too long.");

    const parts = raw.split(".");
    if (parts.length !== 3 || parts[0] !== CODE_PREFIX) {
        throw new Error("That is not a valid configuration code.");
    }
    const [, body, sum] = parts;
    if (checksum(body) !== sum) {
        throw new Error("The configuration code is damaged or incomplete.");
    }

    const json = decodePayload(body);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
        throw new Error("That configuration code uses an unsupported format.");
    }
    if (json.v !== undefined && ![1, 2, 3].includes(json.v)) {
        throw new Error("That configuration code uses an unsupported format.");
    }

    // v2 uses short keys in `c`; v1 stored the full config in `config`.
    const config = json.c !== undefined ? expandConfig(json.c) : (json.config || json);
    if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("That configuration code uses an unsupported format.");
    }
    return config;
}

const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,30}$/;
const SETTING_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ID_PATTERN = /^\d{17,20}$/;

function isUrl(value) {
    return typeof value === "string" && /^https?:\/\/\S+$/i.test(value);
}

function sanitizeBooleanMap(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
        if (typeof item === "boolean" && SETTING_PATTERN.test(key)) out[key] = item;
    }
    return out;
}

function sanitizeWiki(key, wiki) {
    if (!KEY_PATTERN.test(key) || !wiki || typeof wiki !== "object") return null;
    if (typeof wiki.name !== "string" || !wiki.name.trim()) return null;
    if (!isUrl(wiki.baseUrl) || !isUrl(wiki.apiEndpoint) || !isUrl(wiki.articlePath)) return null;
    return {
        name: wiki.name.trim().slice(0, 100),
        baseUrl: wiki.baseUrl.trim(),
        apiEndpoint: wiki.apiEndpoint.trim(),
        articlePath: (() => {
            const p = wiki.articlePath.trim().replace(/\$1$/, "");
            return p.endsWith("/") || p.includes("?") || p.endsWith("=") ? p : `${p}/`;
        })(),
        prefix: typeof wiki.prefix === "string" && wiki.prefix.trim() ? wiki.prefix.trim().slice(0, 31) : key,
        ...(typeof wiki.emoji === "string" && /^\d{17,20}$/.test(wiki.emoji) ? { emoji: wiki.emoji } : {})
    };
}

// only known settings with valid types make it into the server config.
function sanitizeConfig(raw) {
    const out = {};

    if (typeof raw.name === "string") out.name = raw.name.slice(0, 100);
    if (typeof raw.bio === "string") out.bio = raw.bio.slice(0, 400);
    for (const key of ["pfp", "banner"]) {
        // "" clears the image and is a saved value; URLs replace it.
        if (raw[key] === "") out[key] = "";
        else if (isUrl(raw[key])) out[key] = raw[key].trim();
    }
    if (typeof raw.defaultWiki === "string" && KEY_PATTERN.test(raw.defaultWiki)) {
        out.defaultWiki = raw.defaultWiki;
    }
    if (Array.isArray(raw.wikis)) {
        out.wikis = [...new Set(raw.wikis.filter(key => typeof key === "string" && KEY_PATTERN.test(key)))].slice(0, 50);
    }
    if (Array.isArray(raw.removedWikis)) {
        out.removedWikis = [...new Set(raw.removedWikis.filter(key => typeof key === "string" && KEY_PATTERN.test(key)))].slice(0, 50);
    }

    if (raw.wikiMap && typeof raw.wikiMap === "object" && !Array.isArray(raw.wikiMap)) {
        const wikiMap = {};
        for (const [id, key] of Object.entries(raw.wikiMap).slice(0, 100)) {
            if (/^\d{17,20}$/.test(id) && typeof key === "string" && KEY_PATTERN.test(key)) wikiMap[id] = key;
        }
        if (Object.keys(wikiMap).length > 0) out.wikiMap = wikiMap;
    }

    if (raw.customWikis && typeof raw.customWikis === "object" && !Array.isArray(raw.customWikis)) {
        const customWikis = {};
        for (const [key, wiki] of Object.entries(raw.customWikis).slice(0, 20)) {
            const clean = sanitizeWiki(key, wiki);
            if (clean) customWikis[key] = clean;
        }
        if (Object.keys(customWikis).length > 0) out.customWikis = customWikis;
    }

    for (const key of ["commands", "features"]) {
        const map = sanitizeBooleanMap(raw[key]);
        if (map && Object.keys(map).length > 0) out[key] = map;
    }
    if (Array.isArray(raw.speedrunGames)) {
        out.speedrunGames = [...new Set(raw.speedrunGames.filter(name => typeof name === "string" && SETTING_PATTERN.test(name)))].slice(0, 20);
    }

    if (raw.gameShortcuts === null) {
        // an explicit null resets the server's shortcuts to the config defaults.
        out.gameShortcuts = null;
    } else if (raw.gameShortcuts && typeof raw.gameShortcuts === "object" && !Array.isArray(raw.gameShortcuts)) {
        const gameShortcuts = {};
        for (const [name, value] of Object.entries(raw.gameShortcuts).slice(0, 50)) {
            if (!/^[A-Za-z][A-Za-z0-9 _-]{0,31}$/.test(name)) continue;
            const id = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
            if (!/^\d+$/.test(id) && !/roblox\.com\/games\/\d+/i.test(id)) continue;
            gameShortcuts[name] = id;
        }

        if (Object.keys(gameShortcuts).length > 0 || Object.keys(raw.gameShortcuts).length === 0) {
            out.gameShortcuts = gameShortcuts;
        }
    }

    if (raw.heatmap && typeof raw.heatmap === "object" && !Array.isArray(raw.heatmap)) {
        const heatmap = {};
        for (const key of ["enabled", "namespaceFiltering", "followProfilePictureAccent"]) {
            if (typeof raw.heatmap[key] === "boolean") heatmap[key] = raw.heatmap[key];
        }
        if (raw.heatmap.backgroundColor === null ||
            (typeof raw.heatmap.backgroundColor === "string" && /^#[0-9a-f]{6}$/i.test(raw.heatmap.backgroundColor))) {
            heatmap.backgroundColor = raw.heatmap.backgroundColor;
        }
        if (["30d", "90d", "6m", "1y", "all"].includes(raw.heatmap.defaultPeriod)) {
            heatmap.defaultPeriod = raw.heatmap.defaultPeriod;
        }
        const maxHistory = Number(raw.heatmap.maxHistory);
        if (Number.isInteger(maxHistory) && maxHistory >= 100 && maxHistory <= 20000) {
            heatmap.maxHistory = maxHistory;
        }
        if (Object.keys(heatmap).length > 0) out.heatmap = heatmap;
    }

    for (const key of ["trackerRoleId", "deletionChannelId", "deletionRoleId", "talkChannelId", "speedrunEmoji", "contribsEmoji", "visitPingRoleId"]) {
        if (raw[key] === null && (key === "deletionRoleId" || key === "visitPingRoleId")) {
            out[key] = null;
            continue;
        }
        // require a string: json numbers lose precision before this point.
        if (typeof raw[key] === "string" && ID_PATTERN.test(raw[key])) out[key] = raw[key];
    }

    if (typeof raw.cosmeticWiki === "string" && KEY_PATTERN.test(raw.cosmeticWiki)) {
        out.cosmeticWiki = raw.cosmeticWiki;
    }
    if (typeof raw.deletionWiki === "string" && KEY_PATTERN.test(raw.deletionWiki)) {
        out.deletionWiki = raw.deletionWiki;
    }
    if (typeof raw.deletionCategory === "string") {
        const category = raw.deletionCategory.trim().replace(/\s+/g, " ").slice(0, 255);
        if (category) out.deletionCategory = category;
    }

    const toNumber = (value, min, max) => {
        const number = Number(value);
        return Number.isFinite(number) && number >= min && number <= max ? number : null;
    };

    for (const key of ["deletionCheckIntervalMs", "talkCheckIntervalMs"]) {
        const value = toNumber(raw[key], 60000, 2 ** 31 - 1);
        if (value !== null) out[key] = value;
    }

    // 0 is a valid color (black), so only undefined means "never set"; null clears it.
    if (raw.containerColor === null) {
        out.containerColor = null;
    } else if (raw.containerColor !== undefined) {
        const value = toNumber(raw.containerColor, 0, 0xFFFFFF);
        if (value !== null) out.containerColor = Math.trunc(value);
    }

    if (Array.isArray(raw.talkWikis)) {
        out.talkWikis = [...new Set(raw.talkWikis.filter(key => typeof key === "string" && KEY_PATTERN.test(key)))].slice(0, 25);
    }

    if (typeof raw.excludeImplicitGroups === "boolean") {
        out.excludeImplicitGroups = raw.excludeImplicitGroups;
    }
    if (Array.isArray(raw.hiddenGroups)) {
        out.hiddenGroups = [...new Set(raw.hiddenGroups.filter(group => typeof group === "string" && SETTING_PATTERN.test(group)))].slice(0, 50);
    }
    // interwikiUsers is gone: old codes may still carry it, but it is dropped.
    const interwikiRoles = raw.interwikiRoles;
    if (interwikiRoles !== undefined) {
        if (!Array.isArray(interwikiRoles)) throw new Error("interwikiRoles must be a list of Discord IDs.");
        // require strings: numbers lose precision before this point.
        const ids = [...new Set(interwikiRoles)];
        const invalid = ids.find(id => typeof id !== "string" || !ID_PATTERN.test(id));
        if (invalid !== undefined) throw new Error(`interwikiRoles contains an invalid ID: \`${String(invalid).slice(0, 40)}\`.`);
        // an explicitly empty list is a valid policy.
        out.interwikiRoles = ids.slice(0, 25);
    }

    const sanitizeDistribution = value => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        const distribution = {};
        for (const [channelId, universes] of Object.entries(value).slice(0, 50)) {
            if (!ID_PATTERN.test(channelId)) continue;
            const entries = (Array.isArray(universes) ? universes : [universes])
                .map(entry => {
                    if (entry && typeof entry === "object") {
                        const id = String(entry.id || entry.universeId || "");
                        if (!/^\d+$/.test(id)) return null;
                        // older entries stored update/visit; keep their meaning.
                        const updateSet = entry.updateSet ?? entry.update;
                        const visitSet = entry.visitSet ?? entry.visit;
                        return {
                            id,
                            ...(entry.rootPlaceOnly === true ? { rootPlaceOnly: true } : {}),
                            ...(entry.ping === false ? { ping: false } : {}),
                            ...(entry.ping === true ? { ping: true } : {}),
                            ...(updateSet === false ? { updateSet: false } : {}),
                            ...(updateSet === true ? { updateSet: true } : {}),
                            ...(visitSet === false ? { visitSet: false } : {}),
                            ...(visitSet === true ? { visitSet: true } : {}),
                            ...(entry.updatePing === false ? { updatePing: false } : {}),
                            ...(entry.updatePing === true ? { updatePing: true } : {}),
                            ...(entry.visitPing === false ? { visitPing: false } : {}),
                            ...(entry.visitPing === true ? { visitPing: true } : {}),
                            // legacy ping:true meant both pings; the split visit flag
                            // is authoritative when it was saved.
                            ...(entry.visitPing === undefined && entry.ping === true ? { visitPing: true } : {}),
                            ...(Number(entry.frequency) > 0 ? { frequency: Number(entry.frequency) } : {})
                        };
                    }
                    return /^\d+$/.test(String(entry)) ? String(entry) : null;
                })
                .filter(Boolean);
            if (entries.length > 0) distribution[channelId] = entries;
        }
        if (Object.keys(value).length === 0) return {};
        return Object.keys(distribution).length > 0 ? distribution : null;
    };

    if (raw.upload && typeof raw.upload === "object" && !Array.isArray(raw.upload)) {
        const upload = {};
        for (const key of ["pendingTtlMs", "sessionTtlMs"]) {
            const value = toNumber(raw.upload[key], UPLOAD_LIMITS.minTtlMs, UPLOAD_LIMITS.maxTtlMs);
            if (value !== null) upload[key] = value;
        }
        // byte values are not milliseconds: they have their own bounds.
        for (const key of ["maxFileBytes", "maxTotalBytes"]) {
            const value = toNumber(raw.upload[key], UPLOAD_LIMITS.minBytes, UPLOAD_LIMITS.maxBytes);
            if (value !== null) upload[key] = value;
        }
        if (Object.keys(upload).length > 0) out.upload = upload;
    }

    if (raw.tracker && typeof raw.tracker === "object" && !Array.isArray(raw.tracker)) {
        const tracker = {};
        const frequency = toNumber(raw.tracker.frequency, 1, Number.MAX_SAFE_INTEGER);
        if (frequency !== null && Number.isSafeInteger(frequency)) tracker.frequency = frequency;
        for (const key of ["updateBatchWindowMs", "updateMaxBatchAgeMs", "updatePingAfterMs", "intervalMs"]) {
            const max = key === "updatePingAfterMs" ? MAX_DATE_MS : 30 * 24 * 60 * 60 * 1000;
            const value = toNumber(raw.tracker[key], key === "updatePingAfterMs" ? 0 : 60000, max);
            if (value !== null) tracker[key] = value;
        }
        const distribution = sanitizeDistribution(raw.tracker.distribution);
        if (distribution !== null) tracker.distribution = distribution;
        // per-aspect routes: an empty list is a real choice (that aspect is off).
        for (const key of ["visitChannels", "updateChannels"]) {
            if (!Array.isArray(raw.tracker[key])) continue;
            tracker[key] = [...new Set(raw.tracker[key])]
                .filter(id => typeof id === "string" && ID_PATTERN.test(id))
                .slice(0, 50);
        }
        if (typeof raw.tracker.roleId === "string" && ID_PATTERN.test(raw.tracker.roleId)) {
            tracker.roleId = raw.tracker.roleId;
        }
        // the original single-channel format is still read by the tracker.
        for (const key of ["channelId", "universeId"]) {
            const value = raw.tracker[key];
            if (Array.isArray(value)) {
                const list = value.filter(item => typeof item === "string" || (item && typeof item === "object"));
                if (list.length > 0) tracker[key] = list.slice(0, 50);
            } else if (typeof value === "string" && value) {
                tracker[key] = value;
            }
        }
        if (Object.keys(tracker).length > 0) out.tracker = tracker;
    }

    if (raw.eventTracker && typeof raw.eventTracker === "object" && !Array.isArray(raw.eventTracker)) {
        const event = {};
        const visibility = String(raw.eventTracker.visibility || "").toLowerCase();
        if (["public", "private"].includes(visibility)) event.visibility = visibility;
        for (const key of ["lookaheadDays", "pastEventGraceDays", "maxPages"]) {
            const value = toNumber(raw.eventTracker[key], 0, 3650);
            if (value !== null) event[key] = value;
        }
        // the editor accepts up to the setTimeout ceiling; keep round trips intact.
        const interval = toNumber(raw.eventTracker.intervalMs, 60000, 2 ** 31 - 1);
        if (interval !== null) event.intervalMs = interval;
        if (typeof raw.eventTracker.createDiscordEvents === "boolean") {
            event.createDiscordEvents = raw.eventTracker.createDiscordEvents;
        }
        if (ID_PATTERN.test(String(raw.eventTracker.roleId || ""))) event.roleId = String(raw.eventTracker.roleId);
        const distribution = sanitizeDistribution(raw.eventTracker.distribution);
        if (distribution !== null) event.distribution = distribution;
        if (Object.keys(event).length > 0) out.eventTracker = event;
    }

    if (raw.twitterWatch && typeof raw.twitterWatch === "object" && !Array.isArray(raw.twitterWatch)) {
        const tw = {};
        if (Array.isArray(raw.twitterWatch.channelIds)) {
            tw.channelIds = [...new Set(raw.twitterWatch.channelIds.filter(id => typeof id === "string" && ID_PATTERN.test(id)))].slice(0, 25);
        }
        if (raw.twitterWatch.channelId === null) {
            tw.channelId = null;
        } else if (typeof raw.twitterWatch.channelId === "string" && ID_PATTERN.test(raw.twitterWatch.channelId)) {
            tw.channelId = raw.twitterWatch.channelId;
        }
        if (Array.isArray(raw.twitterWatch.handles)) {
            tw.handles = [...new Set(raw.twitterWatch.handles
                .filter(h => typeof h === "string")
                .map(h => h.trim().replace(/^@+/, ""))
                .filter(Boolean))].slice(0, 50);
        }
        const twInterval = toNumber(raw.twitterWatch.intervalMs, 60000, 2 ** 31 - 1);
        if (twInterval !== null) tw.intervalMs = twInterval;
        if (Array.isArray(raw.twitterWatch.keywordBlacklist)) {
            const list = [];
            for (const item of raw.twitterWatch.keywordBlacklist.slice(0, 100)) {
                if (typeof item !== "string") continue;
                const trimmed = item.trim();
                if (!trimmed) continue;
                if (trimmed.startsWith("re:")) {
                    try {
                        new RegExp(trimmed.slice(3), "i");
                    } catch {
                        continue;
                    }
                }
                list.push(trimmed);
            }
            tw.keywordBlacklist = list;
        }
        for (const flag of ["skipRetweets", "skipReplies", "skipQuotes"]) {
            if (typeof raw.twitterWatch[flag] === "boolean") tw[flag] = raw.twitterWatch[flag];
        }
        if (Object.keys(tw).length > 0) out.twitterWatch = tw;
    }

    return out;
}

function importConfig(code) {
    const config = sanitizeConfig(parseCode(code));
    if (Object.keys(config).length === 0) {
        throw new Error("That configuration code contains no usable settings.");
    }
    return config;
}

function mergeImportedWikiConfig(current, imported) {
    if (!Array.isArray(current?.wikis)) return imported;

    const customWikiKeys = imported.customWikis && typeof imported.customWikis === "object"
        ? Object.keys(imported.customWikis)
        : [];
    const importedWikiKeys = [
        ...(Array.isArray(imported.wikis) ? imported.wikis : []),
        ...customWikiKeys,
        ...(typeof imported.defaultWiki === "string" ? [imported.defaultWiki] : [])
    ];
    if (importedWikiKeys.length === 0) return imported;

    return {
        ...imported,
        wikis: [...new Set([...current.wikis, ...importedWikiKeys])]
    };
}

// the export/import editors belong to the code format they produce.
registerPanelModal("export", (guild, { modal, getExportableSections, exportGroupId }) => {
    const sections = getExportableSections(guild.id);
    const chunks = [];
    for (let index = 0; index < sections.length && chunks.length < 5; index += MAX_CHECKBOX_OPTIONS) {
        chunks.push(sections.slice(index, index + MAX_CHECKBOX_OPTIONS));
    }
    const labels = chunks.map((chunk, index) =>
        new LabelBuilder()
            .setLabel(index === 0 ? "What to include" : `What to include (${index + 1})`)
            .setCheckboxGroupComponent(
                checkboxGroup({
                    id: exportGroupId(index),
                    options: chunk.map(([key, section]) => ({
                        label: section.label,
                        value: key,
                        description: section.description,
                        default: true
                    }))
                })
            )
    );
    modal.setTitle("Export configuration").addLabelComponents(labels);
    return modal;
});

registerPanelModal("import", (guild, { modal }) => {
    modal.setTitle("Import configuration").addLabelComponents(
        new LabelBuilder().setLabel("Configuration code").setTextInputComponent(
            textInput({
                id: "code",
                style: TextInputStyle.Paragraph,
                required: true,
                placeholder: "WGC1."
            })
        )
    );
    return modal;
});

module.exports = { exportConfig, importConfig, parseCode, sanitizeConfig, mergeImportedWikiConfig, UPLOAD_LIMITS };
