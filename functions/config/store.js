const fs = require("fs");
const path = require("path");
const { editMe, WIKIS } = require("../../config.js");
const { DATA_DIR, BACKUP_DIR, STATE_PATH, LOCK_PATH } = require("./paths.js");
const { listBackups, createBackup, migrateLegacyBackups, scheduleConfigBackup } = require("./backup.js");

let saved = {};

function getSavedState() {
    return saved;
}

function setSavedState(next) {
    saved = next;
}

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

// read-modify-write of the saved config under the interprocess lock. `mutate`
// gets the latest on-disk snapshot; returning false skips the write.
function updateSavedConfig(mutate) {
    try {
        return withStateLock(() => {
            const next = readSavedFromDisk();
            if (mutate(next) === false) return false;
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

function setServerOverrides(guildId, patch) {
    if (!guildId) return false;
    const id = String(guildId);
    return updateSavedConfig(next => {
        next[id] = deepMerge(next[id] || {}, patch);
    });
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
migrateLegacyBackups();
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

module.exports = {
    getSavedState,
    setSavedState,
    reloadIfChanged,
    readJson,
    readSavedFromDisk,
    persist,
    sleepSync,
    withStateLock,
    load,
    isPlainObject,
    deepMerge,
    setServerOverrides,
    updateSavedConfig,
    resetServerOverrides,
    archiveServerConfig,
    isProfileOnlyConfig,
    restoreServerConfig,
    migrateDistribution,
    migrateLegacyGameSetting,
    migrateSavedConfig
};
