const sharp = require("sharp");
const { addUtcDays, utcDateKey } = require("./processContributions.js");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function escapeXml(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;"
    })[character]);
}

function parseHex(color) {
    const match = String(color || "").match(/^#?([0-9a-f]{6})$/i);
    if (!match) return [45, 164, 78];
    return [0, 2, 4].map(index => parseInt(match[1].slice(index, index + 2), 16));
}

function toHex(rgb) {
    return `#${rgb.map(value => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
}

function mixColors(left, right, amount) {
    return left.map((value, index) => value * (1 - amount) + right[index] * amount);
}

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

function hslToRgb([h, s, l]) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs((h / 60) % 2 - 1));
    const m = l - c / 2;
    const sector = Math.floor(h / 60);
    const parts = sector === 0 ? [c, x, 0]
        : sector === 1 ? [x, c, 0]
            : sector === 2 ? [0, c, x]
                : sector === 3 ? [0, x, c]
                    : sector === 4 ? [x, 0, c]
                        : [c, 0, x];
    return parts.map(value => (value + m) * 255);
}

function makePalette(theme, accentColor) {
    const dark = theme === "dark";
    const background = dark ? "#0d1117" : "#ffffff";
    const empty = dark ? "#30363d" : "#ebedf0";
    const hsl = rgbToHsl(parseHex(accentColor));
    hsl[1] = Math.max(0.42, hsl[1]);
    hsl[2] = dark ? 0.68 : 0.43;
    const accent = hslToRgb(hsl);
    const base = parseHex(empty);
    return {
        background,
        empty,
        text: dark ? "#e6edf3" : "#24292f",
        muted: dark ? "#8b949e" : "#57606a",
        levels: [
            empty,
            toHex(mixColors(base, accent, 0.28)),
            toHex(mixColors(base, accent, 0.50)),
            toHex(mixColors(base, accent, 0.73)),
            toHex(accent)
        ]
    };
}

function getIntensity(count) {
    if (count <= 0) return 0;
    if (count <= 2) return 1;
    if (count <= 5) return 2;
    if (count <= 10) return 3;
    return 4;
}

function formatNumber(number) {
    return Number(number || 0).toLocaleString("en-US");
}

function wrapText(value, maxLength = 46) {
    const words = String(value).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = "";
    for (const word of words) {
        if (word.length > maxLength) {
            if (line) lines.push(line);
            line = "";
            for (let offset = 0; offset < word.length; offset += maxLength) {
                const part = word.slice(offset, offset + maxLength);
                if (offset + maxLength < word.length) lines.push(part);
                else line = part;
            }
            continue;
        }
        if (line && `${line} ${word}`.length > maxLength) {
            lines.push(line);
            line = word;
        } else {
            line = line ? `${line} ${word}` : word;
        }
    }
    if (line) lines.push(line);
    return lines;
}

function buildHeatmapSvg({
    wikiName,
    username,
    periodLabel,
    stats,
    startDate,
    endDate,
    theme = "dark",
    accentColor = "#2da44e",
    truncated = false,
    maxHistory = 0
}) {
    const palette = makePalette(theme, accentColor);
    const start = new Date(`${startDate}T00:00:00.000Z`);
    const end = new Date(`${endDate}T00:00:00.000Z`);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end) {
        throw new TypeError("Heatmap date range is invalid.");
    }

    const dayCount = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
    const leadingDays = start.getUTCDay();
    const weekCount = Math.ceil((dayCount + leadingDays) / 7);
    const cell = Math.max(3, Math.min(14, Math.floor(280 / Math.max(1, weekCount)) - 2));
    const gap = Math.max(1, Math.floor(cell / 3));
    const step = cell + gap;
    const gridX = 40;
    const detailLines = [
        ...wrapText(`${wikiName} · @${username} · ${periodLabel} · UTC`),
        ...wrapText(
            `${formatNumber(stats.total)} edits · ${formatNumber(stats.activeDays)} active days · ` +
            `${stats.averagePerActiveDay.toFixed(1)} average per active day · peak ${formatNumber(stats.highestDay)}`
        )
    ];
    const gridY = 48 + detailLines.length * 16 + 18;
    const gridWidth = Math.max(step, weekCount * step - gap);
    const gridRight = gridX + gridWidth;
    const dateToPosition = new Map();
    const cells = [];
    const monthLabels = [];
    let previousMonthLabelX = -Infinity;

    for (let offset = 0; offset < dayCount; offset++) {
        const date = addUtcDays(start, offset);
        const key = utcDateKey(date);
        const week = Math.floor((leadingDays + offset) / 7);
        const weekday = date.getUTCDay();
        const x = gridX + week * step;
        const y = gridY + weekday * step;
        dateToPosition.set(key, { x, y });
        if ((date.getUTCDate() === 1 || offset === 0) && x >= previousMonthLabelX + 27) {
            monthLabels.push(`<text x="${x}" y="${gridY - 9}" class="muted">${MONTHS[date.getUTCMonth()]}</text>`);
            previousMonthLabelX = x;
        }
        const count = Number(stats.daily[key] || 0);
        const fill = palette.levels[getIntensity(count)];
        cells.push(`<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="${Math.max(1, Math.floor(cell / 4))}" fill="${fill}"><title>${escapeXml(key)}: ${formatNumber(count)} edits</title></rect>`);
    }

    const weekdayLabels = [
        { label: "Mon", day: 1 },
        { label: "Wed", day: 3 },
        { label: "Fri", day: 5 }
    ].map(({ label, day }) =>
        `<text x="0" y="${gridY + day * step + cell - 1}" class="muted">${label}</text>`
    ).join("");

    const legendY = gridY + 7 * step + 22;
    const legendLabels = ["0", "1-2", "3-5", "6-10", "11+"];
    const legend = legendLabels.map((label, index) => {
        const x = gridX + index * 48;
        return `<rect x="${x}" y="${legendY}" width="${cell}" height="${cell}" rx="${Math.max(1, Math.floor(cell / 4))}" fill="${palette.levels[index]}"/><text x="${x + cell + 4}" y="${legendY + cell - 1}" class="muted">${label}</text>`;
    }).join("");

    const capLines = truncated
        ? wrapText(`History capped at ${formatNumber(maxHistory)} revisions; earlier activity may be omitted.`)
        : [];
    const capLineStart = legendY + cell + 18;
    const capLine = capLines.map((line, index) =>
        `<text x="0" y="${capLineStart + index * 14}" class="muted">${escapeXml(line)}</text>`
    ).join("");
    const height = Math.max(capLineStart + capLines.length * 14 + 8, legendY + cell + 18);
    const width = Math.max(320, gridRight + 20);
    const details = detailLines.map((line, index) =>
        `<text x="0" y="${46 + index * 16}" class="detail">${escapeXml(line)}</text>`
    ).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<style>text{font-family:Arial,sans-serif;fill:${palette.text}}.muted{fill:${palette.muted};font-size:11px}.title{font-size:18px;font-weight:700}.detail{font-size:12px}</style>
<rect width="100%" height="100%" fill="${palette.background}"/>
<text x="0" y="23" class="title">Contribution activity</text>
${details}
${monthLabels.join("")}
${weekdayLabels}
${cells.join("")}
<text x="0" y="${legendY + cell - 1}" class="muted">Edits</text>
${legend}
${capLine}
</svg>`;
    return { svg, width, height };
}

async function renderHeatmapPng(options) {
    const { svg, width, height } = buildHeatmapSvg(options);
    const png = await sharp(Buffer.from(svg, "utf8"), {
        density: 144,
        limitInputPixels: 100_000_000
    }).png().toBuffer();
    return { png, width, height };
}

module.exports = { buildHeatmapSvg, renderHeatmapPng, makePalette, getIntensity, escapeXml, wrapText };
