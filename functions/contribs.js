const { fetch, assertJsonResponse } = require("./utils/index.js");
const { getServerConfig } = require("./serverConfig.js");
const { EMOJIS } = require("../config.js");
const { getBotUserAgent } = require("../bot/name.js");
const { registerPanelModal } = require("../bot/panel/registry.js");
const { textInput } = require("../bot/panel/fields.js");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags } = require("discord.js");

// The ContributionScores extension is checked once per wiki (6h cache).
const extensionCache = new Map();
const EXTENSION_CACHE_MS = 6 * 60 * 60 * 1000;

async function hasContributionScores(wikiConfig) {
    if (!wikiConfig?.apiEndpoint) return false;
    const cached = extensionCache.get(wikiConfig.apiEndpoint);
    if (cached && Date.now() < cached.expiresAt) return cached.supported;

    let supported = false;
    // only a successful, valid extension list may be cached: timeouts, HTTP
    // errors and API errors stay retryable.
    let cacheable = false;
    try {
        const params = new URLSearchParams({
            action: "query",
            format: "json",
            formatversion: "2",
            meta: "siteinfo",
            siprop: "extensions"
        });
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(5000)
        });
        if (res.ok) {
            const data = await res.json();
            const extensions = data.query?.extensions;
            if (Array.isArray(extensions)) {
                supported = extensions.some(extension =>
                    String(extension.name || "").toLowerCase() === "contributionscores"
                );
                cacheable = true;
            }
        }
    } catch (error) {
        console.warn("Failed to check the ContributionScores extension:", error.message);
    }

    if (cacheable) {
        extensionCache.set(wikiConfig.apiEndpoint, { supported, expiresAt: Date.now() + EXTENSION_CACHE_MS });
    }
    return supported;
}

async function getContributionScores(wikiConfig, days = "7", emojiId = null) {
    try {
        const params = new URLSearchParams({
            action: "parse",
            format: "json",
            text: `{{Special:ContributionScores/10/${days}}}`,
            prop: "text",
            disablelimitreport: "true"
        });

        const url = `${wikiConfig.apiEndpoint}?${params.toString()}`;
        const res = await fetch(url, { headers: { "User-Agent": getBotUserAgent() } });
        await assertJsonResponse(res);
        const json = await res.json();
        const html = json.parse?.text?.["*"];

        if (!html) return {
            title: "Special:ContributionScores",
            result: "No content available."
        };

        // basic regex to pull the username and score from the html table
        const rows = html.split('<tr class="">');
        rows.shift(); // remove header

        // mediawiki Contribution Scores extension: 0 = all time
        // https://www.mediawiki.org/wiki/Extension:Contribution_Scores
        const periodLabel = days === "0" ? "all time" : `the past ${days} days`;

        let dataSummary = `## Edit leaderboard for [${wikiConfig.name}](${wikiConfig.articlePath}Special:ContributionScores)\n`;
        dataSummary += `-# Top 10 users over ${periodLabel}\n`;
        
        // extract raw data into an array
        const userData = rows.map((row) => {
            const user = row.match(/<bdi>(.*?)<\/bdi>/)?.[1] || "Unknown";
            const stats = [...row.matchAll(/>([\d,]+)\s*<\/td>/g)];
            
            // grab the score (index 1) and edits (index 3)
            const score = stats[1] ? stats[1][1].replace(/,/g, '') : "0";
            const edits = stats[3] ? stats[3][1] : "0";
            
            return { user, score, edits };
        });
        
        // find the character length of the highest number (e.g., "100" = 3)
        const maxScoreLength = Math.max(...userData.map(d => d.score.length), 1);
        const maxEditLength = Math.max(...userData.map(d => d.edits.length), 1);
        
        // loop through the data and build the string with padding
        const scoreEmojiId = emojiId || EMOJIS?.contribs;
        const scoreEmoji = scoreEmojiId ? `<:playerpoint:${scoreEmojiId}> ` : "";
        userData.forEach((data, i) => {
            const paddedScore = data.score.padStart(maxScoreLength, ' ');
            const paddedEdits = data.edits.padStart(maxEditLength, ' ');
            const usernamePath = encodeURIComponent(data.user.trim().replace(/\s+/g, "_"));

            dataSummary += `${i + 1}. ${scoreEmoji}\`${paddedScore}\`    ✏️ \`${paddedEdits}\`    **[@${data.user}](${wikiConfig.articlePath}User:${usernamePath})**\n`;
        });

        return {
            title: "Special:ContributionScores",
            result: dataSummary
        };
    } catch (err) {
        console.error("Error fetching contribution scores.", {
            context: {
                operation: "fetching Special:ContributionScores",
                wiki: wikiConfig.name,
                apiEndpoint: wikiConfig.apiEndpoint,
                periodDays: days
            },
            error: err
        });
        return { error: "Failed to fetch leaderboard data." };
    }
}

async function handleContribScoresRequest(request, { toggleContribScore, WIKIS, buildPageEmbed, botToAuthorMap, pruneMap, wikiConfig: requestedWikiConfig = null, category = "7", emoji = null }) {
    if (!toggleContribScore) {
        await request.reply({ content: 'Contribution scores are currently disabled.', flags: MessageFlags.Ephemeral });
        return;
    }
    const isInteraction = typeof request.deferReply === 'function';
    const wikiKey = isInteraction
        ? request.options.getString('wiki') || (Object.keys(WIKIS).length === 1 ? Object.keys(WIKIS)[0] : null)
        : null;
    const wikiConfig = requestedWikiConfig || WIKIS[wikiKey];

    if (isInteraction && !request.deferred && !request.replied) {
        const ephemeral = request.options.getBoolean('ephemeral');
        await request.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
    }

    const sendError = async (content) => {
        if (isInteraction) return await request.editReply({ content });
        return await request.reply({ content, flags: MessageFlags.Ephemeral });
    };

    if (!wikiConfig) {
        await sendError('Unknown wiki selection.');
        return;
    }

    if (!(await hasContributionScores(wikiConfig))) {
        await sendError('Contribution scores are not available on this wiki (the ContributionScores extension is missing).');
        return;
    }

    try {
        const result = await getContributionScores(wikiConfig, category, emoji);
        
        if (result.error) {
            if (isInteraction) return await request.editReply({ content: result.error });
            return await request.reply({ content: result.error });
        } else {
            const container = buildPageEmbed(result.title, result.result, null, wikiConfig, null, null, request.guildId);
            // the help button shares the row with the "View list" link button.
            const helpButton = new ButtonBuilder()
                .setCustomId("contribs:help")
                .setLabel("What does this mean?")
                .setStyle(ButtonStyle.Secondary);
            const row = (container.components || []).find(component => typeof component?.addComponents === "function");
            if (row) row.addComponents(helpButton);
            else if (typeof container.addActionRowComponents === "function") container.addActionRowComponents(new ActionRowBuilder().addComponents(helpButton));
            else if (typeof container.addComponents === "function") container.addComponents(helpButton);
            const payload = {
                components: [container],
                flags: MessageFlags.IsComponentsV2
            };
            const response = isInteraction
                ? await request.editReply(payload)
                : await request.reply(payload);
            if (response && response.id) {
                if (request.user?.id) {
                    botToAuthorMap.set(response.id, request.user.id);
                    pruneMap(botToAuthorMap);
                }
            }
            return response;
        }
    } catch (err) {
        console.error("Error in handleContribScoresRequest.", {
            context: {
                operation: "fetching contribution scores",
                wiki: wikiConfig.name,
                apiEndpoint: wikiConfig.apiEndpoint,
                periodDays: category
            },
            error: err
        });
        if (err?.code === 10062) {
            console.error("Failed to respond to contribution scores: interaction expired or was already acknowledged.");
            return;
        }
        try {
            if (isInteraction && (request.deferred || request.replied)) {
                await request.editReply({ content: "An error occurred while fetching contribution scores." });
            } else {
                await request.reply({ content: "An error occurred while fetching contribution scores.", flags: MessageFlags.Ephemeral });
            }
        } catch (secondaryErr) {
            console.error("Failed to send error reply:", secondaryErr);
        }
    }
}

// the contribs display settings editor belongs to the leaderboard feature.
registerPanelModal("contribs", (guild, { modal }) => {
    modal.setTitle("Contribs configuration").addLabelComponents(
        new LabelBuilder().setLabel("Score emoji ID (empty = default)").setTextInputComponent(
            textInput({ id: "contribsEmoji", value: getServerConfig(guild.id).contribsEmoji || "" })
        )
    );
    return modal;
});

module.exports = { getContributionScores, handleContribScoresRequest, hasContributionScores };

