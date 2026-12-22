// Runtime state files: where they live, how legacy locations migrate and how
// they are written atomically. Kept apart from the other utilities so modules
// that only need formatting or fetching don't pull in the filesystem.
const fs = require("fs");
const path = require("path");

const ROOT_DIR = path.join(__dirname, "..", "..");
// runtime state files live in monitor/ (watchers, eyestalk).
const MONITOR_DIR = path.join(ROOT_DIR, "monitor");
// saved configuration and tracker checkpoints live in data/.
const DATA_DIR = path.join(ROOT_DIR, "data");

// returns the file path inside `directory`, moving an old file there the first
// time so existing baselines survive the change.
function resolveFileIn(directory, name, legacyNames = []) {
    const target = path.join(directory, name);
    if (fs.existsSync(target)) return target;

    for (const legacy of legacyNames) {
        const oldPath = path.join(ROOT_DIR, legacy);
        if (!fs.existsSync(oldPath)) continue;
        try {
            fs.mkdirSync(directory, { recursive: true });
            fs.renameSync(oldPath, target);
            console.log(`Moved ${legacy} to ${path.relative(ROOT_DIR, target)}.`);
            // drop the old folder when it's now empty (never the repo root).
            const legacyDir = path.dirname(oldPath);
            if (legacyDir !== ROOT_DIR) {
                try {
                    if (fs.readdirSync(legacyDir).length === 0) fs.rmdirSync(legacyDir);
                } catch {}
            }
        } catch (error) {
            console.warn(`Could not move ${legacy} to ${path.relative(ROOT_DIR, target)}:`, error.message);
            // another process may have completed the move meanwhile: prefer
            // the migrated file, and only fall back to a legacy file that
            // still exists.
            if (fs.existsSync(target)) return target;
            if (fs.existsSync(oldPath)) return oldPath;
        }
        break;
    }
    return target;
}

function resolveStateFile(name, legacyNames = []) {
    return resolveFileIn(MONITOR_DIR, name, legacyNames);
}

function resolveDataFile(name, legacyNames = []) {
    return resolveFileIn(DATA_DIR, name, legacyNames);
}

// writes JSON atomically (temp file + rename), so a crash or a full disk can
// never leave a half-written state file. throws when the write fails, leaving
// the error policy to each caller.
function writeStateFile(filePath, data) {
    const tempPath = `${filePath}.tmp`;
    try {
        fs.writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`);
        fs.renameSync(tempPath, filePath);
    } catch (error) {
        try {
            fs.rmSync(tempPath, { force: true });
        } catch {}
        throw error;
    }
}

module.exports = { MONITOR_DIR, DATA_DIR, resolveStateFile, resolveDataFile, writeStateFile };
