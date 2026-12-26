const assert = require("node:assert/strict");
const test = require("node:test");
const { ComponentType, ButtonStyle } = require("discord.js");

const { buildFileContainer } = require("../functions/file.js");

const wiki = { articlePath: "https://wiki.example/wiki/" };

test("file cards preview pictures and videos and link to the encoded wiki title", () => {
    for (const [mime, extension] of [["image/png", "png"], ["video/webm", "webm"]]) {
        const url = `https://media.example/forest.${extension}`;
        const title = `File:Forêt #1.${extension}`;
        const { components } = buildFileContainer(url, mime, title, wiki).toJSON();
        const [gallery, row] = components;
        assert.equal(gallery.type, ComponentType.MediaGallery);
        assert.deepEqual(gallery.items.map(item => item.media.url), [url]);
        assert.equal(row.components[0].style, ButtonStyle.Link);
        assert.equal(row.components[0].url, `https://wiki.example/wiki/File:For%C3%AAt_%231.${extension}`);
        assert.deepEqual(row.components[0].emoji, { id: undefined, name: "📁", animated: false });
    }
});

test("file cards provide direct downloads when a gallery cannot display the file", () => {
    for (const [mime, url] of [
        ["image/svg+xml", "https://media.example/vector"],
        ["image/png", "https://media.example/vector.SVG?download=1"],
        ["audio/ogg", "https://media.example/clip.ogg"],
        ["application/pdf", "https://media.example/document.pdf"]
    ]) {
        const title = "File:Example";
        const { components } = buildFileContainer(url, mime, title, wiki).toJSON();
        assert.deepEqual(components.map(component => component.type), [ComponentType.TextDisplay, ComponentType.ActionRow]);
        assert.equal(components[0].content, `[Download File:Example](<${url}>)`);
        assert.equal(components[1].components[0].url, "https://wiki.example/wiki/File:Example");
    }
});

test("file buttons use the audio emoji for audio and preserve a configured wiki emoji", () => {
    const audio = buildFileContainer(
        "https://media.example/clip.ogg",
        "audio/ogg",
        "File:clip.ogg",
        wiki
    ).toJSON().components.at(-1).components[0];
    assert.deepEqual(audio.emoji, { id: undefined, name: "🔊", animated: false });

    const configured = buildFileContainer(
        "https://media.example/image.png",
        "image/png",
        "File:image.png",
        { ...wiki, emoji: "🌊" }
    ).toJSON().components.at(-1).components[0];
    assert.deepEqual(configured.emoji, { id: undefined, name: "🌊", animated: false });
});
