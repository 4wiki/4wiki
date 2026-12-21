const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { MessageFlags, Routes } = require("discord.js");

const { getBotUserAgent } = require("../bot/name.js");
const { fetch } = require("./utils.js");

const execFileAsync = promisify(execFile);

// ffmpeg/ffprobe are looked up on the PATH unless the deployment points at them.
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

const VOICE_FILENAME = "voice-message.ogg";
// discord draws one bar per waveform byte, and accepts at most 256 of them.
const WAVEFORM_BARS = 256;
// discord's default upload limit: don't download and transcode anything bigger.
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const AUDIO_EXTENSION = /\.(?:mp3|wav|ogg|oga|opus|flac|m4a|aac|wma|aif|aiff|webm)$/i;
// these say nothing about the content, so the file extension decides instead.
const GENERIC_MIME = /^(?:application\/(?:octet-stream|x-ogg|ogg)|binary\/octet-stream)$/i;

const EXTENSION_BY_MIME = {
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/wave": "wav",
    "audio/ogg": "ogg",
    "audio/opus": "opus",
    "audio/flac": "flac",
    "audio/mp4": "m4a",
    "audio/aac": "aac"
};

/**
 * whether a wiki file is audio that can be sent as a voice message.
 * @param {string} mime - the MIME type reported by mediawiki.
 * @param {string} url - the direct file url.
 * @returns {boolean}
 */
function isAudioFile(mime, url) {
    const type = String(mime || "").toLowerCase();
    if (type.startsWith("audio/")) return true;
    if (type && !GENERIC_MIME.test(type)) return false;
    return AUDIO_EXTENSION.test(String(url).split("?")[0]);
}

/**
 * turns mono 16-bit PCM into discord's waveform string (one byte per bar).
 * quiet passages are boosted with a square root and the loudest bar is scaled
 * to full height, so the shape stays readable for quiet recordings.
 * @param {Buffer} pcm - raw s16le samples.
 * @param {number} [bars] - how many bars to produce (at most 256 for discord).
 * @returns {Buffer} one amplitude byte per bar.
 */
function buildWaveform(pcm, bars = WAVEFORM_BARS) {
    const sampleCount = Math.floor(pcm.length / 2);
    if (sampleCount === 0) return Buffer.alloc(0);

    const barCount = Math.min(bars, sampleCount);
    const samplesPerBar = sampleCount / barCount;
    const amplitudes = new Float64Array(barCount);
    let peak = 0;

    for (let bar = 0; bar < barCount; bar++) {
        const start = Math.floor(bar * samplesPerBar);
        const end = Math.max(start + 1, Math.floor((bar + 1) * samplesPerBar));
        let sum = 0;
        for (let sample = start; sample < end; sample++) {
            const value = pcm.readInt16LE(sample * 2) / 32768;
            sum += value * value;
        }
        const rms = Math.sqrt(sum / (end - start));
        amplitudes[bar] = rms;
        if (rms > peak) peak = rms;
    }

    const waveform = Buffer.alloc(barCount);
    for (let bar = 0; bar < barCount; bar++) {
        const level = peak > 0 ? Math.sqrt(amplitudes[bar] / peak) : 0;
        waveform[bar] = Math.max(0, Math.min(255, Math.round(level * 255)));
    }
    return waveform;
}

async function downloadAudio(url) {
    const res = await fetch(url, {
        headers: { "User-Agent": getBotUserAgent() },
        signal: AbortSignal.timeout(30000),
        validateDestination: true
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} while downloading the audio file.`);

    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) {
        throw new Error(`the audio file is too large (${declared} bytes).`);
    }

    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > MAX_AUDIO_BYTES) {
        throw new Error(`the audio file is too large (${data.length} bytes).`);
    }
    return data;
}

function audioExtension(url, mime) {
    const fromUrl = String(url).split("?")[0].match(/\.([A-Za-z0-9]+)$/);
    if (fromUrl) return fromUrl[1].toLowerCase();
    return EXTENSION_BY_MIME[String(mime || "").toLowerCase()] || "bin";
}

/**
 * converts audio to the opus/ogg discord needs and reads the metadata a
 * voice message carries (duration and waveform).
 * @param {Buffer} input - the original audio file.
 * @param {string} [extension] - its extension, used as a hint for the demuxer.
 * @returns {Promise<{data: Buffer, waveform: string, duration: number}>}
 */
async function prepareVoiceMessage(input, extension = "bin") {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wikiguy-voice-"));
    const inputPath = path.join(dir, `input.${extension}`);
    const outputPath = path.join(dir, VOICE_FILENAME);

    try {
        await fs.writeFile(inputPath, input);

        // discord only plays opus inside ogg; mp3/wav (and vorbis ogg) must be converted.
        await execFileAsync(FFMPEG, [
            "-hide_banner", "-loglevel", "error", "-y",
            "-i", inputPath,
            "-vn", "-ac", "1", "-ar", "48000",
            "-c:a", "libopus", "-b:a", "64k",
            outputPath
        ], { timeout: 60000 });

        const [{ stdout: durationText }, { stdout: pcm }] = await Promise.all([
            execFileAsync(FFPROBE, [
                "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                outputPath
            ], { timeout: 30000 }),
            // a low sample rate is plenty to draw 256 bars and keeps memory small.
            execFileAsync(FFMPEG, [
                "-hide_banner", "-loglevel", "error",
                "-i", outputPath,
                "-f", "s16le", "-ac", "1", "-ar", "8000",
                "pipe:1"
            ], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 60000 })
        ]);

        const duration = Number.parseFloat(String(durationText).trim());
        if (!Number.isFinite(duration) || duration <= 0) {
            throw new Error("could not read the audio duration.");
        }

        const waveform = buildWaveform(pcm);
        if (waveform.length === 0) throw new Error("could not build the audio waveform.");

        return {
            data: await fs.readFile(outputPath),
            waveform: waveform.toString("base64"),
            duration: Math.round(duration * 1000) / 1000
        };
    } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
}

/**
 * sends a voice message (the playable waveform player) to a channel.
 * discord only accepts an attachment, the metadata and the voice flag here:
 * no content, embeds, components or second file.
 * @param {import("discord.js").Client} client
 * @param {string} channelId
 * @param {{data: Buffer, waveform: string, duration: number}} voice
 * @param {string} [replyToMessageId] - message to show the voice message as a reply to.
 */
async function sendVoiceMessage(client, channelId, voice, replyToMessageId = null) {
    const body = {
        flags: MessageFlags.IsVoiceMessage,
        attachments: [{
            id: "0",
            filename: VOICE_FILENAME,
            waveform: voice.waveform,
            duration_secs: voice.duration
        }]
    };
    if (replyToMessageId) {
        body.message_reference = { message_id: replyToMessageId };
        body.allowed_mentions = { replied_user: false };
    }

    return client.rest.post(Routes.channelMessages(channelId), {
        body,
        files: [{
            name: VOICE_FILENAME,
            data: voice.data,
            contentType: "audio/ogg"
        }]
    });
}

module.exports = {
    isAudioFile,
    buildWaveform,
    audioExtension,
    downloadAudio,
    prepareVoiceMessage,
    sendVoiceMessage
};
