const fs = require("fs");
const path = require("path");
const { CONFIG_BACKUP } = require("../../config.js");
const { BACKUP_DIR, LEGACY_BACKUP_DIR, BACKUP_PATTERN, STATE_PATH } = require("./paths.js");

function ensureBackupDir() {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

// backups used to live in backups/ next to data/. move them once so the
// restore-on-corruption path still finds the newest snapshot.
function migrateLegacyBackups() {
    if (!fs.existsSync(LEGACY_BACKUP_DIR)) return;
    try {
        ensureBackupDir();
        for (const name of fs.readdirSync(LEGACY_BACKUP_DIR)) {
            if (name === ".gitkeep") continue;
            const source = path.join(LEGACY_BACKUP_DIR, name);
            const target = path.join(BACKUP_DIR, name);
            if (fs.existsSync(target)) continue;
            fs.renameSync(source, target);
        }
        // retire the old folder once nothing is left in it.
        if (fs.readdirSync(LEGACY_BACKUP_DIR).every(name => name === ".gitkeep")) {
            fs.rmSync(path.join(LEGACY_BACKUP_DIR, ".gitkeep"), { force: true });
            fs.rmdirSync(LEGACY_BACKUP_DIR);
        }
        console.log("serverConfig: moved backups/ into data/backups/.");
    } catch (error) {
        console.warn("serverConfig: could not move backups/ into data/backups/:", error.message);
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
    console.log(`serverConfig: backing up to data/backups/ every ${Math.round(ms / 60000)} minutes.`);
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

module.exports = {
    ensureBackupDir,
    migrateLegacyBackups,
    listBackups,
    pruneBackups,
    createBackup,
    startConfigBackups,
    scheduleConfigBackup
};
