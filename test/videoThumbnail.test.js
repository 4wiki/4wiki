const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const { isVideoUrl, extractVideoFirstFrame, convertVideoToAnimatedWebp } = require("../functions/videoThumbnail.js");

const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const hasFfmpeg = spawnSync(ffmpeg, ["-version"], { stdio: "ignore" }).status === 0;

test("video thumbnail conversion only accepts video URLs", async () => {
    assert.equal(isVideoUrl("https://wiki.example/video.webm?download=1"), true);
    assert.equal(isVideoUrl("https://wiki.example/thumb.jpg"), false);
    assert.equal(isVideoUrl("not a URL"), false);
    assert.equal(await convertVideoToAnimatedWebp("https://wiki.example/image.jpg"), null);
});

test("video thumbnail conversion stops immediately when its message is deleted", async () => {
    const controller = new AbortController();
    const reason = new Error("Page message was deleted.");
    reason.name = "AbortError";
    controller.abort(reason);

    await assert.rejects(
        convertVideoToAnimatedWebp("https://wiki.example/video.webm", { signal: controller.signal }),
        /Page message was deleted/
    );
});

test("the first video frame is extracted as a PNG", { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const generated = spawnSync(ffmpeg, [
        "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=c=red:s=64x64:r=1:d=1",
        "-frames:v", "2", "-c:v", "mpeg4", "-f", "avi", "pipe:1"
    ], { maxBuffer: 2 * 1024 * 1024 });
    assert.equal(generated.status, 0, generated.stderr.toString("utf8"));

    const poster = await extractVideoFirstFrame(generated.stdout);
    assert.equal(poster.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(poster.readUInt32BE(16), 64);
    assert.equal(poster.readUInt32BE(20), 64);
});
