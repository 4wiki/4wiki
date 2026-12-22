// File locations of the saved server configuration and its backups.
const path = require("path");
const { DATA_DIR } = require("../utils/state.js");

const STATE_PATH = path.join(DATA_DIR, "server-config.json");
const LOCK_PATH = path.join(DATA_DIR, "server-config.lock");
const BACKUP_DIR = path.join(DATA_DIR, "backups");
// older deployments kept the backups next to data/; migrated on first load.
const LEGACY_BACKUP_DIR = path.join(__dirname, "..", "..", "backups");
const BACKUP_PATTERN = /^server-config-.*\.json$/;

module.exports = { DATA_DIR, STATE_PATH, LOCK_PATH, BACKUP_DIR, LEGACY_BACKUP_DIR, BACKUP_PATTERN };
