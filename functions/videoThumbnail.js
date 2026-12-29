const { spawn } = require("node:child_process");

const { fetch } = require("./utils/index.js");

const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
const MAX_PNG_BYTES = 8 * 1024 * 1024;
const MAX_WEBP_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_SECONDS = 10;

function isVideoUrl(rawUrl) {
    try {
        return /\.(?:avi|m4v|mkv|mov|mp4|ogg|ogv|webm)$/i.test(new URL(String(rawUrl)).pathname);
    } catch {
        return false;
    }
}

function abortError(signal) {
    return signal?.reason instanceof Error
        ? signal.reason
        : Object.assign(new Error("Video thumbnail conversion was cancelled."), { name: "AbortError" });
}

function runMediaTool(binary, args, input, maxOutputBytes, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(abortError(signal));
            return;
        }

        const child = spawn(binary, args, { stdio: ["pipe", "pipe", "pipe"] });
        const stdout = [];
        const stderr = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let outputTooLarge = false;
        let timedOut = false;
        let settled = false;
        const timeout = setTimeout(() => {
            timedOut = true;
            child.kill();
        }, 20_000);
        timeout.unref?.();

        const abort = () => child.kill();
        const cleanup = () => {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", abort);
        };
        const fail = error => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(error);
        };

        signal?.addEventListener("abort", abort, { once: true });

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
            cleanup();
            if (settled) return;
            settled = true;
            if (signal?.aborted) {
                reject(abortError(signal));
                return;
            }
            if (outputTooLarge) {
                reject(new Error(`${binary} output exceeded the size limit.`));
            } else if (timedOut) {
                reject(new Error(`${binary} timed out after 20 seconds.`));
            } else if (code !== 0) {
                const diagnostic = Buffer.concat(stderr).toString("utf8").trim();
                reject(new Error(`${binary} exited with code ${code}${diagnostic ? `: ${diagnostic}` : " without diagnostic output."}`));
            } else {
                resolve({ stdout: Buffer.concat(stdout, stdoutBytes), stderr: Buffer.concat(stderr).toString("utf8") });
            }
        });

        child.stdin.end(input);
    });
}

async function downloadVideo(url, signal) {
    const requestSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
        : AbortSignal.timeout(20_000);
    const response = await fetch(url, {
        headers: { "User-Agent": "4wiki video thumbnail converter" },
        signal: requestSignal,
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

async function extractVideoFirstFrame(video, { signal } = {}) {
    if (!Buffer.isBuffer(video) || video.length === 0) throw new Error("Video data is empty.");
    if (signal?.aborted) throw abortError(signal);

    const extracted = await runMediaTool(
        process.env.FFMPEG_PATH || "ffmpeg",
        [
            "-hide_banner", "-loglevel", "error",
            "-protocol_whitelist", "pipe", "-max_pixels", "10485760", "-threads", "1",
            "-i", "pipe:0",
            "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"
        ],
        video,
        MAX_PNG_BYTES,
        signal
    );
    if (extracted.stdout.length === 0) throw new Error("FFmpeg produced an empty first-frame PNG.");
    return extracted.stdout;
}

async function prepareVideoThumbnail(url, { signal } = {}) {
    if (!isVideoUrl(url)) return null;
    if (signal?.aborted) throw abortError(signal);
    const video = await downloadVideo(url, signal);
    const posterPng = await extractVideoFirstFrame(video, { signal });
    return { video, posterPng };
}

async function getVideoDuration(video, signal) {
    const probe = await runMediaTool(
        process.env.FFPROBE_PATH || "ffprobe",
        ["-v", "error", "-protocol_whitelist", "pipe", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", "pipe:0"],
        video,
        4096,
        signal
    );
    return Number(probe.stdout.toString("utf8").trim());
}

async function convertVideoBufferToAnimatedWebp(video, { signal } = {}) {
    if (!Buffer.isBuffer(video) || video.length === 0) throw new Error("Video data is empty.");
    if (signal?.aborted) throw abortError(signal);
    const duration = await getVideoDuration(video, signal);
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
        MAX_WEBP_BYTES,
        signal
    );
    if (converted.stdout.length === 0) throw new Error("FFmpeg produced an empty animated WebP.");
    return converted.stdout;
}

async function convertVideoToAnimatedWebp(url, { signal } = {}) {
    if (!isVideoUrl(url)) return null;
    if (signal?.aborted) throw abortError(signal);
    const video = await downloadVideo(url, signal);
    return convertVideoBufferToAnimatedWebp(video, { signal });
}

module.exports = {
    isVideoUrl,
    prepareVideoThumbnail,
    extractVideoFirstFrame,
    convertVideoBufferToAnimatedWebp,
    convertVideoToAnimatedWebp
};
