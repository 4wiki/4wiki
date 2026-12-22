const fs = require("fs");
const path = require("path");
const {
    editMe,
    COMMANDS,
    FEATURES,
    GAME_SHORTCUTS,
    WIKIS,
    WIKI_MAP,
    ADMIN_USER_IDS,
    UPLOAD,
    COSMETIC,
    TRACKER,
    EVENT_TRACKER,
    CONFIG_BACKUP,
    DELETION_CHANNEL_ID,
    DELETION_CHECK_INTERVAL_MS,
    DELETION_WIKI,
    DELETION_CATEGORY,
    TALK_CHANNEL_ID,
    TALK_CHECK_INTERVAL_MS,
    TALK_WIKI,
    TWITTER_WATCH,
    EMOJIS
} = require("../config.js");

const DATA_DIR = path.join(__dirname, "..", "data");
const STATE_PATH = path.join(DATA_DIR, "server-config.json");
const LOCK_PATH = path.join(DATA_DIR, "server-config.lock");
const BACKUP_DIR = path.join(__dirname, "..", "backups");
const BACKUP_PATTERN = /^server-config-.*\.json$/;

// slash commands that only exist in one server, no matter what a server saves.
const GUILD_LOCKED_COMMANDS = {
    upload: UPLOAD?.guildId,
    cosmetic: COSMETIC?.guildId
};

// background features that only run in one server.
const GUILD_LOCKED_FEATURES = {
    // discord scheduled events are derik's feature: only that server.
    discordEvents: TRACKER?.guildId,
    // fih's talk watcher and uploads: only the doors wiki server. the deletion
    // watcher is not locked: every server can enable and configure it.
    talkWatch: UPLOAD?.guildId,
    uploads: UPLOAD?.guildId
};

// speedrun games (sb64, sr, abj, utg, ufg) are available in every server;
// each server picks them in the speedrun configuration modal.

let saved = {};

// another instance (or an external edit) may change the data file. re-read it
// when its modification time changed instead of serving a stale memory copy.
let lastMtime = null;
let lastMtimeCheck = 0;

function reloadIfChanged() {
    const now = Date.now();
    if (now - lastMtimeCheck < 1000) return;
    lastMtimeCheck = now;
    try {
        const mtime = fs.statSync(STATE_PATH).mtimeMs;
        if (mtime === lastMtime) return;
        const parsed = readJson(STATE_PATH);
        if (!isPlainObject(parsed)) {
            // keep the last valid snapshot; an array/scalar/null root is a read failure.
            console.warn("Ignoring data/server-config.json: its root is not a JSON object.");
            lastMtime = mtime;
            return;
        }
        saved = parsed;
        lastMtime = mtime;
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.warn("Could not reload data/server-config.json:", error.message);
        }
    }
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

// always start a write from the latest file so another server's entry is never
// overwritten with a stale in-memory copy.
function readSavedFromDisk() {
    try {
        if (!fs.existsSync(STATE_PATH)) {
            // never let a missing file turn a write into an empty configuration.
            return Object.keys(saved).length > 0 ? structuredClone(saved) : {};
        }
        const parsed = readJson(STATE_PATH);
        if (!isPlainObject(parsed)) {
            // never let an invalid root turn a write into an empty configuration.
            console.warn("data/server-config.json has an invalid root; using the in-memory snapshot.");
            return structuredClone(saved);
        }
        return parsed;
    } catch (error) {
        console.warn("Could not read data/server-config.json, using memory:", error.message);
        // deep clone so a failed mutation can't alter the saved snapshot.
        return structuredClone(saved);
    }
}

// writes to a temp file first and renames it into place, so a crash or a full
// disk can never leave a half-written data file.
function persist(data) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tempPath = `${STATE_PATH}.tmp`;
    try {
        fs.writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`);
        fs.renameSync(tempPath, STATE_PATH);
    } catch (error) {
        try {
            fs.rmSync(tempPath, { force: true });
        } catch {}
        throw error;
    }
}

function ensureBackupDir() {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

// --- interprocess write lock ---
// several bot instances can share one data folder. every read-modify-write of
// the configuration file runs under this lock so two writers can't merge from
// the same snapshot and lose one of the changes.
const LOCK_STALE_MS = 30 * 1000;
const LOCK_WAIT_MS = 5000;

function sleepSync(ms) {
    try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    } catch {
        const end = Date.now() + ms;
        while (Date.now() < end) { /* last resort */ }
    }
}

function withStateLock(task) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const startedAt = Date.now();
    let fd = null;
    while (fd === null) {
        try {
            fd = fs.openSync(LOCK_PATH, "wx");
            fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
        } catch (error) {
            if (fd !== null) {
                try { fs.closeSync(fd); } catch {}
                try { fs.rmSync(LOCK_PATH, { force: true }); } catch {}
                fd = null;
            }
            if (error.code !== "EEXIST") throw error;
            // a crashed writer must not block every later save forever.
            // treat an unreadable/empty lock as contention unless its mtime is stale.
            let stale = false;
            try {
                const info = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
                stale = !Number.isFinite(info.at) || Date.now() - info.at > LOCK_STALE_MS;
            } catch {
                try {
                    const stat = fs.statSync(LOCK_PATH);
                    stale = Date.now() - stat.mtimeMs > LOCK_STALE_MS;
                } catch (statErr) {
                    if (statErr.code === "ENOENT") continue;
                    stale = false;
                }
            }
            if (stale) {
                try { fs.rmSync(LOCK_PATH, { force: true }); } catch {}
                continue;
            }
            if (Date.now() - startedAt > LOCK_WAIT_MS) {
                throw new Error("timed out waiting for the server config lock");
            }
            sleepSync(25);
        }
    }
    try {
        return task();
    } finally {
        try { fs.closeSync(fd); } catch {}
        try { fs.rmSync(LOCK_PATH, { force: true }); } catch {}
    }
}

function listBackups() {
    try {
        if (!fs.existsSync(BACKUP_DIR)) return [];
        return fs.readdirSync(BACKUP_DIR).filter(name => BACKUP_PATTERN.test(name)).sort();
    } catch {
        return [];
    }
}

function pruneBackups() {
    const retention = Number(CONFIG_BACKUP?.retention) > 0 ? Number(CONFIG_BACKUP.retention) : 30;
    const files = listBackups();
    while (files.length > retention) {
        const oldest = files.shift();
        try {
            fs.rmSync(path.join(BACKUP_DIR, oldest), { force: true });
        } catch (error) {
            console.warn(`Could not remove old backup ${oldest}:`, error.message);
        }
    }
}

function createBackup(reason = "scheduled") {
    try {
        if (!fs.existsSync(STATE_PATH)) return null;
        ensureBackupDir();
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const target = path.join(BACKUP_DIR, `server-config-${stamp}.json`);
        fs.copyFileSync(STATE_PATH, target);
        pruneBackups();
        return target;
    } catch (error) {
        console.error(`Could not create a server config backup (${reason}):`, error.message);
        return null;
    }
}

function startConfigBackups(intervalMs) {
    // createBackup makes the directory inside its own error handler, so a
    // failed mkdir can't interrupt startup before commands are registered.
    createBackup("startup");
    const configured = Number(CONFIG_BACKUP?.intervalMs);
    const ms = Number(intervalMs) > 0
        ? Number(intervalMs)
        : Number.isFinite(configured) && configured > 0 ? configured : 12 * 60 * 60 * 1000;
    const timer = setInterval(() => createBackup("scheduled"), ms);
    timer.unref?.();
    console.log(`serverConfig: backing up to backups/ every ${Math.round(ms / 60000)} minutes.`);
    return timer;
}

// after /admin edits, wait until the server stops changing things, then back
// up once. every new edit restarts the wait.
let backupTimer = null;

function scheduleConfigBackup() {
    if (backupTimer) clearTimeout(backupTimer);
    const configured = Number(CONFIG_BACKUP?.debounceMs);
    const delay = Number.isFinite(configured) && configured > 0 ? configured : 2 * 60 * 1000;
    backupTimer = setTimeout(() => {
        backupTimer = null;
        createBackup("after /admin changes");
    }, delay);
    backupTimer.unref?.();
}

// reads data/server-config.json. if it's missing or corrupt, the newest
// readable backup is restored instead, so /admin settings survive data loss.
function load() {
    if (fs.existsSync(STATE_PATH)) {
        try {
            const parsed = readJson(STATE_PATH);
            if (!isPlainObject(parsed)) throw new Error("the root is not a JSON object");
            saved = parsed;
            return;
        } catch (error) {
            console.warn("Could not read data/server-config.json:", error.message);
        }
    }

    const backups = listBackups();
    while (backups.length > 0) {
        const name = backups.pop();
        try {
            const parsed = readJson(path.join(BACKUP_DIR, name));
            if (!isPlainObject(parsed)) throw new Error("the root is not a JSON object");
            saved = parsed;
            try {
                persist(saved);
            } catch (error) {
                console.warn("Could not write the restored settings to data/server-config.json:", error.message);
            }
            console.warn(`serverConfig: restored settings from backup ${name}.`);
            return;
        } catch (error) {
            console.warn(`Could not read backup ${name}:`, error.message);
        }
    }

    saved = {};
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function deepMerge(base, override) {
    if (!isPlainObject(base) || !isPlainObject(override)) {
        return override === undefined ? base : override;
    }
    const result = { ...base };
    for (const [key, value] of Object.entries(override)) {
        // distribution maps and game shortcuts are complete snapshots: replace
        // them so entries removed in /admin actually disappear.
        if (key === "distribution" || key === "gameShortcuts") {
            result[key] = value;
            continue;
        }
        result[key] = isPlainObject(value) && isPlainObject(base[key])
            ? deepMerge(base[key], value)
            : value;
    }
    return result;
}

// config.js defaults -> editMe.default -> editMe[guildId] -> saved /admin values
function getServerConfig(guildId) {
    reloadIfChanged();
    const id = guildId ? String(guildId) : null;
    let config = editMe?.default || {};
    if (id && editMe?.[id]) config = deepMerge(config, editMe[id]);
    if (id && saved[id]) config = deepMerge(config, saved[id]);
    return config;
}

function getSavedConfig(guildId) {
    reloadIfChanged();
    const id = guildId ? String(guildId) : null;
    return id && saved[id] ? saved[id] : {};
}

// every server that has saved settings or editMe defaults.
function getConfiguredGuildIds() {
    return [...new Set([
        ...Object.keys(saved),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ])];
}

// a server counts as set up once it has saved settings (or has editMe defaults).
function isServerConfigured(guildId) {
    if (!guildId) return true;
    const id = String(guildId);
    return Boolean(saved[id] || editMe?.[id]);
}

function setServerOverrides(guildId, patch) {
    if (!guildId) return false;
    const id = String(guildId);
    try {
        return withStateLock(() => {
            const current = readSavedFromDisk();
            current[id] = deepMerge(current[id] || {}, patch);
            persist(current);
            saved = current;
            scheduleConfigBackup();
            return true;
        });
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return false;
    }
}

// returns { committed, durable }: the reset may be written while its archive
// cleanup or immediate backup failed. callers must reconcile the committed
// state and only report the durability warning separately.
function resetServerOverrides(guildId) {
    if (!guildId) return { committed: false, durable: false };
    const id = String(guildId);
    try {
        return withStateLock(() => {
            const current = readSavedFromDisk();
            delete current[id];
            persist(current);
            saved = current;
            // a stale archive would revive the settings on the next restart.
            let durable = true;
            try {
                const archiveDir = path.join(DATA_DIR, "archive");
                if (fs.existsSync(archiveDir)) {
                    for (const name of fs.readdirSync(archiveDir)) {
                        if (name.startsWith(`${id}-`) && name.endsWith(".json")) {
                            fs.rmSync(path.join(archiveDir, name), { force: true });
                        }
                    }
                }
            } catch (error) {
                console.warn("Could not remove archived settings:", error.message);
                durable = false;
            }
            // back up immediately so a pre-reset backup is never the newest one.
            if (!createBackup("after reset")) durable = false;
            if (!durable) {
                console.error("Reset was saved but is not durable: archive cleanup or backup failed.");
            }
            return { committed: true, durable };
        });
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return { committed: false, durable: false };
    }
}

// when the bot is removed from a server its saved settings are moved to
// data/archive/ instead of just being lost, and restored if it's added back.
function archiveServerConfig(guildId) {
    const id = String(guildId);
    try {
        return withStateLock(() => {
            const current = readSavedFromDisk();
            if (!current[id]) return false;
            const archiveDir = path.join(DATA_DIR, "archive");
            const archivePath = path.join(archiveDir, `${id}-${Date.now()}.json`);
            fs.mkdirSync(archiveDir, { recursive: true });
            fs.writeFileSync(archivePath, `${JSON.stringify(current[id], null, 2)}\n`);
            delete current[id];
            persist(current);
            saved = current;
            return true;
        });
    } catch (error) {
        console.error("Could not archive server config:", error.message);
        return false;
    }
}

const PROFILE_KEYS = new Set(["name", "pfp", "banner"]);

function isProfileOnlyConfig(entry) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    return Object.keys(entry).every(key => PROFILE_KEYS.has(key));
}

function restoreServerConfig(guildId, { detailed = false } = {}) {
    const id = String(guildId);
    const finish = (restored, status) => (detailed ? { restored, status } : restored);
    try {
        return withStateLock(() => {
            const current = readSavedFromDisk();
            if (current[id] && !isProfileOnlyConfig(current[id])) {
                return finish(false, "already_configured");
            }
            const archiveDir = path.join(DATA_DIR, "archive");
            if (!fs.existsSync(archiveDir)) return finish(false, "missing");
            const files = fs.readdirSync(archiveDir)
                .filter(name => name.startsWith(`${id}-`) && name.endsWith(".json"))
                .sort();
            if (files.length === 0) return finish(false, "missing");
            const latest = files[files.length - 1];
            const parsed = JSON.parse(fs.readFileSync(path.join(archiveDir, latest), "utf8"));
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                return finish(false, "failed");
            }
            // old archives may still hold settings that no longer exist.
            delete parsed.interwikiUsers;
            current[id] = current[id] ? { ...current[id], ...parsed } : parsed;
            persist(current);
            saved = current;
            // the settings are active now; a failed cleanup must not report failure.
            try {
                fs.rmSync(path.join(archiveDir, latest), { force: true });
            } catch (error) {
                console.warn(`Restored settings but could not remove archive ${latest}:`, error.message);
            }
            return finish(true, "restored");
        });
    } catch (error) {
        console.warn("Could not restore server config:", error.message);
        return finish(false, "failed");
    }
}

function getServerCommandEnabled(guildId, commandName) {
    if (commandName === "panel" || commandName === "setup") return true;
    const lockedGuild = GUILD_LOCKED_COMMANDS[commandName];
    if (lockedGuild && String(guildId) !== String(lockedGuild)) return false;
    // /game only exists while Roblox game cards are enabled, and an explicit
    // robloxGame feature value takes precedence over the legacy commands.game toggle.
    if (commandName === "game") {
        if (!getServerFeature(guildId, "robloxGame")) return false;
        const config = getServerConfig(guildId);
        if (typeof config.features?.robloxGame === "boolean") {
            return config.features.robloxGame;
        }
    }
    const config = getServerConfig(guildId);
    const value = config.commands?.[commandName];
    // a per-server choice wins over the global default in config.js.
    if (typeof value === "boolean") return value;
    return COMMANDS[commandName] !== false;
}

function isCommandInAnyServer(commandName) {
    return !GUILD_LOCKED_COMMANDS[commandName];
}

// whether a command/feature/preset can run in this server at all (ignoring
// whether it's currently toggled on). used to hide irrelevant options.
function isCommandAvailableInServer(guildId, commandName) {
    const lockedGuild = GUILD_LOCKED_COMMANDS[commandName];
    return !lockedGuild || String(guildId) === String(lockedGuild);
}

function isFeatureAvailableInServer(guildId, featureName) {
    const lockedGuild = GUILD_LOCKED_FEATURES[featureName];
    return !lockedGuild || String(guildId) === String(lockedGuild);
}

function getServerFeature(guildId, featureName) {
    const lockedGuild = GUILD_LOCKED_FEATURES[featureName];
    if (lockedGuild && String(guildId) !== String(lockedGuild)) return false;
    const config = getServerConfig(guildId);
    const value = config.features?.[featureName];
    if (typeof value === "boolean") return value;
    // /game was a command toggle before it became the robloxGame feature.
    // keep reading the old setting until it has been migrated away.
    if (featureName === "robloxGame" && typeof config.commands?.game === "boolean") {
        return config.commands.game;
    }
    return FEATURES[featureName] === true;
}

function isSpeedrunGameEnabled(guildId, subcommand) {
    const config = getServerConfig(guildId);

    if (!guildId) {
        // dms can't be configured: keep the default games available.
        const games = Array.isArray(config.speedrunGames) ? config.speedrunGames : ["sb64", "sr", "abj"];
        return games.includes(subcommand);
    }

    // nothing is on until a server checks games in the speedrun modal.
    return Array.isArray(config.speedrunGames) && config.speedrunGames.includes(subcommand);
}

function getEnabledWikiKeys(guildId) {
    const config = getServerConfig(guildId);
    const catalogue = getServerWikis(guildId);
    if (Array.isArray(config.wikis) && config.wikis.length > 0) {
        const enabled = config.wikis.filter(key => catalogue[key]);
        // if the saved list references wikis that no longer exist, fall back to
        // everything instead of leaving the server with no usable wiki.
        if (enabled.length > 0) return enabled;
    }
    return Object.keys(catalogue);
}

// the global presets plus the ones added with /admin in this server.
function getCustomWikis(guildId) {
    const config = getServerConfig(guildId);
    const custom = config.customWikis;
    return custom && typeof custom === "object" && !Array.isArray(custom) ? custom : {};
}

function getServerWikis(guildId) {
    const removed = new Set(getRemovedWikiKeys(guildId));
    const all = { ...WIKIS, ...getCustomWikis(guildId) };
    if (removed.size === 0) return all;
    return Object.fromEntries(Object.entries(all).filter(([key]) => !removed.has(key)));
}

// built-in presets a server removed with /admin (reversible with Reset).
function getRemovedWikiKeys(guildId) {
    const list = getServerConfig(guildId).removedWikis;
    return Array.isArray(list) ? list.filter(key => typeof key === "string") : [];
}

function setRemovedWikiKeys(guildId, keys) {
    const id = String(guildId);
    try {
        return withStateLock(() => {
            const next = readSavedFromDisk();
            next[id] = next[id] || {};
            if (keys.length > 0) next[id].removedWikis = keys;
            else delete next[id].removedWikis;
            persist(next);
            saved = next;
            scheduleConfigBackup();
            return true;
        });
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return false;
    }
}

// removes a custom wiki, or marks a preset as removed for this server (that
// includes custom wikis inherited from editMe, which can't be deleted).
// accepts the internal key or the wiki prefix.
function removeWiki(guildId, key) {
    if (!guildId || !key) return false;
    const id = String(guildId);
    const resolved = resolveWikiKey(id, key) || key;
    if (saved[id]?.customWikis?.[resolved]) {
        return removeCustomWiki(id, resolved);
    }
    if (WIKIS[resolved] || getCustomWikis(id)[resolved]) {
        const removed = getRemovedWikiKeys(id);
        if (removed.includes(resolved)) return false;
        return setRemovedWikiKeys(id, [...removed, resolved]);
    }
    return false;
}

// a server that saved its own channel -> wiki map replaces the global one.
function getServerWikiMap(guildId) {
    const config = getServerConfig(guildId);
    const savedMap = config.wikiMap;
    if (savedMap && typeof savedMap === "object" && !Array.isArray(savedMap)) return savedMap;
    return WIKI_MAP || {};
}

function resolveWikiKey(guildId, value) {
    if (!value) return null;
    const catalogue = getServerWikis(guildId);
    const input = String(value).trim();
    if (catalogue[input]) return input;

    // wiki names are the user-facing identifier, matched case-insensitively.
    const lower = input.toLowerCase();
    const byName = Object.keys(catalogue).filter(key => String(catalogue[key].name || "").toLowerCase() === lower);
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) {
        // two wikis share a name apart from capitalisation: require exact case.
        const exact = byName.filter(key => catalogue[key].name === input);
        return exact.length === 1 ? exact[0] : null;
    }

    // prefixes still resolve for older configurations.
    return Object.keys(catalogue)
        .find(key => String(catalogue[key].prefix || "").toLowerCase() === lower) || null;
}

function getServerWiki(guildId, wikiKey) {
    if (!wikiKey) return null;
    const catalogue = getServerWikis(guildId);
    return catalogue[wikiKey] || catalogue[resolveWikiKey(guildId, wikiKey)] || null;
}

function setCustomWiki(guildId, key, wiki) {
    if (!guildId) return false;
    const id = String(guildId);
    const merged = getServerConfig(id);
    const catalogue = getServerWikis(id);
    const patch = {
        customWikis: { ...(merged.customWikis || {}), [key]: wiki }
    };
    if (Array.isArray(merged.wikis)) {
        // keep only wikis that still exist, then make sure the new one is on.
        patch.wikis = [...new Set([
            ...merged.wikis.filter(item => catalogue[item] || item === key),
            key
        ])];
    }
    return setServerOverrides(id, patch);
}

// replaces (or clears) the server's channel -> wiki map.
function setWikiMap(guildId, map) {
    if (!guildId) return false;
    const id = String(guildId);
    try {
        return withStateLock(() => {
            const next = readSavedFromDisk();
            next[id] = next[id] || {};
            if (Object.keys(map).length > 0) next[id].wikiMap = map;
            else delete next[id].wikiMap;
            persist(next);
            saved = next;
            scheduleConfigBackup();
            return true;
        });
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return false;
    }
}

function removeCustomWiki(guildId, key) {
    if (!guildId) return false;
    const id = String(guildId);
    try {
        return withStateLock(() => {
            const next = readSavedFromDisk();
            if (!next[id]?.customWikis?.[key]) return false;
            delete next[id].customWikis[key];
            if (Array.isArray(next[id].wikis)) next[id].wikis = next[id].wikis.filter(item => item !== key);
            if (next[id].defaultWiki === key) delete next[id].defaultWiki;
            persist(next);
            saved = next;
            scheduleConfigBackup();
            return true;
        });
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return false;
    }
}

// /user and [[User:X]] display options.
function getUserLookupConfig(guildId) {
    const config = getServerConfig(guildId);
    return {
        excludeImplicitGroups: config.excludeImplicitGroups !== false,
        hiddenGroups: Array.isArray(config.hiddenGroups)
            ? config.hiddenGroups.filter(group => typeof group === "string")
            : []
    };
}

// who may use interwiki links. an empty role list = everyone.
function getInterwikiRoles(guildId) {
    const list = getServerConfig(guildId).interwikiRoles;
    return Array.isArray(list) ? list.filter(id => typeof id === "string") : [];
}

function getWatcherChannel(guildId, kind) {
    const config = getServerConfig(guildId);
    const key = kind === "talk" ? "talkChannelId" : "deletionChannelId";
    const saved = config[key];
    if (saved) return saved;
    const fallback = kind === "talk" ? TALK_CHANNEL_ID : DELETION_CHANNEL_ID;
    // config.js channels belong to the deployment's primary (upload) server;
    // every other server configures its own in /panel.
    if (!guildId || String(guildId) === String(UPLOAD?.guildId)) return fallback || null;
    return null;
}

// these features run in one server each, so their saved settings are read from
// that server (config.js values are the defaults).
function getUploadConfig() {
    return { ...UPLOAD, ...(getServerConfig(UPLOAD?.guildId).upload || {}) };
}

function getTrackerConfig(guildId) {
    const id = guildId || TRACKER?.guildId;
    return { ...TRACKER, ...(getServerConfig(id).tracker || {}) };
}

// visit pings can use their own role; it falls back to the update role.
function getVisitPingRoleId(guildId) {
    const config = getServerConfig(guildId);
    return config.visitPingRoleId || getTrackerRoleId(guildId);
}

// every configured route with the server that supplied it (null = operator
// route from config.js). used to enforce route ownership at delivery.
function getTrackerRoutes() {
    const routes = new Map();
    for (const [channelId, universes] of Object.entries(TRACKER?.distribution || {})) {
        routes.set(channelId, { universes, ownerGuildId: null });
    }
    for (const [channelId, universes] of Object.entries(editMe?.default?.tracker?.distribution || {})) {
        routes.set(channelId, { universes, ownerGuildId: null });
    }
    const ids = new Set([
        ...Object.keys(saved),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ]);
    for (const id of ids) {
        const distribution = getServerConfig(id).tracker?.distribution;
        if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) continue;
        for (const [channelId, universes] of Object.entries(distribution)) {
            routes.set(channelId, { universes, ownerGuildId: String(id) });
        }
    }
    return routes;
}

// every server's saved distribution is merged over the global one, so a
// tracker configured in one server still tracks its channels.
function getTrackerDistributions() {
    const merged = {
        ...(TRACKER?.distribution || {}),
        ...(editMe?.default?.tracker?.distribution || {})
    };
    const ids = new Set([
        ...Object.keys(saved),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ]);
    for (const id of ids) {
        const distribution = getServerConfig(id).tracker?.distribution;
        if (distribution && typeof distribution === "object" && !Array.isArray(distribution)) {
            Object.assign(merged, distribution);
        }
    }
    return merged;
}
// every server's saved event distribution is merged over the global one, so
// event announcements follow the channels configured in any server.
function getEventTrackerDistributions() {
    const merged = {
        ...(EVENT_TRACKER?.distribution || {}),
        ...(editMe?.default?.eventTracker?.distribution || {})
    };
    const ids = new Set([
        ...Object.keys(saved),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ]);
    for (const id of ids) {
        const distribution = getServerConfig(id).eventTracker?.distribution;
        if (distribution && typeof distribution === "object" && !Array.isArray(distribution)) {
            Object.assign(merged, distribution);
        }
    }
    return merged;
}

// like getTrackerRoutes, but for event distribution routes: the server that
// supplied each channel mapping (null = operator default).
function getEventTrackerRoutes() {
    const routes = new Map();
    for (const [channelId, universes] of Object.entries(EVENT_TRACKER?.distribution || {})) {
        routes.set(channelId, { universes, ownerGuildId: null });
    }
    for (const [channelId, universes] of Object.entries(editMe?.default?.eventTracker?.distribution || {})) {
        routes.set(channelId, { universes, ownerGuildId: null });
    }
    const ids = new Set([
        ...Object.keys(saved),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ]);
    for (const id of ids) {
        const distribution = saved[id]?.eventTracker?.distribution ?? editMe?.[id]?.eventTracker?.distribution;
        if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) continue;
        for (const [channelId, universes] of Object.entries(distribution)) {
            routes.set(channelId, { universes, ownerGuildId: String(id) });
        }
    }
    return routes;
}

function getEventTrackerConfig(guildId) {
    // shared scheduler/query policy is operator-owned: without a guild only the
    // deployment defaults apply, never another guild's saved overrides.
    if (!guildId) return { ...EVENT_TRACKER };
    return { ...EVENT_TRACKER, ...(getServerConfig(guildId).eventTracker || {}) };
}

function getWatcherInterval(guildId, kind) {
    const config = getServerConfig(guildId);
    const key = kind === "talk" ? "talkCheckIntervalMs" : "deletionCheckIntervalMs";
    return config[key] || (kind === "talk" ? TALK_CHECK_INTERVAL_MS : DELETION_CHECK_INTERVAL_MS);
}

// channels the Twitter watcher relays to. channelIds is the current list;
// channelId is the legacy single-channel value kept for old configs and env.
function resolveTwitterChannelIds(watchConfig) {
    if (!watchConfig || typeof watchConfig !== "object") return [];
    const source = Array.isArray(watchConfig.channelIds)
        ? watchConfig.channelIds
        : (watchConfig.channelId ? [watchConfig.channelId] : []);
    return [...new Set(source.map(id => String(id ?? "").trim()).filter(Boolean))];
}

function getTwitterWatchConfig(guildId) {
    const base = { ...(TWITTER_WATCH || {}) };
    let watchConfig = base;
    const savedWatch = guildId ? getServerConfig(guildId).twitterWatch : null;
    if (savedWatch && typeof savedWatch === "object" && !Array.isArray(savedWatch)) {
        watchConfig = { ...base, ...savedWatch };
    }
    return { ...watchConfig, channelIds: resolveTwitterChannelIds(watchConfig) };
}

function getTwitterWatchGuildConfigs() {
    reloadIfChanged();
    const ids = new Set([
        ...Object.keys(saved),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ]);
    const out = [];
    for (const guildId of ids) {
        if (!getServerFeature(guildId, "twitterWatch")) continue;
        const cfg = getTwitterWatchConfig(guildId);
        out.push({ guildId: String(guildId), config: { ...cfg, enabled: true } });
    }
    return out;
}

// wiki the deletion watcher reads (config.js default, overridable per server).
// a server that doesn't have the deployment's default wiki falls back to its
// own default wiki instead of failing every check.
function getDeletionWiki(guildId) {
    const config = getServerConfig(guildId);
    if (config.deletionWiki) return config.deletionWiki;
    const catalogue = getServerWikis(guildId);
    if (DELETION_WIKI && catalogue[DELETION_WIKI]) return DELETION_WIKI;
    return getDefaultWikiKey(guildId) || DELETION_WIKI;
}

// normalizes a category setting to a "Category:Name" title. the "Category:"
// prefix is optional, and spaces and underscores are interchangeable (mediawiki
// treats them the same), so every wiki's way of naming its deletion category
// works. the result uses underscores, the canonical wiki form.
function normalizeCategoryTitle(value, fallback = DELETION_CATEGORY || "Category:Candidates_for_deletion") {
    const toTitle = (input) => {
        const raw = String(input ?? "").trim();
        if (!raw) return null;
        const match = raw.match(/^category\s*:\s*(.*)$/i);
        const name = (match ? match[1] : raw).trim().replace(/[_\s]+/g, "_");
        return name ? `Category:${name}` : null;
    };
    return toTitle(value) || toTitle(fallback) || "Category:Candidates_for_deletion";
}

// the category name as people write it: no namespace prefix, spaces instead of
// underscores. used for hints and placeholders, never for queries.
function formatCategoryName(value) {
    return String(value ?? "").replace(/^category\s*:\s*/i, "").replace(/_/g, " ").trim();
}

// category the deletion watcher reads (config.js default, overridable per server).
function getDeletionCategory(guildId) {
    const config = getServerConfig(guildId);
    return normalizeCategoryTitle(config.deletionCategory);
}

// role pinged by deletion notices, stored as a role ID. no default: a server
// only pings a role it selected itself.
function getDeletionRoleId(guildId) {
    const config = getServerConfig(guildId);
    return config.deletionRoleId || null;
}

// wikis the talk page watcher monitors. empty selection falls back to the
// server's default wiki.
function getTalkWikis(guildId) {    const config = getServerConfig(guildId);
    const catalogue = getServerWikis(guildId);
    const selected = Array.isArray(config.talkWikis)
        ? config.talkWikis.filter(key => catalogue[key])
        : [];
    if (selected.length > 0) return selected;
    const fallback = getDefaultWikiKey(guildId)
        || (catalogue[TALK_WIKI] ? TALK_WIKI : null)
        || Object.keys(catalogue)[0];
    return fallback ? [fallback] : [];
}

function isWikiEnabled(guildId, wikiKey) {
    if (!wikiKey) return true;
    return getEnabledWikiKeys(guildId).includes(wikiKey);
}

function getDefaultWikiKey(guildId) {
    const config = getServerConfig(guildId);
    const catalogue = getServerWikis(guildId);

    // an explicit default only counts when that wiki is enabled here.
    if (config.defaultWiki && catalogue[config.defaultWiki] && isWikiEnabled(guildId, config.defaultWiki)) {
        return config.defaultWiki;
    }

    // otherwise use the default of the enabled set, or the first enabled wiki.
    const enabled = getEnabledWikiKeys(guildId);
    return enabled.find(key => catalogue[key]?.default) || enabled[0] || null;
}

function getServerProfile(guildId) {
    const config = getServerConfig(guildId);
    return {
        name: typeof config.name === "string" ? config.name : "",
        pfp: typeof config.pfp === "string" ? config.pfp : "",
        bio: typeof config.bio === "string" ? config.bio : "",
        banner: typeof config.banner === "string" ? config.banner : ""
    };
}

function getTrackerRoleId(guildId) {
    const config = getServerConfig(guildId);
    return config.trackerRoleId || TRACKER?.roleId || null;
}

// custom emoji shown on /speedrun buttons (falls back to config.js).
function getSpeedrunEmoji(guildId) {
    const config = getServerConfig(guildId);
    return config.speedrunEmoji || EMOJIS?.speedrun || null;
}

// custom emoji shown in contribution score lists (falls back to config.js).
function getContribsEmoji(guildId) {
    const config = getServerConfig(guildId);
    return config.contribsEmoji || EMOJIS?.contribs || null;
}

// a saved list only replaces the defaults when it has entries: an empty one
// means the field was cleared, so the config.js defaults apply again.
function resolveGameShortcutList(savedList, defaults) {
    if (savedList && typeof savedList === "object" && !Array.isArray(savedList) && Object.keys(savedList).length > 0) {
        return savedList;
    }
    return defaults && typeof defaults === "object" && !Array.isArray(defaults) ? defaults : {};
}

// named shortcuts for /game and [[game:...]], e.g. { crossroads: "1818" }.
// GAME_SHORTCUTS from config.js is the deployment list; a server's saved list
// (from /panel) replaces it. names match case-insensitively.
function getGameShortcuts(guildId) {
    const raw = resolveGameShortcutList(getServerConfig(guildId).gameShortcuts, GAME_SHORTCUTS);
    const shortcuts = {};
    for (const [name, value] of Object.entries(raw)) {
        const key = String(name).trim();
        if (!key || value === null || value === undefined || value === "") continue;
        shortcuts[key] = String(value).trim();
    }
    return shortcuts;
}

// accent color for the bot's container cards, as an RGB integer, or null when
// none is set. accepts "#rrggbb" from config.js and an integer from /panel.
function getContainerColor(guildId) {
    const value = getServerConfig(guildId).containerColor;
    if (typeof value === "string") {
        const match = value.trim().match(/^#?([0-9a-f]{6})$/i);
        return match ? parseInt(match[1], 16) : null;
    }
    return Number.isInteger(value) && value >= 0 && value <= 0xFFFFFF ? value : null;
}

const DEVELOPER_ADMIN_USER_IDS = new Set(["538674236127182866"]);

function isAdminUser(userId) {
    const id = String(userId);
    return DEVELOPER_ADMIN_USER_IDS.has(id) || ADMIN_USER_IDS.map(String).includes(id);
}

// applies the saved profile to the bot's per-server profile. with changedKeys,
// only those fields are sent (so clearing a field removes it); without it,
// only non-empty fields are applied (so a restart doesn't wipe anything).
async function applyServerProfile(guild, changedKeys = null) {
    if (!guild?.members?.editMe) return;
    const profile = getServerProfile(guild.id);
    const options = {};

    const set = (key, option, value, maxLength) => {
        if (changedKeys) {
            if (!changedKeys.includes(key)) return;
            options[option] = value ? String(value).slice(0, maxLength) : null;
        } else if (value) {
            options[option] = String(value).slice(0, maxLength);
        }
    };

    set("name", "nick", profile.name, 32);
    set("bio", "bio", profile.bio, 190);
    set("pfp", "avatar", profile.pfp, 2000);
    set("banner", "banner", profile.banner, 2000);

    // a guild avatar/banner URL contains its server id: never apply one that
    // belongs to a different server.
    const fromOtherGuild = url => {
        const match = String(url || "").match(/\/guilds\/(\d+)\//);
        return Boolean(match && match[1] !== String(guild.id));
    };
    for (const option of ["avatar", "banner"]) {
        if (options[option] && fromOtherGuild(options[option])) {
            console.warn(`Refusing to apply the ${option} from another server to ${guild.id}.`);
            delete options[option];
        }
    }

    if (Object.keys(options).length === 0) return;
    await guild.members.editMe({
        ...options,
        reason: "Per-server profile configured with /admin"
    });
}

// old tracker entries used update/visit/ping; normalize them to the split flags.
// the universe id also moved from `universeId` to `id`.
function migrateDistribution(distribution) {
    if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) return false;
    let changed = false;

    for (const [channelId, universes] of Object.entries(distribution)) {
        const list = Array.isArray(universes) ? universes : [universes];
        const migrated = list.map(entry => {
            if (!entry || typeof entry !== "object") return entry;
            const next = { ...entry };
            let entryChanged = false;

            if (next.universeId !== undefined) {
                if (next.id === undefined) next.id = next.universeId;
                delete next.universeId;
                entryChanged = true;
            }

            if (next.update !== undefined) {
                if (next.updateSet === undefined) next.updateSet = next.update;
                delete next.update;
                entryChanged = true;
            }
            if (next.visit !== undefined) {
                if (next.visitSet === undefined) next.visitSet = next.visit;
                delete next.visit;
                entryChanged = true;
            }
            if (next.ping !== undefined) {
                if (next.updatePing === undefined) {
                    next.updatePing = next.ping;
                    entryChanged = true;
                }
                if (next.visitPing === undefined && next.ping === true) {
                    next.visitPing = true;
                    entryChanged = true;
                }
                // `ping` is kept: the event tracker still reads it for shared
                // routes, and ping:false must keep suppressing its mentions.
            }
            if (entryChanged) changed = true;
            return next;
        });
        distribution[channelId] = Array.isArray(universes) ? migrated : migrated[0];
    }

    return changed;
}

// /game moved from the commands list to the robloxGame feature. carry the old
// toggle over once (then drop it) so a disabled /game stays disabled and the
// feature is the only control.
function migrateLegacyGameSetting(entry) {
    if (!entry || typeof entry !== "object") return false;
    const commands = entry.commands;
    if (!commands || typeof commands !== "object" || Array.isArray(commands)) return false;
    if (typeof commands.game !== "boolean") return false;

    const features = entry.features && typeof entry.features === "object" && !Array.isArray(entry.features)
        ? entry.features
        : {};
    if (features.robloxGame === undefined) features.robloxGame = commands.game;
    entry.features = features;
    delete commands.game;
    return true;
}

// old configurations referenced wikis by key. keys still resolve, but drop
// references to wikis that no longer exist so the name-based editor stays clean.
function migrateSavedConfig(config) {
    let changed = false;
    for (const [id, entry] of Object.entries(config)) {
        if (!entry || typeof entry !== "object") continue;
        // the interwiki user select is gone: purge its saved grants.
        if (entry.interwikiUsers !== undefined) {
            delete entry.interwikiUsers;
            changed = true;
        }
        const custom = entry.customWikis && typeof entry.customWikis === "object" ? entry.customWikis : {};
        // effective catalogue for this server, including inherited entries.
        const catalogue = {
            ...WIKIS,
            ...(editMe?.default?.customWikis || {}),
            ...(editMe?.[id]?.customWikis || {}),
            ...custom
        };
        // arrays replace instead of merging (same rule as getServerConfig).
        const removedList = Array.isArray(entry.removedWikis)
            ? entry.removedWikis
            : Array.isArray(editMe?.[id]?.removedWikis)
                ? editMe[id].removedWikis
                : (editMe?.default?.removedWikis || []);
        for (const key of removedList) {
            delete catalogue[key];
        }

        if (Array.isArray(entry.wikis)) {
            const filtered = [...new Set(entry.wikis.filter(key => catalogue[key]))];
            if (filtered.length !== entry.wikis.length) {
                entry.wikis = filtered;
                changed = true;
            }
        }
        if (Array.isArray(entry.talkWikis)) {
            const filtered = entry.talkWikis.filter(key => catalogue[key]);
            if (filtered.length !== entry.talkWikis.length) {
                entry.talkWikis = filtered;
                changed = true;
            }
        }
        if (entry.defaultWiki && !catalogue[entry.defaultWiki]) {
            delete entry.defaultWiki;
            changed = true;
        }
        if (entry.wikiMap && typeof entry.wikiMap === "object" && !Array.isArray(entry.wikiMap)) {
            for (const [channelId, key] of Object.entries(entry.wikiMap)) {
                if (!catalogue[key]) {
                    delete entry.wikiMap[channelId];
                    changed = true;
                }
            }
        }
        if (migrateLegacyGameSetting(entry)) changed = true;
        if (migrateDistribution(entry.tracker?.distribution)) changed = true;
        // event routes use the same universe entry shape as the tracker.
        if (migrateDistribution(entry.eventTracker?.distribution)) changed = true;
    }
    return changed;
}

// load saved settings (or the newest backup) once when the module is first used.
load();

// migrate old key-based references once, then keep the cleaned file.
if (migrateSavedConfig(saved)) {
    try {
        withStateLock(() => {
            // migrate the latest on-disk snapshot so a stale memory copy can't
            // overwrite another instance's settings.
            const current = readSavedFromDisk();
            migrateSavedConfig(current);
            persist(current);
            saved = current;
        });
        console.log("serverConfig: migrated old saved settings.");
    } catch (error) {
        console.warn("Could not write the migrated server config:", error.message);
    }
}

// fills in profile values that discord already has but the data file lost
// (for example after a redeploy), so the panel knows about them again.
function captureServerProfile(guild) {
    const member = guild?.members?.me;
    if (!member) return false;

    const profile = getServerProfile(guild.id);
    const patch = {};
    if (!profile.name && member.nickname) patch.name = member.nickname;
    if (!profile.pfp && typeof member.avatarURL === "function") {
        const avatar = member.avatarURL({ size: 256 });
        if (avatar) patch.pfp = avatar;
    }
    if (!profile.banner && typeof member.bannerURL === "function") {
        const banner = member.bannerURL({ size: 1024 });
        if (banner) patch.banner = banner;
    }
    if (Object.keys(patch).length === 0) return false;
    return setServerOverrides(guild.id, patch);
}

module.exports = {
    getServerConfig,
    getSavedConfig,
    getConfiguredGuildIds,
    isServerConfigured,
    setServerOverrides,
    resetServerOverrides,
    archiveServerConfig,
    restoreServerConfig,
    createBackup,
    startConfigBackups,
    getServerCommandEnabled,
    isCommandInAnyServer,
    isCommandAvailableInServer,
    isFeatureAvailableInServer,
    getServerFeature,
    isSpeedrunGameEnabled,
    getEnabledWikiKeys,
    getServerWikis,
    getServerWiki,
    resolveWikiKey,
    getServerWikiMap,
    getCustomWikis,
    getRemovedWikiKeys,
    removeWiki,
    setCustomWiki,
    removeCustomWiki,
    setWikiMap,
    getWatcherChannel,
    getUserLookupConfig,
    getInterwikiRoles,
    getUploadConfig,
    getTrackerConfig,
    getTrackerDistributions,
    getTrackerRoutes,
    getEventTrackerRoutes,
    getVisitPingRoleId,
    getEventTrackerConfig,
    getEventTrackerDistributions,
    getWatcherInterval,
    getTwitterWatchConfig,
    getTwitterWatchGuildConfigs,
    resolveTwitterChannelIds,
    getTalkWikis,
    getDeletionWiki,
    getDeletionCategory,
    getDeletionRoleId,
    normalizeCategoryTitle,
    formatCategoryName,
    isWikiEnabled,
    getDefaultWikiKey,
    getServerProfile,
    getTrackerRoleId,
    getSpeedrunEmoji,
    getContribsEmoji,
    getGameShortcuts,
    resolveGameShortcutList,
    getContainerColor,
    isAdminUser,
    applyServerProfile,
    captureServerProfile,
    // exported so the migration of older saved formats can be tested.
    migrateSavedConfig
};
