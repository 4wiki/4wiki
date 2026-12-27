const sharp = require("sharp");
const { fetch } = require("../functions/utils/index.js");

const avatarAccentCache = new Map();
const AVATAR_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function rgbToHsl([r8, g8, b8]) {
    const r = r8 / 255, g = g8 / 255, b = b8 / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const delta = max - min;
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (delta) {
        s = delta / (1 - Math.abs(2 * l - 1));
        if (max === r) h = ((g - b) / delta) % 6;
        else if (max === g) h = (b - r) / delta + 2;
        else h = (r - g) / delta + 4;
        h *= 60;
        if (h < 0) h += 360;
    }
    return [h, s, l];
}

function rgbHex(rgb) {
    return `#${rgb.map(value => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
}

function dominantAccent(rawPixels, info) {
    const buckets = new Map();
    let all = [0, 0, 0], allCount = 0;
    for (let index = 0; index + 2 < rawPixels.length; index += info.channels) {
        const rgb = [rawPixels[index], rawPixels[index + 1], rawPixels[index + 2]];
        all = all.map((value, channel) => value + rgb[channel]);
        allCount++;
        const [hue, saturation, lightness] = rgbToHsl(rgb);
        if (saturation < 0.2 || lightness < 0.12 || lightness > 0.88) continue;
        const bucket = Math.floor(hue / 30);
        const current = buckets.get(bucket) || { rgb: [0, 0, 0], count: 0 };
        current.rgb = current.rgb.map((value, channel) => value + rgb[channel]);
        current.count++;
        buckets.set(bucket, current);
    }
    const best = [...buckets.values()].sort((left, right) => right.count - left.count)[0];
    const source = best || { rgb: all, count: allCount };
    if (!source.count) return null;
    return rgbHex(source.rgb.map(value => value / source.count));
}

async function getProfilePictureAccent(guild) {
    let member = guild?.members?.me;
    if (!member && guild?.members?.fetchMe) {
        member = await guild.members.fetchMe().catch(() => null);
    }
    const avatarOptions = { extension: "png", size: 128 };
    const url = member?.displayAvatarURL?.(avatarOptions) ||
        guild?.client?.user?.displayAvatarURL?.(avatarOptions) ||
        guild?.client?.user?.defaultAvatarURL ||
        null;
    if (!url) return null;
    const cached = avatarAccentCache.get(url);
    if (cached && Date.now() < cached.expiresAt) return cached.color;
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (!["cdn.discordapp.com", "media.discordapp.net"].includes(parsed.hostname.toLowerCase())) return null;

    try {
        const response = await fetch(url, { validateDestination: true, logLabel: "heatmapAvatar" });
        if (!response.ok) return null;
        const input = Buffer.from(await response.arrayBuffer());
        if (input.length > 4 * 1024 * 1024) return null;
        const { data, info } = await sharp(input, { limitInputPixels: 16_000_000 })
            .resize(32, 32, { fit: "cover" })
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
        const color = dominantAccent(data, info);
        if (color) {
            avatarAccentCache.set(url, { color, expiresAt: Date.now() + AVATAR_CACHE_TTL_MS });
            while (avatarAccentCache.size > 50) avatarAccentCache.delete(avatarAccentCache.keys().next().value);
        }
        return color;
    } catch (error) {
        console.warn("Could not sample the bot profile picture for a heatmap accent:", error.message);
        return null;
    }
}

module.exports = { getProfilePictureAccent, dominantAccent };
