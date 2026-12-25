// Public entry point for per-server configuration. The implementation is
// split by concern: store (persistence), backup (snapshots) and accessors
// (precedence rules and feature settings).
const store = require("./config/store.js");
const backup = require("./config/backup.js");
const accessors = require("./config/accessors.js");

module.exports = { ...store, ...backup, ...accessors };
