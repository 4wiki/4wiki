// Custom ids and the one-time nonce registry shared by the panel, its
// renderer and the modal handlers.
const crypto = require("crypto");

const EDIT_PREFIX = "admin:edit:";
const MODAL_PREFIX = "admin:modal:";
const RESET_ID = "admin:reset";
const EXPORT_ID = "admin:export";
const BACK_ID = "admin:back";
const CONFIG_SELECT = "admin:select:config";
const MISC_SELECT = "admin:select:misc";

// each opened modal gets a unique nonce, bound to the server it was built for,
// so a submission from another server (or an old form) can never be applied.
const issuedModals = new Map();
const MODAL_TTL_MS = 15 * 60 * 1000;

function createModalId(type, guildId, origin = "component") {
    const nonce = crypto.randomBytes(3).toString("hex");
    const now = Date.now();
    for (const [key, value] of issuedModals) {
        if (now - value.at > MODAL_TTL_MS) issuedModals.delete(key);
    }
    issuedModals.set(nonce, { type, guildId: String(guildId || ""), origin, at: now });
    return `${MODAL_PREFIX}${type}:${nonce}`;
}

module.exports = {
    EDIT_PREFIX,
    MODAL_PREFIX,
    RESET_ID,
    EXPORT_ID,
    BACK_ID,
    CONFIG_SELECT,
    MISC_SELECT,
    issuedModals,
    MODAL_TTL_MS,
    createModalId
};
