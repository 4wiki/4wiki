const { getServerConfig, getServerFeature } = require("../../serverConfig.js");

const PERIODS = ["30d", "90d", "6m", "1y", "all"];
const DEFAULT_HEATMAP_CONFIG = Object.freeze({
    enabled: true,
    defaultPeriod: "30d",
    crossWikiSupport: true,
    namespaceFiltering: false,
    maxHistory: 5000,
    followProfilePictureAccent: false,
    backgroundColor: null
});

function getHeatmapConfig(guildId) {
    const saved = getServerConfig(guildId).heatmap;
    const source = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    const maxHistory = Number(source.maxHistory);
    return {
        enabled: getServerFeature(guildId, "heatmaps"),
        defaultPeriod: PERIODS.includes(source.defaultPeriod) ? source.defaultPeriod : DEFAULT_HEATMAP_CONFIG.defaultPeriod,
        crossWikiSupport: typeof source.crossWikiSupport === "boolean"
            ? source.crossWikiSupport
            : DEFAULT_HEATMAP_CONFIG.crossWikiSupport,
        namespaceFiltering: source.namespaceFiltering === true,
        maxHistory: Number.isInteger(maxHistory) && maxHistory >= 100 && maxHistory <= 20000
            ? maxHistory
            : DEFAULT_HEATMAP_CONFIG.maxHistory,
        followProfilePictureAccent: source.followProfilePictureAccent === true,
        backgroundColor: typeof source.backgroundColor === "string" &&
            /^#[0-9a-f]{6}$/i.test(source.backgroundColor)
            ? source.backgroundColor
            : DEFAULT_HEATMAP_CONFIG.backgroundColor
    };
}

module.exports = { PERIODS, DEFAULT_HEATMAP_CONFIG, getHeatmapConfig };
