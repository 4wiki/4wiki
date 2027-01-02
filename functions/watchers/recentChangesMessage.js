function escapeMarkdown(value) {
    return String(value ?? "")
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/([\\`*_{}\[\]()#+\-.!|>~])/g, "\\$1")
        .replace(/\s+/g, " ")
        .trim();
}

function truncate(value, limit) {
    const text = String(value ?? "");
    if (text.length <= limit) return text;
    return `${text.slice(0, Math.max(0, limit - 3)).trimEnd()}...`;
}

function articleUrl(articlePath, title) {
    const encodedTitle = encodeURIComponent(String(title || "").replace(/ /g, "_"));
    const path = String(articlePath || "");
    const href = path.includes("$1")
        ? path.replace(/\$1/g, () => encodedTitle)
        : `${path.endsWith("/") ? path : `${path}/`}${encodedTitle}`;
    const url = new URL(href);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("Invalid wiki article URL.");
    return url;
}

function pageAndDiffLinks(subscription, change) {
    const page = articleUrl(subscription.article_path, change.title || "Special:RecentChanges");
    const revid = Number(change.revid);
    const oldRevid = Number(change.old_revid);
    let diff = null;
    if (Number.isSafeInteger(revid) && revid > 0) {
        diff = new URL(page.href);
        diff.searchParams.set("diff", String(revid));
        if (Number.isSafeInteger(oldRevid) && oldRevid > 0) {
            diff.searchParams.set("oldid", String(oldRevid));
        }
    }
    return { page: page.href, diff: diff?.href || null };
}

function changeLabel(change) {
    const type = String(change.type || "change");
    if (type === "new") return "Page created";
    if (type === "edit") return "Page edited";
    if (type === "categorize") return "Category changed";
    if (type === "log") {
        const action = [change.logtype, change.logaction].filter(Boolean).join("/");
        return action ? `Log: ${action}` : "Log entry";
    }
    return type === "external" ? "External change" : type;
}

function hasChangeFlag(change, flag) {
    return Object.prototype.hasOwnProperty.call(change || {}, flag) &&
        change[flag] !== false &&
        change[flag] !== null;
}

function authorName(change) {
    return change.userhidden !== undefined ? "Hidden user" : String(change.user || "Unknown editor");
}

function summaryText(change) {
    if (change.commenthidden !== undefined) return "Edit summary hidden";
    return String(change.comment || "No edit summary");
}

function buildCompactMessage(subscription, change) {
    const links = pageAndDiffLinks(subscription, change);
    const title = change.title ? escapeMarkdown(change.title) : "Hidden page";
    const editor = escapeMarkdown(authorName(change));
    const indicator = change.type === "new" ? "🆕" : change.type === "log" ? "📋" : "✏️";
    const flags = [
        hasChangeFlag(change, "minor") ? "minor" : null,
        hasChangeFlag(change, "bot") || change.tags?.includes?.("bot") ? "bot" : null
    ].filter(Boolean);
    const detail = [
        `**${changeLabel(change)}${flags.length ? ` · ${flags.join(", ")}` : ""}**`,
        `by ${editor}`,
        escapeMarkdown(summaryText(change))
    ].join(" · ");
    const diffLink = links.diff ? ` · [diff](<${links.diff}>)` : "";
    return {
        content: truncate(`${indicator} [${title}](<${links.page}>) — ${detail}${diffLink}`, 1900),
        allowedMentions: { parse: [] }
    };
}

function buildEmbedMessage(subscription, change) {
    const links = pageAndDiffLinks(subscription, change);
    const embed = {
        title: truncate(change.title || "Hidden page", 256),
        url: links.page,
        color: change.type === "new" ? 0x2ecc71 : change.type === "log" ? 0xf1c40f : 0x3498db,
        timestamp: Number.isFinite(Date.parse(change.timestamp))
            ? new Date(change.timestamp).toISOString()
            : undefined,
        fields: [
            { name: "Editor", value: truncate(authorName(change), 1024), inline: true },
            { name: "Change", value: truncate(changeLabel(change), 1024), inline: true },
            { name: "Edit summary", value: truncate(summaryText(change), 1024), inline: false }
        ]
    };

    if (Number.isInteger(Number(change.ns))) {
        embed.fields.push({ name: "Namespace ID", value: String(Number(change.ns)), inline: true });
    }
    if (hasChangeFlag(change, "minor")) {
        embed.fields.push({ name: "Minor edit", value: "Yes", inline: true });
    }
    if (hasChangeFlag(change, "bot") || change.tags?.includes?.("bot")) {
        embed.fields.push({ name: "Bot edit", value: "Yes", inline: true });
    }
    if (links.diff) {
        embed.fields.push({ name: "Revision diff", value: `[Open diff](<${links.diff}>)`, inline: true });
    }

    return {
        embeds: [embed],
        allowedMentions: { parse: [] }
    };
}

function buildNotification(subscription, change) {
    return subscription.format === "compact"
        ? buildCompactMessage(subscription, change)
        : buildEmbedMessage(subscription, change);
}

module.exports = {
    escapeMarkdown,
    truncate,
    articleUrl,
    pageAndDiffLinks,
    changeLabel,
    hasChangeFlag,
    buildCompactMessage,
    buildEmbedMessage,
    buildNotification
};
