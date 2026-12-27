const { getServerConfig } = require("../../serverConfig.js");

const PERIODS = ["30d", "90d", "6m", "1y", "all"];
const DEFAULT_HEATMAP_CONFIG = Object.freeze({
    enabled: false,
    defaultPeriod: "30d",
    crossWikiSupport: true,
    namespaceFiltering: false,
    maxHistory: 5000,
    followProfilePictureAccent: false
});

function getHeatmapConfig(guildId) {
    const saved = getServerConfig(guildId).heatmap;
    const source = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    const maxHistory = Number(source.maxHistory);
    return {
        enabled: source.enabled === true,
        defaultPeriod: PERIODS.includes(source.defaultPeriod) ? source.defaultPeriod : DEFAULT_HEATMAP_CONFIG.defaultPeriod,
        crossWikiSupport: typeof source.crossWikiSupport === "boolean"
            ? source.crossWikiSupport
            : DEFAULT_HEATMAP_CONFIG.crossWikiSupport,
        namespaceFiltering: source.namespaceFiltering === true,
        maxHistory: Number.isInteger(maxHistory) && maxHistory >= 100 && maxHistory <= 20000
            ? maxHistory
            : DEFAULT_HEATMAP_CONFIG.maxHistory,
        followProfilePictureAccent: source.followProfilePictureAccent === true
    };
}

module.exports = { PERIODS, DEFAULT_HEATMAP_CONFIG, getHeatmapConfig };
