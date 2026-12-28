const { createCanvas, GlobalFonts, loadImage } = require("@napi-rs/canvas");
const { addUtcDays, utcDateKey } = require("./processContributions.js");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const GOOGLE_SANS_FONTS = [
    { path: "@fontsource/google-sans-flex/files/google-sans-flex-latin-400-normal.woff2", weight: 400 },
    { path: "@fontsource/google-sans-flex/files/google-sans-flex-latin-700-normal.woff2", weight: 700 }
];

for (const font of GOOGLE_SANS_FONTS) {
    const registered = GlobalFonts.registerFromPath(
        require.resolve(font.path),
        "Google Sans Flex",
        { weight: font.weight, style: "normal" }
    );
    if (!registered) throw new Error(`Could not register Google Sans Flex font weight ${font.weight}.`);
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

function makePalette(theme, accentColor, backgroundColor = null) {
    const dark = theme === "dark";
    const empty = dark ? "#30363d" : "#ebedf0";
    const hsl = rgbToHsl(parseHex(accentColor));
    hsl[1] = Math.max(0.42, hsl[1]);
    hsl[2] = dark ? 0.68 : 0.43;
    const accent = hslToRgb(hsl);
    const accentBackground = toHex(hslToRgb([
        hsl[0],
        hsl[1] * 0.45,
        dark ? 0.10 : 0.96
    ]));
    const background = /^#[0-9a-f]{6}$/i.test(String(backgroundColor || ""))
        ? backgroundColor
        : accentBackground;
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

function wrapText(context, value, maxWidth) {
    const words = String(value).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = "";
    for (const word of words) {
        if (context.measureText(word).width > maxWidth) {
            if (line) lines.push(line);
            line = "";
            let part = "";
            for (const character of Array.from(word)) {
                if (part && context.measureText(part + character).width > maxWidth) {
                    lines.push(part);
                    part = character;
                } else {
                    part += character;
                }
            }
            line = part;
            continue;
        }
        if (line && context.measureText(`${line} ${word}`).width > maxWidth) {
            lines.push(line);
            line = word;
        } else {
            line = line ? `${line} ${word}` : word;
        }
    }
    if (line) lines.push(line);
    return lines;
}

function wrapRichText(context, segments, maxWidth, fontSize = 12) {
    const lines = [[]];
    const widths = [0];
    for (const segment of segments) {
        const bold = segment.bold === true;
        const font = `${bold ? "700" : "400"} ${fontSize}px "Google Sans Flex", Arial, sans-serif`;
        for (const token of String(segment.text).match(/\s+|[^\s]+/g) || []) {
            const whitespace = /^\s+$/.test(token);
            let lineIndex = lines.length - 1;
            if (whitespace && widths[lineIndex] === 0) continue;
            context.font = font;
            const tokenWidth = context.measureText(token).width;
            if (!whitespace && widths[lineIndex] > 0 && widths[lineIndex] + tokenWidth > maxWidth) {
                lines.push([]);
                widths.push(0);
                lineIndex++;
            }
            if (whitespace && widths[lineIndex] + tokenWidth > maxWidth) continue;
            const line = lines[lineIndex];
            const previous = line[line.length - 1];
            if (previous && previous.bold === bold) previous.text += token;
            else line.push({ text: token, bold });
            widths[lineIndex] += tokenWidth;
        }
    }
    for (const line of lines) {
        if (line.length) line[line.length - 1].text = line[line.length - 1].text.trimEnd();
    }
    return lines.filter(line => line.some(segment => segment.text));
}

function drawRichLine(context, segments, x, y, fontSize = 12) {
    let cursor = x;
    for (const segment of segments) {
        context.font = `${segment.bold ? "700" : "400"} ${fontSize}px "Google Sans Flex", Arial, sans-serif`;
        context.fillText(segment.text, cursor, y);
        cursor += context.measureText(segment.text).width;
    }
}

function buildHeatmapCaption(wikiName, username, periodLabel, namespaceLabel = null) {
    return `@${username} in ${wikiName} · ${periodLabel}` +
        (namespaceLabel ? ` · ${namespaceLabel}` : "");
}

function makeStatsSegments(stats) {
    return [
        { text: formatNumber(stats.total), bold: true },
        { text: " edits · " },
        { text: formatNumber(stats.activeDays), bold: true },
        { text: " active days · " },
        { text: stats.averagePerActiveDay.toFixed(1), bold: true },
        { text: " average per active day" }
    ];
}

async function renderHeatmapPng({
    wikiName,
    username,
    periodLabel,
    namespaceLabel = null,
    stats,
    startDate,
    endDate,
    theme = "dark",
    accentColor = "#2da44e",
    backgroundColor = null,
    truncated = false,
    truncationReason = "history",
    maxHistory = 0,
    logoBuffer = null
}) {
    const palette = makePalette(theme, accentColor, backgroundColor);
    const start = new Date(`${startDate}T00:00:00.000Z`);
    const end = new Date(`${endDate}T00:00:00.000Z`);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end) {
        throw new TypeError("Heatmap date range is invalid.");
    }

    const dayCount = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
    const leadingDays = start.getUTCDay();
    const years = [];
    const firstYear = start.getUTCFullYear();
    const lastYear = end.getUTCFullYear();
    const yearlyRows = dayCount > 370;
    if (yearlyRows) {
        for (let year = firstYear; year <= lastYear; year++) years.push(year);
    }
    const weekCount = yearlyRows ? 53 : Math.ceil((dayCount + leadingDays) / 7);
    const cell = yearlyRows ? 7 : Math.max(3, Math.min(14, Math.floor(512 / Math.max(1, weekCount)) - 2));
    const gap = Math.max(1, Math.floor(cell / 3));
    const step = cell + gap;
    const padding = 16;
    const gridX = padding;
    const yearLabelHeight = 30;
    const yearStride = yearLabelHeight + 7 * step + 8;
    const gridWidth = Math.max(step, weekCount * step - gap);
    const chartWidth = Math.max(320, gridX + gridWidth - padding + 20);
    const measureContext = createCanvas(1, 1).getContext("2d");
    measureContext.font = '12px "Google Sans Flex", Arial, sans-serif';
    const caption = buildHeatmapCaption(wikiName, username, periodLabel, namespaceLabel);
    const captionLines = wrapText(measureContext, caption, chartWidth);
    const statsLines = wrapRichText(measureContext, makeStatsSegments(stats), chartWidth);
    measureContext.font = '11px "Google Sans Flex", Arial, sans-serif';
    const detailLineCount = captionLines.length + statsLines.length;
    const gridY = padding + 48 + detailLineCount * 16 + 18;
    const cells = [];
    const monthLabels = [];
    const yearLabels = [];
    let activeYear = null;
    let previousMonthLabelRight = -Infinity;

    for (let offset = 0; offset < dayCount; offset++) {
        const date = addUtcDays(start, offset);
        const key = utcDateKey(date);
        const year = date.getUTCFullYear();
        const yearIndex = yearlyRows ? year - firstYear : 0;
        if (yearlyRows && year !== activeYear) {
            activeYear = year;
            previousMonthLabelRight = -Infinity;
            yearLabels.push({
                text: String(year),
                x: padding,
                y: gridY + yearIndex * yearStride + 12
            });
        }
        const yearStart = Date.UTC(year, 0, 1);
        const yearDayOffset = Math.floor((date.getTime() - yearStart) / 86400000);
        const week = yearlyRows
            ? Math.floor((new Date(yearStart).getUTCDay() + yearDayOffset) / 7)
            : Math.floor((leadingDays + offset) / 7);
        const weekday = date.getUTCDay();
        const x = gridX + week * step;
        const rowTop = gridY + (yearlyRows ? yearIndex * yearStride : 0);
        const cellTop = rowTop + (yearlyRows ? yearLabelHeight : 0);
        const y = cellTop + weekday * step;
        const monthLabel = MONTHS[date.getUTCMonth()];
        const monthLabelWidth = measureContext.measureText(monthLabel).width;
        if ((date.getUTCDate() === 1 || offset === 0) && x >= previousMonthLabelRight + 4) {
            monthLabels.push({
                text: monthLabel,
                x,
                y: yearlyRows ? rowTop + yearLabelHeight - 3 : gridY - 9
            });
            previousMonthLabelRight = x + monthLabelWidth;
        }
        const count = Number(stats.daily[key] || 0);
        const fill = palette.levels[getIntensity(count)];
        cells.push({ x, y, fill });
    }

    const calendarBottom = yearlyRows ? gridY + years.length * yearStride : gridY + 7 * step;
    const legendY = calendarBottom + 22;
    const legendLabels = ["0", "1-2", "3-5", "6-10", "11+"];
    const legendStartX = padding + Math.ceil(measureContext.measureText("Edits").width) + 8;
    const legend = legendLabels.map((label, index) => ({
        label,
        x: legendStartX + index * 48,
        fill: palette.levels[index]
    }));

    const capLines = truncated
        ? wrapText(
            measureContext,
            truncationReason === "history"
                ? `History capped at ${formatNumber(maxHistory)} edits; earlier activity may be omitted.`
                : truncationReason === "render_span"
                    ? "All-time display is limited to 100 years; earlier activity may be omitted."
                : "History retrieval was truncated by the work budget; earlier activity may be omitted.",
            chartWidth
        )
        : [];
    const capLineStart = legendY + cell + 18;
    const contentHeight = Math.max(capLineStart + capLines.length * 14 + 8, legendY + cell + 18);
    const height = contentHeight + padding;
    const width = chartWidth + padding * 2;
    const scale = 2;
    const canvas = createCanvas(width * scale, height * scale);
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.fillStyle = palette.background;
    context.fillRect(0, 0, width, height);

    if (logoBuffer) {
        try {
            const logo = await loadImage(logoBuffer);
            const logoWidth = Math.min(336, Math.round(width * 0.736));
            const logoHeight = Math.min(264, Math.round(height * 0.608));
            const ratio = Math.min(logoWidth / logo.width, logoHeight / logo.height);
            const drawWidth = Math.max(1, Math.round(logo.width * ratio));
            const drawHeight = Math.max(1, Math.round(logo.height * ratio));
            const mask = createCanvas(drawWidth, drawHeight);
            const maskContext = mask.getContext("2d");
            maskContext.drawImage(logo, 0, 0, drawWidth, drawHeight);
            maskContext.globalCompositeOperation = "destination-in";
            const radius = Math.max(drawWidth, drawHeight) * 0.55;
            const gradient = maskContext.createRadialGradient(
                drawWidth / 2, drawHeight / 2, 0,
                drawWidth / 2, drawHeight / 2, radius
            );
            gradient.addColorStop(0, "rgba(255,255,255,0.72)");
            gradient.addColorStop(0.48, "rgba(255,255,255,0.34)");
            gradient.addColorStop(0.8, "rgba(255,255,255,0.1)");
            gradient.addColorStop(1, "rgba(255,255,255,0)");
            maskContext.fillStyle = gradient;
            maskContext.fillRect(0, 0, drawWidth, drawHeight);

            context.save();
            context.globalAlpha = 0.2;
            context.filter = "blur(6px)";
            context.drawImage(mask, width - drawWidth + width * 0.1, -height * 0.1);
            context.restore();
        } catch (error) {
            console.warn("Could not render wiki logo in heatmap:", error.message);
        }
    }

    context.fillStyle = palette.text;
    context.font = '700 18px "Google Sans Flex", Arial, sans-serif';
    context.fillText("Contribution activity", padding, padding + 23);

    context.font = '12px "Google Sans Flex", Arial, sans-serif';
    captionLines.forEach((line, index) => context.fillText(line, padding, padding + 46 + index * 16));
    statsLines.forEach((line, index) => drawRichLine(
        context,
        line,
        padding,
        padding + 46 + (captionLines.length + index) * 16
    ));

    context.fillStyle = palette.muted;
    context.font = '11px "Google Sans Flex", Arial, sans-serif';
    for (const label of yearLabels) {
        context.fillStyle = palette.text;
        context.font = '700 11px "Google Sans Flex", Arial, sans-serif';
        context.fillText(label.text, label.x, label.y);
    }
    context.fillStyle = palette.muted;
    context.font = '11px "Google Sans Flex", Arial, sans-serif';
    for (const label of monthLabels) context.fillText(label.text, label.x, label.y);

    for (const square of cells) {
        context.fillStyle = square.fill;
        context.beginPath();
        context.roundRect(square.x, square.y, cell, cell, Math.max(1, Math.floor(cell / 4)));
        context.fill();
    }

    context.fillStyle = palette.muted;
    context.fillText("Edits", padding, legendY + cell - 1);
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
        context.fillText(line, padding, capLineStart + index * 14);
    });

    const png = canvas.toBuffer("image/png");
    return { png, width, height };
}

module.exports = {
    renderHeatmapPng,
    makePalette,
    getIntensity,
    wrapText,
    wrapRichText,
    buildHeatmapCaption,
    makeStatsSegments
};
