// Media downloads & temp directory cleanup.
const fs = require("node:fs");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const { createFetch } = require("./http.js");

class MediaDownloadError extends Error {}

function mediaKind(tweet) {
    if (!tweet.media?.length) return "none";
    const kinds = new Set(tweet.media.map((m) => m.kind));
    const hasVideo = kinds.has("video") || kinds.has("gif");
    const hasPhoto = kinds.has("photo");
    if (hasVideo && hasPhoto) return "mixed";
    if (hasVideo) return kinds.has("video") ? "video" : "gif";
    return "photo";
}

function purgeTweetDir(tmpRoot, tweetId) {
    fs.rmSync(path.join(tmpRoot, tweetId), { recursive: true, force: true });
}

function purgeOrphans(tmpRoot, keepIds = new Set()) {
    if (!fs.existsSync(tmpRoot)) return;
    for (const child of fs.readdirSync(tmpRoot, { withFileTypes: true })) {
        if (child.isDirectory() && !keepIds.has(child.name)) {
            fs.rmSync(path.join(tmpRoot, child.name), { recursive: true, force: true });
        }
    }
}

const guessSuffix = (url) => {
    const clean = url.split("?")[0].toLowerCase();
    for (const ext of [".jpg", ".jpeg", ".png", ".webp", ".gif"]) {
        if (clean.endsWith(ext)) return ext;
    }
    return ".jpg";
};

class MediaDownloader {
    constructor(
        tmpRoot,
        {
            maxVideoMb = 512,
            maxImages = 9,
            timeoutMs = 120000,
            proxy = "",
            maxRetries = 3,
        } = {},
    ) {
        this.tmpRoot = tmpRoot;
        this.maxVideoBytes = maxVideoMb * 1024 * 1024;
        this.maxImages = maxImages;
        this.timeoutMs = timeoutMs;
        this.maxRetries = maxRetries;
        this.fetch = createFetch(proxy);
    }

    mediaKind(tweet) {
        return mediaKind(tweet);
    }

    async downloadTweetMedia(tweet, { truncateImages = null } = {}) {
        const outDir = path.join(this.tmpRoot, tweet.tweet_id);
        fs.mkdirSync(outDir, { recursive: true });

        const kind = mediaKind(tweet);
        if (kind === "video" || kind === "gif" || kind === "mixed") {
            const asset = this.selectBestMp4(tweet.media);
            if (!asset) {
                throw new MediaDownloadError(
                    kind === "mixed"
                        ? "mixed tweet has no usable direct mp4 link"
                        : "no usable direct mp4 link (HLS only?)",
                );
            }
            const file = path.join(outDir, "video.mp4");
            await this.downloadTo(asset.url, file);
            return [file];
        }

        if (kind === "photo") {
            let photos = tweet.media.filter((m) => m.kind === "photo");
            const limit = truncateImages || this.maxImages;
            if (photos.length > limit) {
                photos = photos.slice(0, limit);
            }
            const files = [];
            for (const [i, asset] of photos.entries()) {
                const file = path.join(outDir, `image_${String(i).padStart(2, "0")}${guessSuffix(asset.url)}`);
                try {
                    await this.downloadTo(asset.url, file);
                    files.push(file);
                } catch (e) {
                    console.warn(`twitterWatch: image download failed, skipping ${asset.url}: ${e.message}`);
                }
            }
            return files;
        }
        return [];
    }

    selectBestMp4(assets) {
        const candidates = (assets ?? []).filter(
            (a) =>
                (a.kind === "video" || a.kind === "gif") &&
                a.url.includes(".mp4") &&
                !a.url.includes(".m3u8"),
        );
        if (!candidates.length) return null;
        candidates.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
        return candidates[0];
    }

    async downloadTo(url, filePath) {
        if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) return;
        let lastErr = null;
        for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
            const tmp = `${filePath}.part`;
            try {
                const resp = await this.fetch(url, {
                    headers: {
                        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Mandrake/0.4",
                    },
                    signal: AbortSignal.timeout(this.timeoutMs),
                    redirect: "follow",
                });
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                const total = Number(resp.headers.get("content-length") ?? 0);
                if (total && total > this.maxVideoBytes) {
                    throw new MediaDownloadError(
                        `file ${(total / 1024 / 1024).toFixed(1)}MB exceeds the limit`,
                    );
                }
                let size = 0;
                const counter = new Transform({
                    transform(chunk, _enc, cb) {
                        size += chunk.length;
                        cb(null, chunk);
                    },
                });
                await pipeline(
                    Readable.fromWeb(resp.body),
                    counter,
                    fs.createWriteStream(tmp),
                );
                if (size > this.maxVideoBytes) {
                    throw new MediaDownloadError("download exceeded the size limit");
                }
                fs.renameSync(tmp, filePath);
                return;
            } catch (e) {
                fs.rmSync(tmp, { force: true });
                if (e instanceof MediaDownloadError) throw e;
                lastErr = e;
                console.warn(
                    `twitterWatch: download failed (${attempt}/${this.maxRetries}) ${url}: ${e.message}`,
                );
            }
        }
        throw new MediaDownloadError(`download failed: ${url} -> ${lastErr?.message}`);
    }
}

module.exports = { MediaDownloadError, mediaKind, purgeTweetDir, purgeOrphans, MediaDownloader };
