const path = require("path");
const crypto = require("crypto");

const { UPLOAD } = require("../../config.js");
const { fetch, assertJsonResponse } = require("../../functions/utils/index.js");
const { getBotUserAgent } = require("../../bot/name.js");
const { getServerFeature, getServerCommandEnabled, getEnabledWikiKeys, getDefaultWikiKey, getServerWiki, getServerWikis, getCustomWikis, getUploadConfig } = require("../../functions/serverConfig.js");

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, CheckboxGroupBuilder, FileUploadBuilder, LabelBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags, ModalBuilder, StringSelectMenuBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");

const { buildFileContainer } = require("../../functions/file.js");
const { newContainer } = require("../../functions/container.js");
const { registerPanelModal } = require("../../bot/panel/registry.js");
const { textInput } = require("../../bot/panel/fields.js");

let sharp = null;
try { sharp = require("sharp"); } catch (err) { console.warn("uploadfile: sharp not installed."); }

const COMMAND_NAME = "upload";
const UPLOAD_MODAL_PREFIX = "upload:modal:";
const MODIFICATIONS_MODAL_PREFIX = "upload:modsmodal:";
const RENAME_MODAL_PREFIX = "upload:renamemodal:";
const CATEGORIES_MODAL_PREFIX = "upload:catmodal:";

// discord caps the attachments of an interaction response. previews are only
// for display, so they are shrunk or dropped rather than failing the whole
// preview (and with it the approval button). the upload keeps the original.
const PREVIEW_MAX_FILE_BYTES = 4 * 1024 * 1024;
const PREVIEW_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

const WIKI_OPTION_DESCRIPTION = "Choose the wiki to upload the files to.";
const LICENSE_DESCRIPTION = "By default, it will use the unknown license template.";
const SUMMARY_DESCRIPTION = "Make it concise and brief. Line breaks supported. Do not add nonsensical information or spam.";

const LICENSES = [
    { value: "LSPLASH", label: "LSPLASH", description: "Screenshot, video, or other asset from the game" },
    { value: "CC-BY-SA", label: "CC-BY-SA", description: "Typically used when reuploading from Fandom wikis" },
    { value: "CC-BY-NC-SA", label: "CC-BY-NC-SA", description: "Creative Commons Attribution-NonCommercial-ShareAlike" },
    { value: "Public domain", label: "Public domain", description: "Ineligible for copyright or released into the public domain" },
    { value: "Google Material Symbols", label: "Google Material Symbols", description: "Google Material Symbols, licensed under Apache 2.0" },
    { value: "Copyright", label: "Copyright", description: "Typically used for your own files" },
    { value: "Unknown", label: "Unknown", description: "Unlicensed, or you are not sure of the license", default: true }
];

const MODIFICATIONS = [
    { value: "crop", label: "Crop empty space" },
    { value: "square", label: "Square" },
    { value: "monochrome", label: "Set monochrome" },
    { value: "flip-horizontal", label: "Flip horizontal" },
    { value: "flip-vertical", label: "Flip vertical" },
    { value: "rotate-90", label: "Rotate 90°" },
    { value: "rotate-180", label: "Rotate 180°" },
    { value: "rotate-270", label: "Rotate 270°" }
];

const LICENSE_VALUES = new Set(LICENSES.map(o => o.value));
const MODIFICATION_LABELS = new Map(MODIFICATIONS.map(o => [o.value, o.label]));
const MODIFICATION_VALUES = new Set(MODIFICATIONS.map(o => o.value));

const pendingUploads = new Map();
const sessionCache = new Map();
// request id -> the public loading message (or the promise for it).
const loadingMessages = new Map();
// request id -> expiry timer for an upload form that was never submitted.
const formTimers = new Map();
const titleBlacklistCache = new Map();
// request id -> { userId, filename } so concurrent /upload runs don't
// overwrite each other's requested filename.
const uploadFilenames = new Map();

class UploadError extends Error {}

const uploadCommand = {
    name: COMMAND_NAME,
    description: "Upload a file to the DOORS wikis",
    integrationTypes: [0],
    contexts: [0],
    options: [
        {
            name: 'name',
            description: "Use '-' to auto-generate. 'File:' prefix is optional and will be removed.",
            type: 3,
            required: false
        }
    ]
};

async function handleUploadInteraction(interaction) {
    if (interaction.isChatInputCommand() && interaction.commandName === COMMAND_NAME) {
        await handleUploadCommand(interaction);
        return true;
    }

    const uploadScoped =
        (interaction.isModalSubmit() && [UPLOAD_MODAL_PREFIX, MODIFICATIONS_MODAL_PREFIX, RENAME_MODAL_PREFIX, CATEGORIES_MODAL_PREFIX]
            .some(prefix => interaction.customId.startsWith(prefix))) ||
        (interaction.isStringSelectMenu() && interaction.customId.startsWith("upload:mods:")) ||
        (interaction.isButton() && interaction.customId.startsWith("upload:"));

    if (uploadScoped) {
        // deny stays available so a pending upload can always be cleaned up.
        const isCleanup = interaction.isButton() && interaction.customId.startsWith("upload:deny:");
        if (!isCleanup) {
            if (interaction.guildId !== UPLOAD?.guildId) {
                await interaction.reply({ content: "This form is not available in this server.", flags: MessageFlags.Ephemeral }).catch(() => {});
                return true;
            }
            if (!getServerFeature(interaction.guildId, "uploads")) {
                await interaction.reply({ content: "Uploads are disabled in this server.", flags: MessageFlags.Ephemeral }).catch(() => {});
                return true;
            }
        }
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(UPLOAD_MODAL_PREFIX)) {
        await handleUploadModal(interaction);
        return true;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(MODIFICATIONS_MODAL_PREFIX)) {
        await handleModificationsModal(interaction);
        return true;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(RENAME_MODAL_PREFIX)) {
        await handleRenameModal(interaction);
        return true;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(CATEGORIES_MODAL_PREFIX)) {
        await handleCategoriesModal(interaction);
        return true;
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("upload:mods:")) {
        await handleModsSelect(interaction);
        return true;
    }

    if (interaction.isButton() && interaction.customId.startsWith("upload:")) {
        await handleUploadButton(interaction);
        return true;
    }

    return false;
}

async function handleUploadCommand(interaction) {
    if (interaction.guildId !== UPLOAD?.guildId) {
        return interaction.reply({
            content: "This command is not available in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    // a stale registration can still invoke it after the command was disabled.
    if (!getServerCommandEnabled(interaction.guildId, "upload")) {
        return interaction.reply({
            content: "This command is not available in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (!getServerFeature(interaction.guildId, "uploads")) {
        return interaction.reply({
            content: "Uploads are disabled in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (!hasAnyUploadCredentials()) {
        return interaction.reply({
            content: "Uploads are not configured yet. Set WIKI_BOT_USERNAME and WIKI_BOT_PASSWORD, or per-wiki/per-server overrides like WIKI_BOT_USERNAME_<WIKI_KEY>, in the bot environment.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    let providedFilename = null;
    const nameOption = interaction.options.getString("name");
    if (nameOption) {
        let value = nameOption.trim();
        if (/^file:/i.test(value)) {
            value = value.replace(/^file:/i, "").trim();
        }
        if (value && value !== "-") {
            providedFilename = value;
        }
    }

    // generate the request id locally and open the modal first: awaiting the
    // public message would risk Discord's 3-second acknowledgment deadline.
    const requestId = crypto.randomUUID();
    const loadingEntry = sendLoadingMessage(interaction, providedFilename);
    loadingMessages.set(requestId, loadingEntry);
    if (providedFilename) {
        if (uploadFilenames.size > 100) {
            uploadFilenames.delete(uploadFilenames.keys().next().value);
        }
        uploadFilenames.set(requestId, { userId: interaction.user.id, filename: providedFilename });
    }
    startFormExpiry(requestId);

    try {
        await interaction.showModal(buildUploadModal(requestId, interaction.guildId));
    } catch (err) {
        console.error("Failed to open /upload modal:", err);
        clearFormRequest(requestId);
        const payload = {
            content: "Could not open the upload form. Please try again.",
            flags: MessageFlags.Ephemeral
        };
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp(payload).catch(() => {});
        } else {
            await interaction.reply(payload).catch(() => {});
        }
    }
}

/**
 * sends the public "is uploading a file" message. the caller associates it with
 * the form request id so the upload preview can edit it once the upload finishes.
 */
async function sendLoadingMessage(interaction, filename = null) {
    const files = filename ? [{ filename }] : [];
    try {
        return await interaction.channel?.send({
            content: formatUploadingContent(interaction.user.username, files),
            allowedMentions: { parse: [], repliedUser: false }
        }) || null;
    } catch (err) {
        console.warn("Could not send the loading message:", err.message);
        return null;
    }
}

// an abandoned upload form must not leave its public message behind: the
// request expires on its own until the modal is submitted, then the pending
// upload takes over cleanup.
function startFormExpiry(requestId) {
    const timer = setTimeout(async () => {
        formTimers.delete(requestId);
        const entry = loadingMessages.get(requestId);
        loadingMessages.delete(requestId);
        uploadFilenames.delete(requestId);
        const loadingMessage = await entry;
        loadingMessage?.delete().catch(() => {});
    }, getApprovalTtlMs());
    timer.unref?.();
    formTimers.set(requestId, timer);
}

function stopFormExpiry(requestId) {
    const timer = formTimers.get(requestId);
    if (timer) clearTimeout(timer);
    formTimers.delete(requestId);
}

function clearFormRequest(requestId) {
    stopFormExpiry(requestId);
    const entry = loadingMessages.get(requestId);
    loadingMessages.delete(requestId);
    uploadFilenames.delete(requestId);
    // don't hold up the error reply while the public message is removed.
    Promise.resolve(entry)
        .then(message => message?.delete())
        .catch(() => {});
}

/**
 * builds "@user is uploading a file `file.png`, ..." without any mention syntax.
 */
function formatUploadingContent(username, files) {
    const names = (files || []).map(file => `\`${file.filename}\``).join(", ");
    return truncateText(`@${username} is uploading a file${names ? ` ${names}` : "..."}`, 2000);
}

function buildUploadModal(requestId, guildId = null) {
    const enabledWikiKeys = getEnabledWikiKeys(guildId);
    const defaultWikiKey = getDefaultWikiKey(guildId);
    const catalogue = getServerWikis(guildId);
    const wikiSelect = new StringSelectMenuBuilder()
        .setCustomId("upload:wiki")
        .setPlaceholder("Choose a wiki")
        .setRequired(true)
        .addOptions(Object.entries(catalogue)
            .filter(([key]) => enabledWikiKeys.includes(key))
            .map(([key, wiki]) => ({
                label: wiki.name,
                value: key,
                description: String(wiki.baseUrl || key).replace(/^https?:\/\//, "").slice(0, 100),
                default: defaultWikiKey ? key === defaultWikiKey : wiki.default === true
            })));

    const fileUpload = new FileUploadBuilder()
        .setCustomId("upload:files")
        .setMinValues(0)
        .setMaxValues(10)
        .setRequired(false);

    const urlInput = new TextInputBuilder()
        .setCustomId("upload:url")
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(4000)
        .setPlaceholder("https://example.com/image.png or <svg> markup");

    const licenseGroup = new CheckboxGroupBuilder()
        .setCustomId("upload:license")
        .setMinValues(0)
        .setMaxValues(1)
        .setRequired(false)
        .setOptions(LICENSES);

    const descriptionInput = new TextInputBuilder()
        .setCustomId("upload:description")
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(4000)
        .setPlaceholder("What is this file?");

    return new ModalBuilder()
        .setCustomId(`${UPLOAD_MODAL_PREFIX}${requestId || "0"}`)
        .setTitle("Upload files")
        .addLabelComponents(
            new LabelBuilder()
                .setLabel("Which wiki do you want to upload to?")
                .setDescription(WIKI_OPTION_DESCRIPTION)
                .setStringSelectMenuComponent(wikiSelect),
            new LabelBuilder()
                .setLabel("Upload your file here")
                .setDescription("Up to 10 files. Images, audio, video, and documents are supported.")
                .setFileUploadComponent(fileUpload),
            new LabelBuilder()
                .setLabel("...or upload an image URL")
                .setDescription("Use a direct link, or paste SVG markup, instead of uploading a file above.")
                .setTextInputComponent(urlInput),
            new LabelBuilder()
                .setLabel("Set a license")
                .setDescription(LICENSE_DESCRIPTION)
                .setCheckboxGroupComponent(licenseGroup),
            new LabelBuilder()
                .setLabel("Add a brief description")
                .setDescription(SUMMARY_DESCRIPTION)
                .setTextInputComponent(descriptionInput)
        );
}

// modal submissions

async function handleUploadModal(interaction) {
    if (interaction.guildId !== UPLOAD?.guildId) {
        return interaction.reply({
            content: "This form is not available in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    // the form is submitted: the pending upload now owns the public message's
    // cleanup, so stop the abandoned-form timer.
    const requestId = interaction.customId.slice(UPLOAD_MODAL_PREFIX.length);
    stopFormExpiry(requestId);
    const loadingEntry = loadingMessages.get(requestId) || null;
    loadingMessages.delete(requestId);
    const loadingMessage = await loadingEntry;

    let errorContext = { operation: "preparing upload request", requestId };
    try {
        const wikiKey = interaction.fields.getStringSelectValues("upload:wiki")[0];
        const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
        errorContext = {
            ...errorContext,
            wikiKey,
            wiki: wikiConfig?.name,
            apiEndpoint: wikiConfig?.apiEndpoint
        };
        if (!wikiConfig) throw new UploadError("Please choose a valid wiki.");
        // membership isn't enough: the wiki must still be enabled.
        if (!getEnabledWikiKeys(UPLOAD?.guildId).includes(wikiKey)) {
            throw new UploadError("That wiki is no longer enabled in this server.");
        }

        const uploadedFiles = interaction.fields.getUploadedFiles("upload:files") || new Map();
        const imageUrl = (interaction.fields.getTextInputValue("upload:url") || "").trim();

        if (uploadedFiles.size === 0 && !imageUrl) {
            throw new UploadError("Upload a file or provide an image URL.");
        }
        if (uploadedFiles.size > 0 && imageUrl) {
            throw new UploadError("Upload a file or provide an image URL, not both.");
        }

        const licenseValues = interaction.fields.getCheckboxGroup("upload:license") || [];
        const license = licenseValues.find(value => LICENSE_VALUES.has(value)) || "Unknown";

        const description = (interaction.fields.getTextInputValue("upload:description") || "").trim();

        const filenameRecord = uploadFilenames.get(requestId);
        uploadFilenames.delete(requestId);
        const customFilename = filenameRecord && filenameRecord.userId === interaction.user.id
            ? filenameRecord.filename
            : null;

        let files = [];
        if (uploadedFiles.size > 0) {
            let remaining = getMaxTotalBytes();
            for (const attachment of uploadedFiles.values()) {
                const file = await downloadAttachment(attachment, customFilename, remaining);
                remaining -= file.buffer.length;
                files.push(file);
            }
        } else if (isSvgMarkup(imageUrl)) {
            files.push(createSvgFileFromMarkup(imageUrl, customFilename));
        } else {
            files.push(await downloadUrl(imageUrl, customFilename));
        }

        const totalBytes = files.reduce((sum, file) => sum + file.buffer.length, 0);
        if (totalBytes > getMaxTotalBytes()) {
            throw new UploadError(`Those files total ${formatBytes(totalBytes)}. The upload limit is ${formatBytes(getMaxTotalBytes())}.`);
        }

        files = dedupeFilenames(files);
        errorContext = { ...errorContext, files: files.map(file => file.filename) };

        // now that the file names are known, show them on the public message.
        await loadingMessage?.edit({
            content: formatUploadingContent(interaction.user.username, files),
            allowedMentions: { parse: [], repliedUser: false }
        }).catch(() => {});

        const targetWikiKeys = getTargetWikiKeys(wikiKey);
        const missingCredentials = targetWikiKeys.filter(key => {
            const credentials = getCredentials(key);
            return !credentials.username || !credentials.password;
        });

        if (missingCredentials.length > 0) {
            throw new UploadError(
                `Upload credentials are missing for ${missingCredentials.map(key => getServerWiki(UPLOAD?.guildId, key)?.name || key).join(", ")}. ` +
                "Set WIKI_BOT_USERNAME and WIKI_BOT_PASSWORD (or per-wiki overrides) in the bot environment."
            );
        }

        const pending = {
            id: crypto.randomUUID(),
            userId: interaction.user.id,
            username: interaction.user.username,
            guildId: interaction.guildId,
            wikiKey,
            targetWikiKeys,
            // bind the approval to the endpoints the requester previewed.
            targetEndpoints: Object.fromEntries(targetWikiKeys.map(key => [key, getServerWiki(UPLOAD?.guildId, key)?.apiEndpoint || null])),
            license,
            description,
            categories: [],
            modifications: [],
            files,
            editComment: `Requested by @${interaction.user.username} (${interaction.user.id})`,
            wikitext: buildFileWikitext(interaction.user, description, license),
            createdAt: Date.now(),
            timer: null,
            loadingMessage,
            fileExists: false,
            existingFileInfo: {}
        };

        const extra = await refreshPendingFileState(pending);
        storePending(pending);

        await interaction.editReply(await buildApprovalPayload(pending, extra, interaction.guildId));
        capturePreview(pending);
    } catch (err) {
        console.error("Error preparing /upload.", { context: errorContext, error: err });
        const message = err instanceof UploadError
            ? err.message
            : "An error occurred while preparing the upload.";
        loadingMessage?.delete().catch(() => {});
        await interaction.editReply({
            content: message,
            components: [],
            allowedMentions: { parse: [], repliedUser: false }
        }).catch(() => {});
    }
}

async function getExistingFilePage(wikiKey, filename) {
    const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
    if (!wikiConfig) return { exists: false, content: "" };

    try {
        const session = await getWikiSession(wikiKey, wikiConfig);
        const title = /^file:/i.test(filename) ? filename : `File:${filename}`;
        const data = await apiGet(wikiConfig.apiEndpoint, {
            action: "query",
            titles: title,
            prop: "revisions",
            rvprop: "content",
            rvslots: "main",
            redirects: 1
        }, session.jar);

        const page = Object.values(data.query?.pages || {})[0];
        if (!page || page.missing !== undefined) return { exists: false, content: "" };
        const content = page.revisions?.[0]?.slots?.main?.["*"] ?? page.revisions?.[0]?.["*"] ?? "";
        return { exists: true, content };
    } catch (err) {
        console.warn(`Could not check whether ${filename} exists on ${wikiConfig.name}:`, err.message);
        return { exists: false, content: "" };
    }
}

function extractCategories(content) {
    const categories = new Set();
    for (const line of String(content || "").split(/\r?\n/)) {
        const match = line.match(/^\s*\[\[Category:[^\]]*\]\]\s*$/i);
        if (match) categories.add(match[0].trim());
    }
    return [...categories];
}

/**
 * re-checks whether the pending files already exist on the target wikis and
 * rebuilds the wikitext for each wiki (keeping the categories of existing
 * file pages). updates the pending record in place and returns the preview
 * extras.
 */
async function refreshPendingFileState(pending) {
    const existingFileInfo = {};
    for (const targetWikiKey of pending.targetWikiKeys) {
        existingFileInfo[targetWikiKey] = {};
        for (const file of pending.files) {
            const existing = await getExistingFilePage(targetWikiKey, file.filename);
            if (existing.exists) {
                existingFileInfo[targetWikiKey][file.filename] = existing.content;
            }
        }
    }

    const fileExists = pending.targetWikiKeys.some(key => Object.keys(existingFileInfo[key] || {}).length > 0);

    // when overwriting an existing file, keep its category lines and add the
    // categories the requester asked for — stored per wiki AND filename so
    // files never share each other's existing categories.
    const wikitextByWikiAndFile = {};
    for (const targetWikiKey of pending.targetWikiKeys) {
        wikitextByWikiAndFile[targetWikiKey] = {};
        for (const file of pending.files) {
            const categories = new Set(extractCategories(existingFileInfo[targetWikiKey]?.[file.filename] || ""));
            for (const category of pending.categories || []) {
                categories.add(`[[Category:${category}]]`);
            }
            wikitextByWikiAndFile[targetWikiKey][file.filename] = buildFileWikitext(
                { username: pending.username, id: pending.userId },
                pending.description,
                pending.license,
                [...categories]
            );
        }
    }

    pending.existingFileInfo = existingFileInfo;
    pending.fileExists = fileExists;
    pending.wikitextByWikiAndFile = wikitextByWikiAndFile;

    // check each file name against MediaWiki:Titleblacklist on every target
    // wiki. a blocked name disables "Approve upload" in the preview.
    const blacklistedFiles = new Set();
    for (const targetWikiKey of pending.targetWikiKeys) {
        for (const file of pending.files) {
            const title = /^file:/i.test(file.filename) ? file.filename : `File:${file.filename}`;
            if (await isTitleBlacklisted(targetWikiKey, title)) {
                blacklistedFiles.add(file.filename);
            }
        }
    }
    pending.blacklistedFiles = blacklistedFiles;

    return { fileExists, existingFileInfo };
}

async function openUploadModal(interaction, modal, formName) {
    try {
        await interaction.showModal(modal);
    } catch (err) {
        console.error(`Failed to open ${formName} modal:`, err);
        await interaction.reply({
            content: `Could not open the ${formName} form. Please try again.`,
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }
}

// finds the pending upload and checks its owner, replying when either fails.
function getPendingForInteraction(interaction, pendingId, action) {
    const pending = pendingUploads.get(pendingId);
    if (!pending) {
        interaction.reply({
            content: "This upload request has expired. Run /upload again.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
        return null;
    }
    if (!canManagePending(interaction, pending)) {
        interaction.reply({
            content: `Only the user who requested this upload can ${action}.`,
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
        return null;
    }
    return pending;
}

async function handleModificationsModal(interaction) {
    const pendingId = interaction.customId.slice(MODIFICATIONS_MODAL_PREFIX.length);
    const pending = getPendingForInteraction(interaction, pendingId, "change its options");
    if (!pending) return;
    if (rejectWhilePublishing(interaction, pending)) return;

    const values = interaction.fields.getStringSelectValues("upload:mods") || [];

    pending.publishing = true;
    try {
        pending.modifications = values.filter(value => MODIFICATION_VALUES.has(value));
        await interaction.update(await buildApprovalPayload(pending, { fileExists: pending.fileExists, existingFileInfo: pending.existingFileInfo }, interaction.guildId));
        capturePreview(pending);
    } catch (err) {
        console.error("Failed to refresh upload preview after modifications:", err);
        await interaction.reply({
            content: "Saved your image modifications, but could not refresh the preview. Try again before approving.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    } finally {
        pending.publishing = false;
    }
}

async function handleModsSelect(interaction) {
    const pendingId = interaction.customId.split(":")[2];
    const pending = getPendingForInteraction(interaction, pendingId, "change its options");
    if (!pending) return;
    if (rejectWhilePublishing(interaction, pending)) return;

    pending.publishing = true;
    try {
        pending.modifications = (interaction.values || []).filter(value => MODIFICATION_VALUES.has(value));
        await interaction.update(await buildApprovalPayload(
            pending,
            { fileExists: pending.fileExists, existingFileInfo: pending.existingFileInfo },
            interaction.guildId
        ));
        capturePreview(pending);
    } catch (err) {
        console.error("Failed to refresh upload preview after modifications:", err);
    } finally {
        pending.publishing = false;
    }
}

// rename

function buildRenameModal(pending) {
    const isSingleFile = pending.files.length === 1;
    const nameInput = new TextInputBuilder()
        .setCustomId("upload:rename")
        .setStyle(isSingleFile ? TextInputStyle.Short : TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(4000)
        .setValue(pending.files.map(file => file.filename).join("\n"));

    return new ModalBuilder()
        .setCustomId(`${RENAME_MODAL_PREFIX}${pending.id}`)
        .setTitle("Rename file")
        .addLabelComponents(
            new LabelBuilder()
                .setLabel("File name")
                .setDescription(isSingleFile
                    ? "'File:' is optional; the extension is kept if omitted."
                    : "One file name per line. 'File:' is optional; the extension is kept if omitted.")
                .setTextInputComponent(nameInput)
        );
}

async function handleRenameModal(interaction) {
    const pendingId = interaction.customId.slice(RENAME_MODAL_PREFIX.length);
    const pending = getPendingForInteraction(interaction, pendingId, "rename its files");
    if (!pending) return;
    if (rejectWhilePublishing(interaction, pending)) return;

    const raw = interaction.fields.getTextInputValue("upload:rename") || "";
    const renamed = renameFiles(pending.files, raw);

    if (!renamed) {
        return interaction.reply({
            content: "Enter at least one file name.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    pending.publishing = true;
    try {
        pending.files = renamed;

        await interaction.deferUpdate().catch(() => {});
        const extra = await refreshPendingFileState(pending);
        await interaction.editReply(await buildApprovalPayload(pending, extra, interaction.guildId));
        capturePreview(pending);
    } catch (err) {
        console.error("Failed to refresh the preview after renaming:", err);
        await interaction.editReply(buildNoticePayload("Renamed the files, but could not refresh the preview. The preview still shows the previous names; try the rename again.", interaction.guildId)).catch(() => {});
    } finally {
        pending.publishing = false;
    }
}

/**
 * applies user-provided names (one per line) to the files. returns null when
 * no names were provided. a `File:` prefix is stripped, and the original
 * extension is kept when the new name has none.
 */
function renameFiles(files, raw) {
    const names = String(raw || "").split(/\r?\n/).map(name => name.trim()).filter(Boolean);
    if (names.length === 0) return null;

    return dedupeFilenames(files.map((file, index) => {
        let name = (names[index] ?? names[names.length - 1]).replace(/^file:/i, "").trim();
        if (!path.extname(name)) {
            const extension = path.extname(file.filename);
            if (extension) name += extension;
        }
        return { ...file, filename: sanitizeFilename(name, file.mime) };
    }));
}

// categories

function buildCategoriesModal(pending) {
    const categoriesInput = new TextInputBuilder()
        .setCustomId("upload:categories")
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(1000)
        .setPlaceholder("A, B, C")
        .setValue((pending.categories || []).join(", "));

    return new ModalBuilder()
        .setCustomId(`${CATEGORIES_MODAL_PREFIX}${pending.id}`)
        .setTitle("Add categories")
        .addLabelComponents(
            new LabelBuilder()
                .setLabel("Categories")
                .setDescription("Comma-separated, e.g. A, B, C → [[Category:A]] [[Category:B]] [[Category:C]]")
                .setTextInputComponent(categoriesInput)
        );
}

async function handleCategoriesModal(interaction) {
    const pendingId = interaction.customId.slice(CATEGORIES_MODAL_PREFIX.length);
    const pending = getPendingForInteraction(interaction, pendingId, "change its categories");
    if (!pending) return;
    if (rejectWhilePublishing(interaction, pending)) return;

    const raw = interaction.fields.getTextInputValue("upload:categories") || "";

    pending.publishing = true;
    try {
        pending.categories = parseCategories(raw);

        await interaction.deferUpdate().catch(() => {});
        const extra = await refreshPendingFileState(pending);
        await interaction.editReply(await buildApprovalPayload(pending, extra, interaction.guildId));
        capturePreview(pending);
    } catch (err) {
        console.error("Failed to refresh the preview after changing categories:", err);
        await interaction.editReply(buildNoticePayload("Saved the categories, but could not refresh the preview. The preview still shows the previous categories; try again.", interaction.guildId)).catch(() => {});
    } finally {
        pending.publishing = false;
    }
}

/**
 * parses "A, B, C" into ["A", "B", "C"]. accepts values pasted as
 * "[[Category:A]]" too, and removes duplicates case-insensitively.
 */
function parseCategories(raw) {
    const seen = new Set();
    const categories = [];
    for (const part of String(raw || "").split(",")) {
        const name = part
            .trim()
            .replace(/^\[\[?\s*/i, "")
            .replace(/^category\s*:\s*/i, "")
            .replace(/\]\]?$/, "")
            .trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        categories.push(name);
    }
    return categories;
}

// approval buttons

async function handleUploadButton(interaction) {
    if (interaction.guildId !== UPLOAD?.guildId) {
        return interaction.reply({
            content: "This upload is not available in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    const [, action, pendingId] = interaction.customId.split(":");
    const pending = getPendingForInteraction(interaction, pendingId, "approve or cancel it");
    if (!pending) return;

    if (action === "mods") {
        await openUploadModal(interaction, buildModificationsModal(pending), "image modifications");
        return;
    }

    if (action === "rename") {
        await openUploadModal(interaction, buildRenameModal(pending), "rename");
        return;
    }

    if (action === "categories") {
        await openUploadModal(interaction, buildCategoriesModal(pending), "categories");
        return;
    }

    if (action === "deny") {
        pending.loadingMessage?.delete().catch(() => {});
        clearPending(pendingId);
        return interaction.update(buildNoticePayload("Upload cancelled.", interaction.guildId)).catch(() => {});
    }

    if (action === "approve") {
        if (pending.publishing) {
            return interaction.reply({
                content: "An edit is still being applied. Wait for the preview to refresh, then approve.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }

        // approve exactly the draft the current preview showed.
        const draft = pending.preview || pending;

        if (draft.blacklistedFiles?.size > 0) {
            return interaction.reply({
                content: "One or more file names are blocked by MediaWiki:Titleblacklist. Rename them first, then approve.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }

        // the wiki may have been disabled or removed since the preview.
        const catalogue = getServerWikis(UPLOAD?.guildId);
        const enabled = getEnabledWikiKeys(UPLOAD?.guildId);
        const unavailable = pending.targetWikiKeys.filter(key => !catalogue[key] || !enabled.includes(key));
        if (unavailable.length > 0) {
            return interaction.reply({
                content: `Cannot upload: ${unavailable.map(key => `\`${key}\``).join(", ")} is no longer available in this server. Run /upload again.`,
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }

        // or its endpoint changed, so the preview no longer shows the target.
        const changed = pending.targetWikiKeys.filter(key =>
            pending.targetEndpoints && pending.targetEndpoints[key] !== undefined &&
            catalogue[key].apiEndpoint !== pending.targetEndpoints[key]
        );
        if (changed.length > 0) {
            return interaction.reply({
                content: `Cannot upload: ${changed.map(key => `\`${catalogue[key].name || key}\``).join(", ")} changed since the preview. Run /upload again.`,
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }

        // the command toggle can be turned off while a preview is pending; the
        // uploads feature alone must not let an old preview write to the wiki.
        if (!getServerCommandEnabled(interaction.guildId, "upload")) {
            return interaction.reply({
                content: "The /upload command has been disabled in this server. Run /upload again once it is enabled.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }

        // freeze the approved configuration for the upload worker.
        const approved = { ...pending, ...draft };
        approved.approvedWikis = Object.fromEntries(
            pending.targetWikiKeys
                .map(key => [key, catalogue[key] ? { ...catalogue[key], _isCustom: Boolean(getCustomWikis(UPLOAD?.guildId)?.[key]) } : null])
                .filter(([, wiki]) => wiki)
        );
        clearPending(pendingId);

        await interaction.deferUpdate().catch(() => {});
        await interaction.editReply(buildNoticePayload(
            `Uploading ${approved.files.length} file${approved.files.length === 1 ? "" : "s"} to ${pending.targetWikiKeys.length} wiki${pending.targetWikiKeys.length === 1 ? "" : "s"}...`,
            interaction.guildId
        )).catch(() => {});

        // show progress on the public message too (also picks up renames).
        await pending.loadingMessage?.edit({
            content: formatUploadingContent(approved.username, approved.files),
            allowedMentions: { parse: [], repliedUser: false }
        }).catch(() => {});

        try {
            const results = await processAndUpload(approved);
            await sendUploadResults(interaction, approved, results);
        } catch (err) {
            console.error("Unexpected error while uploading.", {
                context: {
                    operation: "uploading files to wikis",
                    wikis: approved.targetWikiKeys.map(key => getServerWiki(UPLOAD?.guildId, key)?.name || key),
                    apiEndpoints: approved.targetEndpoints,
                    files: approved.files.map(file => file.filename)
                },
                error: err
            });
            await pending.loadingMessage?.edit({
                content: "upload failed. check the bot logs.",
                allowedMentions: { parse: [], repliedUser: false }
            }).catch(() => {});
            await interaction.editReply(buildNoticePayload("An unexpected error occurred while uploading. Check the bot logs for details.", interaction.guildId)).catch(() => {});
        }
        return;
    }

    return interaction.reply({
        content: "Unknown upload action.",
        flags: MessageFlags.Ephemeral
    }).catch(() => {});
}

function buildModificationsModal(pending) {
    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId("upload:mods")
        .setPlaceholder("Choose modifications")
        .setMinValues(0)
        .setMaxValues(MODIFICATIONS.length)
        .setRequired(false)
        .addOptions(MODIFICATIONS.map(option => ({
            label: option.label,
            value: option.value,
            default: pending.modifications.includes(option.value)
        })));

    return new ModalBuilder()
        .setCustomId(`${MODIFICATIONS_MODAL_PREFIX}${pending.id}`)
        .setTitle("Image modifications")
        .addLabelComponents(
            new LabelBuilder()
                .setLabel("Other modifications")
                .setDescription("Optional image changes applied before upload.")
                .setStringSelectMenuComponent(selectMenu)
        );
}

async function buildApprovalPayload(pending, extra = {}, guildId = null) {
    const { fileExists = false, existingFileInfo = {} } = extra;
    const fileLines = pending.files.map((file, index) => {
        const kind = isImageFile(file) ? "" : " (non-image)";
        return `${index + 1}. \`${file.filename}\` — ${formatBytes(file.buffer.length)}${kind}`;
    });

    const modifications = pending.modifications.length > 0
        ? pending.modifications.map(value => MODIFICATION_LABELS.get(value) || value).join(", ")
        : "None";

    const description = pending.description
        ? truncateText(pending.description, 1000)
        : "_None_";

    const categories = pending.categories && pending.categories.length > 0
        ? pending.categories.join(", ")
        : "None";

    const lines = [
        "## Upload preview",
        "**Files:**",
        ...fileLines,
        "",
        `**License:** ${pending.license}`,
        `**Categories:** ${categories}`,
        `**Other modifications:** ${modifications}`,
        "",
        "**Summary:**",
        description
    ];

    if (fileExists) {
        lines.push("-# ⚠️ A file with this name already exists on this wiki. Its description will stay unchanged and its categories are kept.");
    }

    const isBlocked = Boolean(pending.blacklistedFiles?.size);
    if (isBlocked) {
        lines.push("-# ⛔ One or more file names are blocked by MediaWiki:Titleblacklist. Rename them before approving.");
    }

    // only offer modifications when at least one file can actually be edited
    // (GIFs, videos, audio and other non-image files are uploaded unchanged).
    const canModify = Boolean(sharp) && pending.files.some(isModifiableFile);

    if (canModify) {
        lines.push("-# Use **Image modifications** to change optional edits, then press **Approve upload**.");
    } else {
        lines.push("-# Press **Approve upload** to upload.");
    }

    // build a components v2 container: text display, media gallery, and action row.
    const container = newContainer(guildId);

    const textContent = truncateText(lines.join("\n"), 1900);
    const textDisplay = new TextDisplayBuilder().setContent(textContent);
    container.addTextDisplayComponents(textDisplay);

    // preview the files. SVGs are rasterized to transparent WEBPs, and any
    // selected modifications are applied before rendering.
    const preview = await buildPreviewAttachments(pending);
    const previewFiles = preview.files;
    const galleryUrls = [];
    pending.files.forEach((file, index) => {
        if (!isImageFile(file)) return;
        const previewUrl = preview.urlByFileIndex.get(index);
        if (previewUrl) {
            galleryUrls.push(previewUrl);
        } else if (file.url) {
            galleryUrls.push(file.url);
        }
    });
    if (galleryUrls.length > 0) {
        const mediaGallery = new MediaGalleryBuilder();
        for (const url of galleryUrls) {
            mediaGallery.addItems(new MediaGalleryItemBuilder().setURL(url));
        }
        container.addMediaGalleryComponents(mediaGallery);
    }

    if (canModify) {
        const modsSelect = new StringSelectMenuBuilder()
            .setCustomId(`upload:mods:${pending.id}`)
            .setPlaceholder("Image modifications")
            .setMinValues(0)
            .setMaxValues(MODIFICATIONS.length)
            .setRequired(false)
            .addOptions(MODIFICATIONS.map(option => ({
                label: option.label,
                value: option.value,
                default: pending.modifications.includes(option.value)
            })));

        container.addActionRowComponents(new ActionRowBuilder().addComponents(modsSelect));
    }

    const buttonsRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`upload:approve:${pending.id}`)
            .setLabel("Approve upload")
            .setStyle(ButtonStyle.Success)
            .setDisabled(isBlocked),
        new ButtonBuilder()
            .setCustomId(`upload:rename:${pending.id}`)
            .setLabel("Rename file")
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`upload:categories:${pending.id}`)
            .setLabel("Add categories")
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`upload:deny:${pending.id}`)
            .setLabel("Cancel")
            .setStyle(ButtonStyle.Danger)
    );
    container.addActionRowComponents(buttonsRow);

    const payload = {
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [], repliedUser: false }
    };
    if (previewFiles.length > 0) {
        payload.files = previewFiles;
        payload.attachments = [];
    }
    return payload;
}

async function buildPreviewAttachments(pending) {
    const files = [];
    const urlByFileIndex = new Map();
    if (!sharp) return { files, urlByFileIndex };
    let totalBytes = 0;

    for (let index = 0; index < pending.files.length; index++) {
        const file = pending.files[index];
        // GIFs keep their CDN url so their animation still plays.
        if (!isImageFile(file) || isGifFile(file)) continue;

        try {
            const fromSvg = isSvgFile(file);
            // rasterize SVGs at a higher density so the preview is crisp.
            const baseBuffer = fromSvg
                ? await sharp(file.buffer, { density: 192 }).png().toBuffer()
                : file.buffer;
            const working = { ...file, buffer: baseBuffer, mime: fromSvg ? "image/png" : file.mime };

            const output = pending.modifications.length
                ? await applyModifications(working, pending.modifications)
                : working;

            let buffer = output.buffer;
            let extension = path.extname(output.filename).toLowerCase() || ".png";
            if (fromSvg) {
                // SVGs preview as WEBP with a transparent background.
                buffer = await sharp(output.buffer).webp().toBuffer();
                extension = ".webp";
            }

            // shrink an oversized preview before giving up on it.
            if (buffer.length > PREVIEW_MAX_FILE_BYTES) {
                try {
                    buffer = await sharp(buffer)
                        .resize({ width: 800, height: 800, fit: "inside", withoutEnlargement: true })
                        .toBuffer();
                } catch (err) {
                    console.warn(`Could not shrink the preview for ${file.filename}:`, err.message);
                }
            }
            if (buffer.length > PREVIEW_MAX_FILE_BYTES || totalBytes + buffer.length > PREVIEW_MAX_TOTAL_BYTES) {
                console.warn(`Skipping the preview attachment for ${file.filename}: it is too large.`);
                continue;
            }
            totalBytes += buffer.length;

            const name = `preview-${Date.now()}-${files.length + 1}${extension}`;
            files.push({ attachment: buffer, name });
            urlByFileIndex.set(index, `attachment://${name}`);
        } catch (err) {
            console.warn("Could not build a file preview:", err.message);
        }
    }
    return { files, urlByFileIndex };
}

// the draft that was actually shown in the current preview. edits keep
// changing `pending`, but approval must only use this snapshot so new file
// names can never be combined with stale derived wikitext.
function capturePreview(pending) {
    pending.preview = {
        files: pending.files.map(file => ({ ...file })),
        modifications: [...(pending.modifications || [])],
        categories: [...(pending.categories || [])],
        description: pending.description,
        license: pending.license,
        wikitext: pending.wikitext,
        existingFileInfo: structuredClone(pending.existingFileInfo || {}),
        fileExists: pending.fileExists,
        blacklistedFiles: new Set(pending.blacklistedFiles || [])
    };
}

function rejectWhilePublishing(interaction, pending) {
    if (!pending.publishing) return false;
    interaction.reply({
        content: "An edit is still being applied. Wait for the preview to refresh, then try again.",
        flags: MessageFlags.Ephemeral
    }).catch(() => {});
    return true;
}

// wikitext

function buildFileWikitext(user, description, license, categories = []) {
    const requestedBy = `@${user.username} (${user.id})`;
    const notice = `This file was uploaded by <code>${requestedBy}</code> from the [https://dsc.gg/doorswiki Official DOORS Wiki Discord server]. If this file violates our [https://doorsgame.wiki/m/DAn Rules], please join the server and report it to us, or mark for deletion via {{T|Delete}}`;
    const summaryLines = ["== Summary ==", notice];

    if (description) {
        summaryLines.push("", description);
    }

    const wikitext = `${summaryLines.join("\n")}\n\n== Licensing ==\n{{License|${license}}}`;
    if (categories.length === 0) return wikitext;
    return `${wikitext}\n\n${categories.join("\n")}`;
}

// file preparation

async function downloadAttachment(attachment, customFilename, budget = getMaxTotalBytes()) {
    if (!attachment?.url) {
        throw new UploadError("Discord did not provide a download URL for one of the uploaded files.");
    }

    const declaredSize = Number(attachment.size);
    if (Number.isFinite(declaredSize) && declaredSize > getMaxFileBytes()) {
        throw new UploadError(`\`${attachment.name || "file"}\` is ${formatBytes(declaredSize)}. The per-file limit is ${formatBytes(getMaxFileBytes())}.`);
    }
    if (Number.isFinite(declaredSize) && declaredSize > budget) {
        throw new UploadError(`\`${attachment.name || "file"}\` is ${formatBytes(declaredSize)}, but only ${formatBytes(budget)} is left of the upload limit.`);
    }

    const buffer = await downloadToBuffer(attachment.url, Math.min(getMaxFileBytes(), budget), attachment.name || "file");
    const mime = normalizeMime(attachment.contentType) || inferMimeFromFilename(attachment.name);
    const effectiveFilename = customFilename || (attachment.name || filenameFromUrl(attachment.url));

    return {
        filename: sanitizeFilename(effectiveFilename, mime),
        mime,
        buffer,
        source: "discord",
        url: attachment.url
    };
}

async function downloadUrl(rawUrl, customFilename) {
    let url;
    try {
        url = new URL(rawUrl);
    } catch (err) {
        throw new UploadError("That image URL is not valid.");
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new UploadError("The image URL must start with http:// or https://.");
    }

    const res = await fetch(url.toString(), {
        headers: { "User-Agent": getBotUserAgent() },
        // diagnostics name the action, not the (possibly private) URL.
        logLabel: "image download",
        redactUrl: true,
        validateDestination: true
    }).catch(() => {
        throw new UploadError("Could not download that URL.");
    });

    if (!res.ok) {
        throw new UploadError(`Could not download that URL (HTTP ${res.status}).`);
    }

    const length = Number(res.headers.get("content-length"));
    if (Number.isFinite(length) && length > getMaxFileBytes()) {
        throw new UploadError(`That file is ${formatBytes(length)}. The per-file limit is ${formatBytes(getMaxFileBytes())}.`);
    }

    const mime = normalizeMime(res.headers.get("content-type")) || inferMimeFromFilename(url.pathname);
    const effectiveFilename = customFilename || filenameFromUrl(url.toString(), res.headers.get("content-disposition"));

    const buffer = await readResponseBuffer(res, getMaxFileBytes(), url.pathname);

    return {
        filename: sanitizeFilename(effectiveFilename, mime),
        mime,
        buffer,
        url: url.toString()
    };
}

async function downloadToBuffer(url, maxBytes, label) {
    const res = await fetch(url, {
        headers: { "User-Agent": getBotUserAgent() },
        signal: transferSignal()
    });

    if (!res.ok) {
        throw new UploadError(`Could not download \`${label}\` (HTTP ${res.status}).`);
    }

    const length = Number(res.headers.get("content-length"));
    if (Number.isFinite(length) && length > maxBytes) {
        throw new UploadError(`\`${label}\` is ${formatBytes(length)}. The per-file limit is ${formatBytes(maxBytes)}.`);
    }

    return readResponseBuffer(res, maxBytes, label);
}

async function readResponseBuffer(res, maxBytes, label) {
    const chunks = [];
    let total = 0;

    for await (const chunk of res.body) {
        total += chunk.length;
        if (total > maxBytes) {
            throw new UploadError(`\`${label}\` is larger than the ${formatBytes(maxBytes)} per-file limit.`);
        }
        chunks.push(Buffer.from(chunk));
    }

    if (total === 0) {
        throw new UploadError(`\`${label}\` was empty.`);
    }

    return Buffer.concat(chunks);
}

function sanitizeFilename(name, mime) {
    let filename = String(name || "").split(/[\\/]/).pop() || "";
    filename = filename
        .replace(/[#<>[\]|{}:]/g, "_")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .replace(/[. ]+$/g, "");

    if (!filename) filename = "upload";

    let extension = path.extname(filename).toLowerCase();
    if (!extension) {
        const guessedExtension = MIME_EXTENSIONS[normalizeMime(mime)];
        if (guessedExtension) {
            filename += guessedExtension;
            extension = guessedExtension;
        }
    }

    const maxLength = 240;
    if (filename.length > maxLength) {
        const suffix = path.extname(filename);
        filename = filename.slice(0, maxLength - suffix.length) + suffix;
    }

    return filename;
}

function filenameFromUrl(rawUrl, contentDisposition) {
    const dispositionMatch = String(contentDisposition).match(/filename\s*=\s*(?:UTF-8''|"?([^";]+)"?)/i);
    if (dispositionMatch) {
        try {
            const fromHeader = decodeURIComponent(dispositionMatch[1].replace(/"/g, "").trim());
            if (fromHeader) return fromHeader;
        } catch (err) {
            // fall through to the URL path.
        }
    }

    try {
        const url = new URL(rawUrl);
        const segment = url.pathname.split("/").filter(Boolean).pop() || "";
        return decodeURIComponent(segment) || "upload";
    } catch (err) {
        return "upload";
    }
}

function normalizeMime(mime) {
    return String(mime || "").split(";")[0].trim().toLowerCase();
}

function inferMimeFromFilename(filename) {
    const extension = path.extname(String(filename || "")).toLowerCase();
    return EXTENSION_MIMES[extension] || "application/octet-stream";
}

function isImageFile(file) {
    return normalizeMime(file.mime).startsWith("image/")
        || IMAGE_EXTENSIONS.has(path.extname(file.filename).toLowerCase());
}

function isSvgFile(file) {
    return normalizeMime(file.mime) === "image/svg+xml"
        || path.extname(file.filename).toLowerCase() === ".svg";
}

function isGifFile(file) {
    return normalizeMime(file.mime) === "image/gif"
        || path.extname(file.filename).toLowerCase() === ".gif";
}

function isSvgMarkup(value) {
    const text = String(value || "");
    if (/<svg[\s>]/i.test(text.slice(0, 500))) return true;
    // an xml declaration or leading comment can push the root past 500 chars.
    return /^\s*(?:<\?xml|<!--)/i.test(text) && isValidSvgMarkup(text);
}

/**
 * whether the submitted markup's XML root is an SVG. an XML declaration,
 * doctype, comments and processing instructions may precede the root.
 */
function isValidSvgMarkup(markup) {
    let rest = String(markup || "").replace(/^\uFEFF/, "").trim();
    if (!rest) return false;
    let previous;
    do {
        previous = rest;
        rest = rest
            .replace(/^<\?[\s\S]*?\?>/, "")
            .replace(/^<!--[\s\S]*?-->/, "")
            .replace(/^<!DOCTYPE[^>]*>/i, "")
            .trim();
    } while (rest !== previous);
    return /^<svg(?:\s|>|\/)/i.test(rest);
}

/**
 * turns pasted SVG markup from the URL field into an uploadable SVG file. the
 * source is validated but uploaded exactly as submitted (no reformatting).
 */
function createSvgFileFromMarkup(markup, customFilename) {
    const source = String(markup ?? "");
    if (!isValidSvgMarkup(source)) {
        throw new UploadError("That does not look like a valid SVG.");
    }

    const base = String(customFilename || "upload").replace(/^file:/i, "").replace(/\.[^./\\]*$/, "") || "upload";
    return {
        filename: sanitizeFilename(`${base}.svg`, "image/svg+xml"),
        mime: "image/svg+xml",
        buffer: Buffer.from(source, "utf8"),
        source: "svg"
    };
}

/**
 * whether image modifications can be offered for this file. SVGs are
 * excluded, as are GIFs (animated), videos, audio and non-media files.
 */
function isModifiableFile(file) {
    if (isSvgFile(file)) return false;
    const mime = normalizeMime(file.mime);
    const extension = path.extname(file.filename).toLowerCase();
    if (mime === "image/gif" || extension === ".gif") return false;
    if (mime.startsWith("video/") || mime.startsWith("audio/")) return false;
    return isImageFile(file);
}

function getTargetWikiKeys(wikiKey) {
    return [wikiKey];
}

// mediawiki client

const IMAGE_EXTENSIONS = new Set([
    ".avif", ".bmp", ".gif", ".heic", ".ico", ".jpeg", ".jpg",
    ".png", ".svg", ".tif", ".tiff", ".webp"
]);

const MIME_EXTENSIONS = {
    "image/avif": ".avif", "image/bmp": ".bmp", "image/gif": ".gif",
    "image/heic": ".heic", "image/jpeg": ".jpg", "image/png": ".png",
    "image/svg+xml": ".svg", "image/tiff": ".tiff", "image/webp": ".webp",
    "audio/flac": ".flac", "audio/mpeg": ".mp3", "audio/mp3": ".mp3",
    "audio/ogg": ".ogg", "audio/wav": ".wav", "audio/webm": ".weba",
    "video/mp4": ".mp4", "video/ogg": ".ogv", "video/webm": ".webm",
    "application/pdf": ".pdf"
};

const EXTENSION_MIMES = {
    ".avif": "image/avif", ".bmp": "image/bmp", ".gif": "image/gif",
    ".heic": "image/heic", ".ico": "image/x-icon", ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml",
    ".tif": "image/tiff", ".tiff": "image/tiff", ".webp": "image/webp",
    ".flac": "audio/flac", ".mp3": "audio/mpeg", ".ogg": "audio/ogg",
    ".wav": "audio/wav", ".weba": "audio/webm", ".mp4": "video/mp4",
    ".ogv": "video/ogg", ".webm": "video/webm", ".pdf": "application/pdf"
};

class CookieJar {
    constructor() { this.cookies = new Map(); }
    update(response) {
        let setCookies = [];
        if (typeof response.headers.getSetCookie === "function") {
            setCookies = response.headers.getSetCookie();
        } else if (typeof response.headers.raw === "function") {
            setCookies = response.headers.raw()["set-cookie"] || [];
        } else {
            const value = response.headers.get("set-cookie");
            if (value) setCookies = [value];
        }
        for (const cookie of setCookies) {
            const pair = cookie.split(";")[0];
            const separator = pair.indexOf("=");
            if (separator === -1) continue;
            const name = pair.slice(0, separator).trim();
            const value = pair.slice(separator + 1).trim();
            if (!name) continue;
            if (/max-age=0/i.test(cookie) || /expires=thu, 01 jan 1970/i.test(cookie)) {
                this.cookies.delete(name);
            } else {
                this.cookies.set(name, value);
            }
        }
    }
    get header() {
        return [...this.cookies.entries()].map(([n, v]) => `${n}=${v}`).join("; ");
    }
}

function getCredentials(wikiKey, isCustomOverride = null) {
    const suffix = String(wikiKey || "").toUpperCase().replace(/[^A-Z0-9]/g, "_");
    // credentials can be shared for the whole upload server with its id as suffix.
    const guildSuffix = String(UPLOAD?.guildId || "").replace(/[^A-Z0-9]/g, "_");
    // custom wikis must have their own credential pair; the shared ones (the
    // upload server's and the global fallback) are only for built-in wikis.
    const isCustom = typeof isCustomOverride === "boolean"
        ? isCustomOverride
        : Boolean(getCustomWikis(UPLOAD?.guildId)?.[wikiKey]);

    const tiers = [];
    // the guild-id suffix is reserved for the upload server's own credentials:
    // a custom wiki key must never resolve that pair.
    if (!(isCustom && guildSuffix && suffix === guildSuffix)) {
        tiers.push([`WIKI_BOT_USERNAME_${suffix}`, `WIKI_BOT_PASSWORD_${suffix}`]);
    }
    if (!isCustom && guildSuffix) tiers.push([`WIKI_BOT_USERNAME_${guildSuffix}`, `WIKI_BOT_PASSWORD_${guildSuffix}`]);
    if (!isCustom) tiers.push(["WIKI_BOT_USERNAME", "WIKI_BOT_PASSWORD"]);

    for (const [userVar, passVar] of tiers) {
        const username = process.env[userVar];
        const password = process.env[passVar];
        if (username && password) return { username, password };
    }
    return { username: "", password: "" };
}

function hasAnyUploadCredentials() {
    return Object.keys(getServerWikis(UPLOAD?.guildId)).some(wikiKey => {
        const credentials = getCredentials(wikiKey);
        return Boolean(credentials.username && credentials.password);
    });
}

function apiHeaders(jar) {
    const headers = { "User-Agent": getBotUserAgent() };
    if (jar?.header) headers.Cookie = jar.header;
    return headers;
}

async function apiGet(endpoint, params, jar, { noRedirect = false } = {}) {
    const query = new URLSearchParams({ ...params, format: "json" });
    const res = await fetch(`${endpoint}?${query.toString()}`, {
        headers: apiHeaders(jar),
        signal: AbortSignal.timeout(60 * 1000),
        ...(noRedirect ? { redirect: "manual" } : {})
    });
    if (noRedirect && res.status >= 300 && res.status < 400) {
        throw new UploadError("Refusing to follow a redirect on a credential-bearing request.");
    }
    jar.update(res);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    await assertJsonResponse(res);
    return res.json();
}

async function apiPostForm(endpoint, params, jar, { noRedirect = false } = {}) {
    const res = await fetch(endpoint, {
        method: "POST",
        headers: {
            ...apiHeaders(jar),
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"
        },
        body: new URLSearchParams({ ...params, format: "json" }).toString(),
        signal: AbortSignal.timeout(60 * 1000),
        ...(noRedirect ? { redirect: "manual" } : {})
    });
    if (noRedirect && res.status >= 300 && res.status < 400) {
        throw new UploadError("Refusing to follow a redirect on a credential-bearing request.");
    }
    jar.update(res);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    await assertJsonResponse(res);
    return res.json();
}

async function loginToWiki(wikiKey, wikiConfig) {
    const credentials = getCredentials(wikiKey, wikiConfig?._isCustom);
    if (!credentials.username || !credentials.password) {
        throw new UploadError(`Upload credentials are missing for ${wikiConfig.name}.`);
    }
    // credentials and cookies must never travel over plain HTTP.
    let endpoint;
    try {
        endpoint = new URL(wikiConfig.apiEndpoint);
    } catch {
        throw new UploadError(`The API endpoint of ${wikiConfig.name} is not a valid URL.`);
    }
    if (endpoint.protocol !== "https:") {
        throw new UploadError(`Logging in to ${wikiConfig.name} is only allowed over HTTPS.`);
    }
    const jar = new CookieJar();
    const tokenData = await apiGet(wikiConfig.apiEndpoint, { action: "query", meta: "tokens", type: "login" }, jar, { noRedirect: true });
    const loginToken = tokenData.query?.tokens?.logintoken;
    if (!loginToken) throw new UploadError(`Could not start a login session on ${wikiConfig.name}.`);
    const loginData = await apiPostForm(wikiConfig.apiEndpoint, { action: "login", lgname: credentials.username, lgpassword: credentials.password, lgtoken: loginToken }, jar, { noRedirect: true });
    if (loginData.login?.result !== "Success") {
        throw new UploadError(`Login failed on ${wikiConfig.name}: ${loginData.login?.reason || loginData.login?.result || "unknown error"}`);
    }
    const csrfData = await apiGet(wikiConfig.apiEndpoint, { action: "query", meta: "tokens", type: "csrf" }, jar);
    const csrfToken = csrfData.query?.tokens?.csrftoken;
    if (!csrfToken || csrfToken === "+\\") throw new UploadError(`Could not get an upload token on ${wikiConfig.name}.`);
    return { jar, csrfToken, createdAt: Date.now() };
}

function getSessionTtlMs() {
    return getUploadConfig().sessionTtlMs ?? 10 * 60 * 1000;
}
const TITLEBLACKLIST_TTL_MS = 10 * 60 * 1000;

async function getWikiSession(wikiKey, wikiConfig, force = false) {
    // sessions are scoped to the endpoint they were created for, so changing a
    // wiki's api endpoint never reuses an old login.
    const cacheKey = `${wikiKey}@${wikiConfig?.apiEndpoint || ""}`;
    const cached = sessionCache.get(cacheKey);
    if (!force && cached && Date.now() - cached.createdAt < getSessionTtlMs()) {
        return cached;
    }
    const session = await loginToWiki(wikiKey, wikiConfig);
    sessionCache.set(cacheKey, session);
    return session;
}

/**
 * evaluates a full page title (e.g. "File:foo.png") against MediaWiki's
 * TitleBlacklist API (`action=titleblacklist&tbaction=upload`).
 * distinguishes an unavailable check from an allowed title (only caches
 * definitive "ok" or "blacklisted" results).
 */
async function checkTitleBlacklist(wikiKey, title) {
    const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
    if (!wikiConfig) return { blacklisted: false, unavailable: true };

    const now = Date.now();
    const cacheKey = `${wikiConfig.apiEndpoint}|${title}`;
    const cached = titleBlacklistCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < TITLEBLACKLIST_TTL_MS) return cached;

    let data;
    try {
        data = await apiGet(wikiConfig.apiEndpoint, {
            action: "titleblacklist",
            tbtitle: title,
            tbaction: "upload"
        }, new CookieJar());
    } catch (err) {
        console.warn(`Could not check titleblacklist for ${wikiConfig.name}:`, err.message);
        return { blacklisted: false, unavailable: true };
    }

    const result = data?.titleblacklist?.result;
    if (result !== "ok" && result !== "blacklisted") {
        // extension not installed or unexpected response: do not cache as allowed.
        return { blacklisted: false, unavailable: true };
    }

    const entry = {
        blacklisted: result === "blacklisted",
        unavailable: false,
        fetchedAt: now
    };
    titleBlacklistCache.set(cacheKey, entry);
    // expired entries are never read again; prune them and cap the rest so a
    // long uptime can't grow the map forever.
    for (const [key, value] of titleBlacklistCache) {
        if (now - value.fetchedAt >= TITLEBLACKLIST_TTL_MS) titleBlacklistCache.delete(key);
    }
    while (titleBlacklistCache.size > 200) {
        titleBlacklistCache.delete(titleBlacklistCache.keys().next().value);
    }
    return entry;
}

async function isTitleBlacklisted(wikiKey, title) {
    const status = await checkTitleBlacklist(wikiKey, title);
    return status.blacklisted;
}

async function performUpload(session, wikiConfig, wikiKey, file, pending) {
    const { FormData: FetchFormData, Blob: FetchBlob } = await getFormDataClasses();
    const form = new FetchFormData();
    form.append("action", "upload");
    form.append("format", "json");
    form.append("filename", file.filename);
    form.append("comment", pending.editComment);
    // `text` only creates a new file page; on a reupload the existing
    // description stays, so don't send it and don't imply it was updated.
    const isExistingPage = pending.existingFileInfo?.[wikiKey]?.[file.filename] !== undefined;
    if (!isExistingPage) {
        form.append("text", pending.wikitextByWikiAndFile?.[wikiKey]?.[file.filename] || pending.wikitext);
    }
    form.append("token", session.csrfToken);
    form.append("ignorewarnings", "1");
    form.append("watchlist", "nochange");
    form.append("file", new FetchBlob([file.buffer], { type: file.mime || "application/octet-stream" }), file.filename);

    let res;
    try {
        res = await fetch(wikiConfig.apiEndpoint, {
            method: "POST",
            headers: apiHeaders(session.jar),
            body: form,
            signal: transferSignal()
        });
    } catch (error) {
        error.outcomeUnknown = true;
        throw error;
    }

    session.jar.update(res);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);

    let data;
    try {
        await assertJsonResponse(res);
        data = await res.json();
    } catch (error) {
        error.outcomeUnknown = true;
        throw error;
    }
    if (data.error) {
        const error = new Error(data.error.info || data.error.code || "Upload failed");
        error.code = data.error.code;
        throw error;
    }
    if (data.upload?.result !== "Success") {
        const warnings = data.upload?.warnings ? Object.keys(data.upload.warnings).join(", ") : "";
        throw new Error(`Upload failed${warnings ? `: ${warnings}` : ""}`);
    }
    const filename = data.upload.filename || file.filename;
    return {
        filename,
        pageUrl: getFilePageUrl(wikiConfig, filename)
    };
}

async function uploadFileToWiki(wikiKey, wikiConfig, file, pending) {
    let session = await getWikiSession(wikiKey, wikiConfig);
    try {
        return await performUpload(session, wikiConfig, wikiKey, file, pending);
    } catch (err) {
        if (err.code !== "badtoken" && !/badtoken|notoken/i.test(String(err.message))) {
            throw err;
        }
        for (const key of [...sessionCache.keys()]) {
            if (key.startsWith(`${wikiKey}@`)) sessionCache.delete(key);
        }
        session = await getWikiSession(wikiKey, wikiConfig, true);
        return performUpload(session, wikiConfig, wikiKey, file, pending);
    }
}

function getFilePageUrl(wikiConfig, filename) {
    const title = `File:${filename}`;
    const encoded = title.split(":").map(part => encodeURIComponent(part.replace(/ /g, "_"))).join(":");
    return `${wikiConfig.articlePath}${encoded}`;
}

async function getWikiFileUrl(wikiKey, filename, wikiConfigOverride = null) {
    const wikiConfig = wikiConfigOverride || getServerWiki(UPLOAD?.guildId, wikiKey);
    if (!wikiConfig) throw new UploadError(`Unknown wiki: ${wikiKey}`);
    const session = await getWikiSession(wikiKey, wikiConfig);
    const data = await apiGet(wikiConfig.apiEndpoint, {
        action: "query",
        titles: `File:${filename}`,
        prop: "imageinfo",
        iiprop: "url",
        redirects: 1
    }, session.jar);
    // `query.pages` is an object keyed by page id, not an array.
    const page = Object.values(data.query?.pages || {})[0];
    if (!page || !page.imageinfo || !page.imageinfo[0]?.url) {
        throw new UploadError(`Could not resolve the URL for ${filename} on ${wikiKey}`);
    }
    return page.imageinfo[0].url;
}

// image modifications (sharp)

async function applyModifications(file, modifications) {
    if (!modifications.length || !isModifiableFile(file)) return file;
    if (!sharp) throw new UploadError("Image modifications are unavailable because the sharp package is not installed.");
    let working = file.buffer;
    let pipeline = sharp(working, { animated: false });

    if (modifications.includes("crop")) {
        working = await pipeline.trim().toBuffer();
        pipeline = sharp(working, { animated: false });
    }

    if (modifications.includes("square")) {
        const metadata = await pipeline.metadata();
        const size = Math.max(metadata.width || 0, metadata.height || 0);
        if (size > 0) {
            working = await pipeline.resize(size, size, { fit: "contain", background: { r: 255, g: 255, b: 255, alpha: 0 } }).toBuffer();
            pipeline = sharp(working, { animated: false });
        }
    }

    if (modifications.includes("monochrome")) {
        pipeline = pipeline.grayscale();
    }
    if (modifications.includes("flip-horizontal")) pipeline = pipeline.flop();
    if (modifications.includes("flip-vertical")) pipeline = pipeline.flip();

    const rotation = modifications
        .filter(v => v.startsWith("rotate-"))
        .reduce((sum, v) => sum + Number(v.replace("rotate-", "")), 0);
    if (rotation) pipeline = pipeline.rotate(rotation % 360);

    working = await pipeline.toBuffer();

    return { ...file, buffer: working };
}

// the title MediaWiki will store: underscores are spaces, whitespace
// collapses, and only the first letter is case-insensitive.
function canonicalFileTitle(filename) {
    const name = String(filename || "")
        .replace(/^file:/i, "")
        .replace(/_/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return `File:${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

function dedupeFilenames(files) {
    const used = new Set();
    return files.map(file => {
        const extension = path.extname(file.filename);
        const base = extension ? file.filename.slice(0, -extension.length) : file.filename;
        let candidate = file.filename;
        let counter = 2;
        // compare canonical titles, so "Map one.png" and "Map_one.png" collide.
        while (used.has(canonicalFileTitle(candidate))) {
            candidate = `${base} (${counter})${extension}`;
            counter++;
        }
        used.add(canonicalFileTitle(candidate));
        return { ...file, filename: candidate };
    });
}

// upload runner

async function processAndUpload(pending) {
    const prepared = [];
    for (const file of pending.files) {
        try {
            prepared.push({ file, output: await applyModifications(file, pending.modifications), error: null });
        } catch (err) {
            prepared.push({ file, output: null, error: err });
        }
    }
    const results = [];
    for (const wikiKey of pending.targetWikiKeys) {
        // use the wiki config approved with the preview, not the current one.
        const wikiConfig = pending.approvedWikis?.[wikiKey] || getServerWiki(UPLOAD?.guildId, wikiKey);
        if (!wikiConfig) continue;
        for (const item of prepared) {
            if (item.error) {
                results.push({ wikiKey, wikiConfig, file: item.file, ok: false, error: item.error.message || "Image modification failed" });
                continue;
            }
            try {
                const uploaded = await uploadFileToWiki(wikiKey, wikiConfig, item.output, pending);
                results.push({ wikiKey, wikiConfig, file: item.file, ok: true, ...uploaded });
            } catch (err) {
                console.error(`Upload attempt ended on ${wikiConfig.name}:`, err);
                results.push({
                    wikiKey,
                    wikiConfig,
                    file: item.file,
                    ok: false,
                    outcomeUnknown: err.outcomeUnknown === true,
                    error: err.message || "Upload failed"
                });
            }
            await delay(300);
        }
    }
    return results;
}

/**
 * builds action rows of link buttons for successful uploads, grouped into one
 * container — no images, like the multi-page results in interactions.js.
 * max 5 buttons per row, max 25 buttons.
 */
function buildUploadResultButtonRows(results) {
    const rows = [];
    for (let index = 0; index < results.length && index < 25; index += 5) {
        const row = new ActionRowBuilder();
        for (const result of results.slice(index, index + 5)) {
            const wikiConfig = getServerWiki(UPLOAD?.guildId, result.wikiKey);
            const button = new ButtonBuilder()
                .setLabel(String(result.filename).slice(0, 80))
                .setStyle(ButtonStyle.Link)
                .setURL(result.pageUrl);
            if (wikiConfig?.emoji) {
                try { button.setEmoji(wikiConfig.emoji); } catch (err) {}
            }
            row.addComponents(button);
        }
        rows.push(row);
    }
    return rows;
}

async function sendUploadResults(interaction, pending, results) {
    // successful uploads, deduped by filename.
    const okResults = results.filter(result => result.ok && result.filename && result.pageUrl);
    const uniqueOk = [];
    const seenFilenames = new Set();
    for (const result of okResults) {
        if (seenFilenames.has(result.filename)) continue;
        seenFilenames.add(result.filename);
        uniqueOk.push(result);
    }

    const wikiNames = pending.targetWikiKeys.map(k => getServerWiki(UPLOAD?.guildId, k)?.name || k).join(", ");
    const header = new TextDisplayBuilder().setContent(`@${pending.username} uploaded ${uniqueOk.length} file${uniqueOk.length === 1 ? "" : "s"} to the ${wikiNames}!`);

    let message = null;
    if (pending.loadingMessage) {
        if (uniqueOk.length > 1) {
            // group multiple successful uploads into one container: header +
            // link buttons only, no images.
            const container = newContainer(interaction.guildId);
            container.addTextDisplayComponents(header);

            const failed = results.filter(result => !result.ok);
            if (failed.length > 0) {
                const names = failed.map(result => `\`${result.file.filename}\``).join(", ");
                container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# Failed to upload: ${names}`));
            }

            for (const row of buildUploadResultButtonRows(uniqueOk)) {
                container.addActionRowComponents(row);
            }

            message = await pending.loadingMessage.edit({
                content: "",
                components: [container],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [], repliedUser: false }
            }).catch(() => null);
        } else if (uniqueOk.length === 1) {
            const result = uniqueOk[0];
            const wikiConfig = result.wikiConfig || getServerWiki(UPLOAD?.guildId, result.wikiKey);
            if (wikiConfig) {
                try {
                    // resolve the direct file URL for the media gallery preview.
                    const url = await getWikiFileUrl(result.wikiKey, result.filename, wikiConfig);
                    const mime = (result.file && result.file.mime) || "";
                    const title = `File:${result.filename}`;
                    const components = [header, buildFileContainer(url, mime, title, wikiConfig, interaction.guildId)];
                    const failed = results.filter(entry => !entry.ok);
                    if (failed.length > 0) {
                        const names = failed.map(entry => `\`${entry.file.filename}\``).join(", ");
                        components.push(new TextDisplayBuilder().setContent(`-# Failed to upload: ${names}`));
                    }
                    message = await pending.loadingMessage.edit({
                        content: "",
                        components,
                        flags: MessageFlags.IsComponentsV2,
                        allowedMentions: { parse: [], repliedUser: false }
                    }).catch(() => null);
                } catch (err) {
                    console.warn(`Could not resolve file URL for ${result.filename}:`, err.message);
                }
            }
        }
    }

    // if the loading message wasn't created, couldn't be edited, or nothing built,
    // fall back to the ephemeral reply with the results summary.
    if (!message) {
        const lines = ["## Upload results"];
        if (pending.modifications.length > 0) {
            lines.push(`-# Applied: ${pending.modifications.map(v => MODIFICATION_LABELS.get(v) || v).join(", ")}`);
        }
        for (const wikiKey of pending.targetWikiKeys) {
            const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
            if (!wikiConfig) continue;
            const wikiResults = results.filter(result => result.wikiKey === wikiKey);
            const successCount = wikiResults.filter(result => result.ok).length;
            lines.push("", `**${wikiConfig.name}** — ${successCount}/${wikiResults.length} uploaded`);
            for (const result of wikiResults) {
                if (result.ok) {
                    lines.push(`- ✅ [${result.filename}](${result.pageUrl})`);
                } else {
                    const label = result.outcomeUnknown ? "Outcome unknown; verify the wiki" : "Upload failed";
                    lines.push(`- ${label}: \`${result.file.filename}\` ? ${result.error}`);
                }
            }
        }
        if (pending.loadingMessage && uniqueOk.length === 0) {
            const uncertain = results.some(result => result.outcomeUnknown);
            await pending.loadingMessage.edit({
                content: uncertain
                    ? "Upload result unknown. Check the wiki before retrying."
                    : "Upload failed. Check the bot logs.",
                allowedMentions: { parse: [], repliedUser: false }
            }).catch(() => {});
        }
        const chunks = chunkLines(lines, 1900);
        await interaction.editReply(buildNoticePayload(chunks[0], interaction.guildId)).catch(() => {});
        for (const chunk of chunks.slice(1)) {
            await interaction.followUp({
                content: chunk,
                flags: MessageFlags.Ephemeral,
                allowedMentions: { parse: [], repliedUser: false }
            }).catch(() => {});
        }
    }
}

function buildNoticePayload(text, guildId = null) {
    const container = newContainer(guildId)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    return {
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [], repliedUser: false }
    };
}

// pending requests

function storePending(pending) {
    pendingUploads.set(pending.id, pending);
    pending.timer = setTimeout(() => {
        pendingUploads.delete(pending.id);
        pending.loadingMessage?.delete().catch(() => {});
    }, getApprovalTtlMs());
    if (pending.timer.unref) pending.timer.unref();
}

function clearPending(pendingId) {
    const pending = pendingUploads.get(pendingId);
    if (pending?.timer) clearTimeout(pending.timer);
    pendingUploads.delete(pendingId);
}

function canManagePending(interaction, pending) {
    return interaction.user.id === pending.userId;
}

// helpers

function getApprovalTtlMs() {
    const value = Number(getUploadConfig().pendingTtlMs);
    // setTimeout can't handle more than 2^31-1 ms; old saved values are clamped.
    return Number.isFinite(value) && value > 0 ? Math.min(value, 2 ** 31 - 1) : 15 * 60 * 1000;
}

function getMaxFileBytes() {
    return getUploadConfig().maxFileBytes ?? 100 * 1024 * 1024;
}

function getMaxTotalBytes() {
    return getUploadConfig().maxTotalBytes ?? 200 * 1024 * 1024;
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function truncateText(text, maxLength) {
    const value = String(text || "");
    if (value.length <= maxLength) return value;
    return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function chunkLines(lines, maxLength) {
    const chunks = [];
    let current = "";
    for (const line of lines) {
        const next = current ? `${current}\n${line}` : line;
        if (next.length > maxLength && current) {
            chunks.push(current);
            current = line;
        } else {
            current = next;
        }
    }
    if (current) chunks.push(current);
    return chunks.length > 0 ? chunks : [""];
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function getFormDataClasses() {
    const nodeFetch = await import("node-fetch");
    return {
        FormData: nodeFetch.FormData,
        Blob: nodeFetch.Blob
    };
}

function transferSignal() {
    return AbortSignal.timeout ? AbortSignal.timeout(5 * 60 * 1000) : undefined;
}

// the upload limits editor belongs to the upload feature.
registerPanelModal("upload", (guild, { modal }) => {
    const upload = getUploadConfig();
    modal.setTitle("Upload").addLabelComponents(
        new LabelBuilder().setLabel("Pending upload expiry (minutes)").setTextInputComponent(
            textInput({ id: "pendingTtlMinutes", value: String(Math.round((upload.pendingTtlMs || 0) / 60000)) })
        ),
        new LabelBuilder().setLabel("Max file size (MB)").setTextInputComponent(
            textInput({ id: "maxFileMb", value: String(Math.round((upload.maxFileBytes || 0) / (1024 * 1024))) })
        ),
        new LabelBuilder().setLabel("Max total size (MB)").setTextInputComponent(
            textInput({ id: "maxTotalMb", value: String(Math.round((upload.maxTotalBytes || 0) / (1024 * 1024))) })
        ),
        new LabelBuilder().setLabel("MediaWiki session reuse (minutes)").setTextInputComponent(
            textInput({ id: "sessionTtlMinutes", value: String(Math.round((upload.sessionTtlMs || 0) / 60000)) })
        )
    );
    return modal;
});

module.exports = {
    uploadCommand,
    handleUploadInteraction
};
