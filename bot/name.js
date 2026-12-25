const { BOT_NAME } = require("../config.js");
const { REPOSITORY_URL } = require("./version.js");

let discordBotName;

function getBotName() {
    return BOT_NAME || discordBotName || "Discord bot";
}

function setDiscordBotName(name) {
    if (!BOT_NAME && name) discordBotName = name;
}

// single source of truth for the HTTP User-Agent sent to mediawiki APIs.
// format follows the target wiki's user agent policy (e.g. Miraheze Tech:User Agents):
//   "Wiki bot for Discord (<bot name>); <repository URL>"
// don't mimic a browser UA; keep contact details (repo URL) present.
function getBotUserAgent() {
    return `Wiki bot for Discord (${getBotName()}); ${REPOSITORY_URL}`;
}

module.exports = { getBotName, setDiscordBotName, getBotUserAgent };
