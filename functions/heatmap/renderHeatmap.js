const { createCanvas } = require("@napi-rs/canvas");
const { addUtcDays, utcDateKey } = require("./processContributions.js");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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

async function renderHeatmapPng({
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
        if ((date.getUTCDate() === 1 || offset === 0) && x >= previousMonthLabelX + 27) {
            monthLabels.push({ text: MONTHS[date.getUTCMonth()], x, y: gridY - 9 });
            previousMonthLabelX = x;
        }
        const count = Number(stats.daily[key] || 0);
        const fill = palette.levels[getIntensity(count)];
        cells.push({ x, y, fill });
    }

    const weekdayLabels = [
        { label: "Mon", day: 1 },
        { label: "Wed", day: 3 },
        { label: "Fri", day: 5 }
    ].map(({ label, day }) => ({ text: label, x: 0, y: gridY + day * step + cell - 1 }));

    const legendY = gridY + 7 * step + 22;
    const legendLabels = ["0", "1-2", "3-5", "6-10", "11+"];
    const legend = legendLabels.map((label, index) => ({
        label,
        x: gridX + index * 48,
        fill: palette.levels[index]
    }));

    const capLines = truncated
        ? wrapText(`History capped at ${formatNumber(maxHistory)} revisions; earlier activity may be omitted.`)
        : [];
    const capLineStart = legendY + cell + 18;
    const height = Math.max(capLineStart + capLines.length * 14 + 8, legendY + cell + 18);
    const width = Math.max(320, gridRight + 20);
    const scale = 2;
    const canvas = createCanvas(width * scale, height * scale);
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.fillStyle = palette.background;
    context.fillRect(0, 0, width, height);

    context.fillStyle = palette.text;
    context.font = "bold 18px Arial, sans-serif";
    context.fillText("Contribution activity", 0, 23);

    context.font = "12px Arial, sans-serif";
    detailLines.forEach((line, index) => context.fillText(line, 0, 46 + index * 16));

    context.fillStyle = palette.muted;
    context.font = "11px Arial, sans-serif";
    for (const label of monthLabels) context.fillText(label.text, label.x, label.y);
    for (const label of weekdayLabels) context.fillText(label.text, label.x, label.y);

    for (const square of cells) {
        context.fillStyle = square.fill;
        context.beginPath();
        context.roundRect(square.x, square.y, cell, cell, Math.max(1, Math.floor(cell / 4)));
        context.fill();
    }

    context.fillStyle = palette.muted;
    context.fillText("Edits", 0, legendY + cell - 1);
    legend.forEach(({ label, x, fill }) => {
        context.fillStyle = fill;
        context.beginPath();
        context.roundRect(x, legendY, cell, cell, Math.max(1, Math.floor(cell / 4)));
        context.fill();
        context.fillStyle = palette.muted;
        context.fillText(label, x + cell + 4, legendY + cell - 1);
    });

    capLines.forEach((line, index) => {
        context.fillStyle = palette.muted;
        context.fillText(line, 0, capLineStart + index * 14);
    });

    const png = canvas.toBuffer("image/png");
    return { png, width, height };
}

module.exports = { renderHeatmapPng, makePalette, getIntensity, wrapText };
