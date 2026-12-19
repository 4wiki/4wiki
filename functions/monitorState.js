const fs = require("fs");
const path = require("path");

// all runtime state files live in monitor/.
const MONITOR_DIR = path.join(__dirname, "..", "monitor");

// returns the state file path, moving an old file into monitor/ the first time
// so existing baselines survive the change.
function resolveStateFile(name, legacyNames = []) {
    const target = path.join(MONITOR_DIR, name);
    if (!fs.existsSync(target)) {
        for (const legacy of legacyNames) {
            const oldPath = path.join(__dirname, "..", legacy);
            if (!fs.existsSync(oldPath)) continue;
            try {
                fs.mkdirSync(MONITOR_DIR, { recursive: true });
                fs.renameSync(oldPath, target);
                console.log(`Moved ${legacy} to monitor/${name}.`);
                // drop the old folder when it's now empty (never the repo root).
                const legacyDir = path.dirname(oldPath);
                if (legacyDir !== path.join(__dirname, "..")) {
                    try {
                        if (fs.readdirSync(legacyDir).length === 0) fs.rmdirSync(legacyDir);
                    } catch {}
                }
            } catch (error) {
                console.warn(`Could not move ${legacy} to monitor/${name}:`, error.message);
                // another process may have completed the move meanwhile: prefer
                // the migrated file, and only fall back to a legacy file that
                // still exists.
                if (fs.existsSync(target)) return target;
                if (fs.existsSync(oldPath)) return oldPath;
            }
            break;
        }
    }
    return target;
}

module.exports = { MONITOR_DIR, resolveStateFile };
