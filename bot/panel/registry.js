// Panel modal builders register themselves here, so a new editor can be added
// without touching adminPanel.js.
const builders = new Map();

function registerPanelModal(type, build) {
    if (typeof type !== "string" || typeof build !== "function") {
        throw new TypeError("registerPanelModal(type, build) needs a type and a builder function.");
    }
    builders.set(type, build);
}

function getPanelModal(type) {
    return builders.get(type) || null;
}

module.exports = { registerPanelModal, getPanelModal };
