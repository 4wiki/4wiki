const { fetch, assertJsonResponse, encodeWikiTitle } = require("./utils/index.js");
const { getBotUserAgent } = require("../bot/name.js");
const { getServerFeature } = require("./serverConfig.js");
const { newContainer } = require("./container.js");
const { isAudioFile, audioExtension, downloadAudio, prepareVoiceMessage, sendVoiceMessage } = require("./voiceMessage.js");
const { AttachmentBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, TextDisplayBuilder } = require("discord.js");

const sharp = (() => {
    try {
        return require("sharp");
    } catch {
        return null;
    }
})();

// Media galleries cannot show SVGs, so rasterize the preview to a PNG.
async function renderSvgPreview(url) {
    if (!sharp) return null;
    const res = await fetch(url, {
        headers: { "User-Agent": getBotUserAgent() },
        signal: AbortSignal.timeout(8000),
        validateDestination: true
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = Buffer.from(await res.arrayBuffer());
    const png = await sharp(body, { density: 192 }).png().toBuffer();
    const name = `file-preview-${Date.now()}.png`;
    return { attachment: new AttachmentBuilder(png, { name }), url: `attachment://${name}` };
}

// file replies must never ping or notify anyone, including the user who
// triggered them. `parse: []` disables user/role/everyone mentions in the
// reply content (including component text such as the file button label),
// while `repliedUser: false` disables the implicit reply ping.
const NO_MENTIONS = { parse: [], repliedUser: false };

const isSvgFile = (mime, url) => /svg/i.test(String(mime)) || /\.svg($|[?/])/i.test(String(url));

/**
 * builds a container that shows a file (a media gallery item for
 * images/videos, a file component for other files) plus an action-row
 * button linking to the file page.
 * @param {string} url - the direct file url.
 * @param {string} mime - the MIME type of the file.
 * @param {string} title - the mediawiki page title (e.g. "File:foo.png").
 * @param {object} wikiConfig - the wiki configuration.
 * @param {string} [guildId] - server whose appearance color is used.
 * @returns {ContainerBuilder}
 */
function buildFileContainer(url, mime, title, wikiConfig, guildId = null) {
    const container = newContainer(guildId);

    // a media gallery cannot render SVGs: link the original file instead.
    const isPictureOrVideo = (mime.startsWith("image/") || mime.startsWith("video/")) && !isSvgFile(mime, url);

    if (isPictureOrVideo) {
        const mediaGallery = new MediaGalleryBuilder();
        mediaGallery.addItems(new MediaGalleryItemBuilder().setURL(url));
        container.addMediaGalleryComponents(mediaGallery);
    } else {
        // FileBuilder only accepts attachment:// references, so link instead.
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`[Download ${title}](<${url}>)`)
        );
    }

    container.addActionRowComponents(buildFileButtonRow(title, wikiConfig, mime, url));

    return container;
}

/**
 * builds the link button that points at a file's mediawiki page.
 * @param {string} title - the mediawiki page title (e.g. "File:foo.png").
 * @param {object} wikiConfig - the wiki configuration.
 * @returns {ActionRowBuilder}
 */
function buildFileButtonRow(title, wikiConfig, mime = "", url = title) {
    const pageUrl = `${wikiConfig.articlePath}${encodeWikiTitle(title)}`;

    const row = new ActionRowBuilder();
    const btn = new ButtonBuilder()
        .setLabel(title.slice(0, 80))
        .setStyle(ButtonStyle.Link)
        .setURL(pageUrl);

    const emoji = wikiConfig.emoji || (isAudioFile(mime, url) ? "🔊" : "📁");
    if (emoji) {
        try {
            btn.setEmoji(emoji);
        } catch (err) {
            console.warn("Failed to set emoji on button:", err.message);
        }
    }
    row.addComponents(btn);
    return row;
}

/**
 * sends an audio file as a voice message and the file button as a separate
 * message. discord does not allow components (or content) in a voice message,
 * so the two can never share one message.
 * @param {object} interaction - a message or interaction that asked for the file.
 * @param {object} wikiConfig - the wiki configuration.
 * @param {{url: string, mime: string, title: string}} file
 * @returns {Promise<object|null>} the sent button message, or null when the
 *   channel could not be reached and the normal file card should be used.
 */
async function handleAudioFile(interaction, wikiConfig, { url, mime, title }) {
    // voice messages can be turned off per server: the normal file card is used then.
    if (!getServerFeature(interaction.guildId, "voiceMessages")) return null;

    const channel = interaction.channel
        ?? (interaction.channelId && interaction.client?.channels
            ? await interaction.client.channels.fetch(interaction.channelId).catch(() => null)
            : null);
    if (!channel || typeof channel.send !== "function") return null;

    const isInteraction = typeof interaction.deferReply === "function";
    const isPrivateInteraction = isInteraction && (
        interaction.ephemeral === true ||
        interaction.options?.getBoolean?.("ephemeral") === true
    );
    // private interactions must not leak audio into the public channel; fall
    // back to the normal private file card in handleFileRequest.
    if (isPrivateInteraction) return null;

    // acknowledge a slash command before the slow download and conversion.
    if (isInteraction && !interaction.deferred && !interaction.replied) {
        try {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        } catch (err) {
            console.warn("Could not defer the file interaction:", err.message);
        }
    }

    let voice = null;
    try {
        const audio = await downloadAudio(url);
        voice = await prepareVoiceMessage(audio, audioExtension(url, mime));
    } catch (err) {
        // ffmpeg puts the useful part of a failure on stderr.
        console.warn(`Could not prepare "${title}" as a voice message:`, err.stderr ? String(err.stderr).trim() : err.message);
    }

    if (isInteraction) {
        // a slash command replies with the button first: a voice message can't
        // be an interaction response, so it follows in the channel.
        const buttonMessage = voice
            ? await respondToInteraction(interaction, {
                components: [buildFileButtonRow(title, wikiConfig, mime, url)],
                allowedMentions: NO_MENTIONS
            })
            : await respondToInteraction(interaction, {
                content: "",
                components: [buildFileContainer(url, mime, title, wikiConfig, interaction.guildId)],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: NO_MENTIONS
            });

        if (voice) {
            try {
                await sendVoiceMessage(interaction.client, channel.id, voice);
            } catch (err) {
                console.warn(`Could not send "${title}" as a voice message:`, err.message);
                const fallbackPayload = {
                    content: "",
                    components: [buildFileContainer(url, mime, title, wikiConfig, interaction.guildId)],
                    flags: MessageFlags.IsComponentsV2,
                    allowedMentions: NO_MENTIONS
                };
                if (interaction.deferred || interaction.replied) {
                    return await interaction.editReply(fallbackPayload).catch(() => buttonMessage);
                }
                if (typeof buttonMessage?.edit === "function") {
                    return await buttonMessage.edit(fallbackPayload).catch(() => buttonMessage);
                }
            }
        }
        return buttonMessage;
    }

    // messages: the voice message replies to the user, then the button follows
    // as its own message (never a reply).
    if (!voice) {
        // the usual file card replies to the user, like any other file request.
        return await interaction.reply({
            content: "",
            components: [buildFileContainer(url, mime, title, wikiConfig, interaction.guildId)],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: NO_MENTIONS
        });
    }

    let voiceMessage;
    try {
        try {
            voiceMessage = await sendVoiceMessage(interaction.client, channel.id, voice, interaction.id);
        } catch (err) {
            // the reply reference is a nicety: retry plainly before giving up.
            voiceMessage = await sendVoiceMessage(interaction.client, channel.id, voice);
        }
    } catch (err) {
        console.warn(`Could not send "${title}" as a voice message:`, err.message);
        return await interaction.reply({
            content: "",
            components: [buildFileContainer(url, mime, title, wikiConfig, interaction.guildId)],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: NO_MENTIONS
        });
    }

    try {
        return await channel.send({
            components: [buildFileButtonRow(title, wikiConfig, mime, url)],
            allowedMentions: NO_MENTIONS
        });
    } catch (err) {
        console.warn(`Could not send the button for "${title}":`, err.message);
        return voiceMessage;
    }
}

// answers an interaction in whatever state it is in.
async function respondToInteraction(interaction, payload) {
    if (interaction.replied) return interaction.followUp(payload);
    if (interaction.deferred) return interaction.editReply(payload);
    return interaction.reply(payload);
}

/**
 * handles the /wiki file command.
 * @param {object} wikiConfig - the wiki configuration object.
 * @param {string} fileName - the name of the file to fetch.
 * @param {object} interaction - the discord interaction object.
 */
async function handleFileRequest(wikiConfig, fileName, interaction) {
    // ensure fileName starts with "File:" (namespace 6)
    let searchTitle = fileName;
    if (!searchTitle.toLowerCase().startsWith("file:")) {
        searchTitle = "File:" + fileName;
    }

    const params = new URLSearchParams({
        action: "query",
        titles: searchTitle,
        prop: "imageinfo",
        iiprop: "url|mime",
        format: "json",
        redirects: 1
    });

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });

        await assertJsonResponse(res);

        const json = await res.json();
        const pages = json.query?.pages;
        if (!pages) {
            return respondToInteraction(interaction, { content: "File not found.", flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
        }

        const page = Object.values(pages)[0];
        if (page.missing !== undefined) {
            return respondToInteraction(interaction, { content: `File "${fileName}" not found on [${wikiConfig.name}](<${wikiConfig.baseUrl}>).`, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
        }

        const info = page.imageinfo?.[0];
        if (!info) {
            return respondToInteraction(interaction, { content: "Could not retrieve file information.", flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
        }

        const url = info.url;
        const mime = info.mime || "";
        const title = page.title;

        // audio goes out as a voice message, with the button in a second message.
        if (isAudioFile(mime, url)) {
            const audioReply = await handleAudioFile(interaction, wikiConfig, { url, mime, title });
            if (audioReply) return audioReply;
        }

        const files = [];

        // A media gallery cannot render SVGs: convert the preview to PNG. When
        // the preview fails, the normal file card links the original instead.
        let preview = null;
        if ((mime.startsWith("image/") || mime.startsWith("video/")) && isSvgFile(mime, url)) {
            try {
                preview = await renderSvgPreview(url);
            } catch (error) {
                console.warn("Could not rasterize the SVG file preview:", error.message);
            }
        }

        let container;
        if (preview) {
            files.push(preview.attachment);
            container = newContainer(interaction.guildId);
            const mediaGallery = new MediaGalleryBuilder();
            mediaGallery.addItems(new MediaGalleryItemBuilder().setURL(preview.url));
            container.addMediaGalleryComponents(mediaGallery);
            container.addActionRowComponents(buildFileButtonRow(title, wikiConfig, mime, url));
        } else {
            container = buildFileContainer(url, mime, title, wikiConfig, interaction.guildId);
        }

        return await respondToInteraction(interaction, {
            content: "",
            components: [container],
            ...(files.length > 0 ? { files } : {}),
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: NO_MENTIONS
        });

    } catch (err) {
        console.error("Error in handleFileRequest.", {
            context: {
                operation: "fetching file information",
                wiki: wikiConfig.name,
                apiEndpoint: wikiConfig.apiEndpoint,
                file: searchTitle
            },
            error: err
        });
        await respondToInteraction(interaction, { content: "An error occurred while fetching the file information.", flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS })
            .catch(secondaryErr => console.error(`Failed to send the file information error reply for "${searchTitle}" on ${wikiConfig.apiEndpoint}:`, secondaryErr));
    }
}

module.exports = { handleFileRequest, buildFileContainer };

