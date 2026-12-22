const { fetch, assertJsonResponse } = require("./utils.js");
const { getBotUserAgent } = require("../bot/name.js");
const { newContainer } = require("./container.js");
const {
    isAudioFile,
    audioExtension,
    downloadAudio,
    prepareVoiceMessage,
    sendVoiceMessage
} = require("./voiceMessage.js");
const {
    AttachmentBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    TextDisplayBuilder
} = require("discord.js");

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
    const isSvg = /svg/i.test(String(mime)) || /\.svg($|\?)/i.test(String(url));
    const isPictureOrVideo = (mime.startsWith("image/") || mime.startsWith("video/")) && !isSvg;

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

    container.addActionRowComponents(buildFileButtonRow(title, wikiConfig));

    return container;
}

/**
 * builds the link button that points at a file's mediawiki page.
 * @param {string} title - the mediawiki page title (e.g. "File:foo.png").
 * @param {object} wikiConfig - the wiki configuration.
 * @returns {ActionRowBuilder}
 */
function buildFileButtonRow(title, wikiConfig) {
    const parts = title.split(':').map(s => encodeURIComponent(s.replace(/ /g, "_")));
    const pageUrl = `${wikiConfig.articlePath}${parts.join(':')}`;

    const row = new ActionRowBuilder();
    const btn = new ButtonBuilder()
        .setLabel(title.slice(0, 80))
        .setStyle(ButtonStyle.Link)
        .setURL(pageUrl);

    if (wikiConfig.emoji) {
        try {
            btn.setEmoji(wikiConfig.emoji);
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
                components: [buildFileButtonRow(title, wikiConfig)],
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
                if (typeof interaction.editReply === "function" && (interaction.deferred || interaction.replied)) {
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
            components: [buildFileButtonRow(title, wikiConfig)],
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

        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        await assertJsonResponse(res);

        const json = await res.json();
        const pages = json.query?.pages;
        if (!pages) {
            if (interaction.deferred || interaction.replied) {
                return interaction.followUp({ content: "File not found.", ephemeral: true, allowedMentions: NO_MENTIONS });
            }
            return interaction.reply({ content: "File not found.", ephemeral: true, allowedMentions: NO_MENTIONS });
        }

        const page = Object.values(pages)[0];
        if (page.missing !== undefined) {
            if (interaction.deferred || interaction.replied) {
                return interaction.followUp({ content: `File "${fileName}" not found on [${wikiConfig.name}](<${wikiConfig.baseUrl}>).`, ephemeral: true, allowedMentions: NO_MENTIONS });
            }
            return interaction.reply({ content: `File "${fileName}" not found on [${wikiConfig.name}](<${wikiConfig.baseUrl}>).`, ephemeral: true, allowedMentions: NO_MENTIONS });
        }

        const info = page.imageinfo?.[0];
        if (!info) {
            if (interaction.deferred || interaction.replied) {
                return interaction.followUp({ content: "Could not retrieve file information.", ephemeral: true, allowedMentions: NO_MENTIONS });
            }
            return interaction.reply({ content: "Could not retrieve file information.", ephemeral: true, allowedMentions: NO_MENTIONS });
        }

        const url = info.url;
        const mime = info.mime || "";
        const title = page.title;

        // audio goes out as a voice message, with the button in a second message.
        if (isAudioFile(mime, url)) {
            const audioReply = await handleAudioFile(interaction, wikiConfig, { url, mime, title });
            if (audioReply) return audioReply;
        }

        const container = newContainer(interaction.guildId);
        const files = [];

        const isPictureOrVideo = mime.startsWith("image/") || mime.startsWith("video/");
        const isSvg = /svg/i.test(mime) || /\.svg($|\?)/i.test(String(url));

        if (isPictureOrVideo && isSvg) {
            // A media gallery cannot render SVGs: convert the preview to PNG.
            let preview = null;
            try {
                preview = await renderSvgPreview(url);
            } catch (error) {
                console.warn("Could not rasterize the SVG file preview:", error.message);
            }

            if (preview) {
                files.push(preview.attachment);
                const mediaGallery = new MediaGalleryBuilder();
                mediaGallery.addItems(new MediaGalleryItemBuilder().setURL(preview.url));
                container.addMediaGalleryComponents(mediaGallery);
            } else {
                container.addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(`[Download ${title}](<${url}>)`)
                );
            }
        } else if (isPictureOrVideo) {
            const mediaGallery = new MediaGalleryBuilder();
            mediaGallery.addItems(new MediaGalleryItemBuilder().setURL(url));
            container.addMediaGalleryComponents(mediaGallery);
        } else {
            // FileBuilder only accepts attachment:// references, so link instead.
            container.addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`[Download ${title}](<${url}>)`)
            );
        }

        container.addActionRowComponents(buildFileButtonRow(title, wikiConfig));

        const reply = interaction.deferred || interaction.replied ? interaction.editReply : interaction.reply;
        return await reply.call(interaction, {
            content: "",
            components: [container],
            ...(files.length > 0 ? { files } : {}),
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: NO_MENTIONS
        });

    } catch (err) {
        console.error("Error in handleFileRequest:", err);
        try {
            if (interaction.deferred || interaction.replied) {
                return await interaction.followUp({ content: "An error occurred while fetching the file information.", ephemeral: true, allowedMentions: NO_MENTIONS });
            }
            return await interaction.reply({ content: "An error occurred while fetching the file information.", ephemeral: true, allowedMentions: NO_MENTIONS });
        } catch (secondaryErr) {
            console.error("Failed to send error reply:", secondaryErr);
        }
    }
}

module.exports = { handleFileRequest, buildFileContainer };

