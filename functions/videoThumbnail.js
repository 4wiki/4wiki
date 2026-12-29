const { spawn } = require("node:child_process");

const { fetch } = require("./utils/index.js");

const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
const MAX_WEBP_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_SECONDS = 10;

function isVideoUrl(rawUrl) {
    try {
        return /\.(?:avi|m4v|mkv|mov|mp4|ogg|ogv|webm)$/i.test(new URL(String(rawUrl)).pathname);
    } catch {
        return false;
    }
}

function runMediaTool(binary, args, input, maxOutputBytes) {
    return new Promise((resolve, reject) => {
        const child = spawn(binary, args, { stdio: ["pipe", "pipe", "pipe"] });
        const stdout = [];
        const stderr = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let outputTooLarge = false;
        let settled = false;
        const timeout = setTimeout(() => child.kill(), 20_000);
        timeout.unref?.();

        const fail = error => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            reject(error);
        };

        child.on("error", fail);
        child.stdout.on("data", chunk => {
            stdoutBytes += chunk.length;
            if (stdoutBytes > maxOutputBytes) {
                outputTooLarge = true;
                child.kill();
                return;
            }
            stdout.push(chunk);
        });
        child.stderr.on("data", chunk => {
            if (stderrBytes >= 16_384) return;
            const kept = chunk.subarray(0, 16_384 - stderrBytes);
            stderrBytes += kept.length;
            stderr.push(kept);
        });
        child.stdin.on("error", error => {
            if (error.code !== "EPIPE") fail(error);
        });
        child.on("close", code => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            if (outputTooLarge) {
                reject(new Error(`${binary} output exceeded the size limit.`));
            } else if (code !== 0) {
                reject(new Error(`${binary} exited with code ${code}: ${Buffer.concat(stderr).toString("utf8").trim()}`));
            } else {
                resolve({ stdout: Buffer.concat(stdout, stdoutBytes), stderr: Buffer.concat(stderr).toString("utf8") });
            }
        });

        child.stdin.end(input);
    });
}

async function downloadVideo(url) {
    const response = await fetch(url, {
        headers: { "User-Agent": "4wiki video thumbnail converter" },
        signal: AbortSignal.timeout(20_000),
        validateDestination: true,
        redactUrl: true,
        logLabel: "page video thumbnail"
    });
    if (!response.ok) throw new Error(`Video request failed with HTTP ${response.status}.`);

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_VIDEO_BYTES) {
        response.body?.destroy?.();
        throw new Error("Video exceeds the download size limit.");
    }
    if (!response.body) throw new Error("Video response had no body.");

    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > MAX_VIDEO_BYTES) {
            response.body.destroy?.();
            throw new Error("Video exceeds the download size limit.");
        }
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
}

async function convertVideoToAnimatedWebp(url) {
    if (!isVideoUrl(url)) return null;

    const video = await downloadVideo(url);
    const probe = await runMediaTool(
        process.env.FFPROBE_PATH || "ffprobe",
        ["-v", "error", "-protocol_whitelist", "pipe", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", "pipe:0"],
        video,
        4096
    );
    const duration = Number(probe.stdout.toString("utf8").trim());
    if (!Number.isFinite(duration) || duration <= 0 || duration >= MAX_VIDEO_SECONDS) return null;

    const converted = await runMediaTool(
        process.env.FFMPEG_PATH || "ffmpeg",
        [
            "-hide_banner", "-loglevel", "error",
            "-protocol_whitelist", "pipe", "-max_pixels", "10485760", "-threads", "1",
            "-i", "pipe:0",
            "-an", "-sn", "-dn",
            "-vf", "fps=8,scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-t", String(MAX_VIDEO_SECONDS - 0.01),
            "-c:v", "libwebp_anim", "-loop", "0", "-lossless", "0", "-q:v", "70", "-preset", "default",
            "-f", "webp", "pipe:1"
        ],
        video,
        MAX_WEBP_BYTES
    );
    if (converted.stdout.length === 0) throw new Error("FFmpeg produced an empty animated WebP.");
    return converted.stdout;
}

module.exports = { isVideoUrl, convertVideoToAnimatedWebp };
