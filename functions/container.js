const { ContainerBuilder } = require("discord.js");
const { getContainerColor } = require("./serverConfig.js");

// Creates a components v2 container with the server's Appearance accent color.
// A container that sets its own color afterwards keeps it, so specific cards
// (like cosmetic rarity colors) still win over the server default.
function newContainer(guildId = null) {
    const container = new ContainerBuilder();
    const color = getContainerColor(guildId);
    if (color !== null) container.setAccentColor(color);
    return container;
}

module.exports = { newContainer };
