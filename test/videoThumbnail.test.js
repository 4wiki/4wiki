const assert = require("node:assert/strict");
const test = require("node:test");

const { isVideoUrl, convertVideoToAnimatedWebp } = require("../functions/videoThumbnail.js");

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
