const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { MessageFlags } = require("discord.js");

const { isAudioFile, buildWaveform, prepareVoiceMessage, sendVoiceMessage } = require("../functions/voiceMessage.js");

function hasBinary(name) {
    return spawnSync(name, ["-version"], { stdio: "ignore" }).status === 0;
}

const hasFfmpeg = hasBinary(process.env.FFMPEG_PATH || "ffmpeg")
    && hasBinary(process.env.FFPROBE_PATH || "ffprobe");

// a tiny valid PCM wav, so the conversion test does not need an audio fixture.
function makeWav(seconds = 1, rate = 8000) {
    const sampleCount = seconds * rate;
    const data = Buffer.alloc(sampleCount * 2);
    for (let i = 0; i < sampleCount; i++) {
        data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), i * 2);
    }

    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + data.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(1, 22); // mono
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
}

test("audio files are recognised by mime type or extension", () => {
    assert.equal(isAudioFile("audio/mpeg", "https://wiki.example/File:Song.mp3"), true);
    assert.equal(isAudioFile("audio/wav", "https://wiki.example/File:Song.wav"), true);
    assert.equal(isAudioFile("audio/ogg", "https://wiki.example/File:Song.ogg"), true);
    // generic or missing types fall back to the extension.
    assert.equal(isAudioFile("", "https://wiki.example/File:Song.ogg"), true);
    assert.equal(isAudioFile("application/ogg", "https://wiki.example/File:Song.ogg"), true);
    // a specific non-audio type wins over the extension.
    assert.equal(isAudioFile("image/png", "https://wiki.example/File:Picture.mp3"), false);
    assert.equal(isAudioFile("video/webm", "https://wiki.example/File:Clip.webm"), false);
    assert.equal(isAudioFile("text/plain", "https://wiki.example/File:Notes.txt"), false);
});

test("the waveform has 256 bars and reaches full height", () => {
    const sampleCount = 8000;
    const pcm = Buffer.alloc(sampleCount * 2);
    for (let i = 0; i < sampleCount; i++) {
        const fade = i / sampleCount;
        pcm.writeInt16LE(Math.round(Math.sin(i / 20) * 32000 * fade), i * 2);
    }

    const waveform = buildWaveform(pcm);
    assert.equal(waveform.length, 256);
    assert.equal(Math.max(...waveform), 255);

    const average = (from, to) => [...waveform.subarray(from, to)].reduce((a, b) => a + b, 0) / (to - from);
    assert.ok(average(0, 32) < average(224, 256), "the fade-in should be quieter than the end");
});

test("silence draws a flat waveform", () => {
    const waveform = buildWaveform(Buffer.alloc(4000));
    assert.equal(waveform.length, 256);
    assert.equal(Math.max(...waveform), 0);
});

test("the voice message request carries the flag and metadata", async () => {
    const calls = [];
    const client = {
        rest: {
            post: async (route, options) => {
                calls.push({ route, options });
                return { id: "1" };
            }
        }
    };

    await sendVoiceMessage(client, "123", { data: Buffer.from("ogg"), waveform: "AAAA", duration: 1.5 });

    assert.equal(calls[0].route, "/channels/123/messages");
    assert.equal(calls[0].options.body.flags, MessageFlags.IsVoiceMessage);
    assert.deepEqual(calls[0].options.body.attachments, [{
        id: "0",
        filename: "voice-message.ogg",
        waveform: "AAAA",
        duration_secs: 1.5
    }]);
    assert.equal(calls[0].options.files.length, 1);
    assert.equal(calls[0].options.files[0].name, "voice-message.ogg");
    assert.equal(calls[0].options.files[0].contentType, "audio/ogg");
    assert.equal(calls[0].options.body.message_reference, undefined);

    await sendVoiceMessage(client, "123", { data: Buffer.from("ogg"), waveform: "AAAA", duration: 1.5 }, "456");
    assert.deepEqual(calls[1].options.body.message_reference, { message_id: "456" });
    assert.deepEqual(calls[1].options.body.allowed_mentions, { replied_user: false });
});

test("audio is converted to an opus voice message", { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const voice = await prepareVoiceMessage(makeWav(1), "wav");

    assert.ok(voice.data.length > 0);
    assert.ok(Math.abs(voice.duration - 1) < 0.2, `duration was ${voice.duration}`);

    const waveform = Buffer.from(voice.waveform, "base64");
    assert.equal(waveform.length, 256);
    assert.ok(Math.max(...waveform) > 0);
});

test("ogg/opus audio is kept without re-encoding", { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiguy-voice-test-"));
    try {
        const wavPath = path.join(dir, "input.wav");
        const oggPath = path.join(dir, "input.ogg");
        fs.writeFileSync(wavPath, makeWav(1));
        execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
            "-hide_banner", "-loglevel", "error", "-y",
            "-i", wavPath, "-c:a", "libopus", oggPath
        ]);

        const ogg = fs.readFileSync(oggPath);
        const voice = await prepareVoiceMessage(ogg, "ogg");

        assert.ok(voice.data.equals(ogg), "the opus bytes should be sent as they are");
        assert.ok(Math.abs(voice.duration - 1) < 0.2, `duration was ${voice.duration}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
