// Tweet filters: structural (RT/reply/quote), keyword blacklist, and media limits.

const VerdictKind = Object.freeze({
    PASS: "pass",
    DROP: "drop",
    ABSTAIN: "abstain",
    DEFER: "defer",
});

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const { BoundedRegexMatcher } = require("./boundedRegex.js");

class StructuralFilter {
    name = "structural";

    constructor(cfg) {
        this.cfg = cfg;
    }

    async check(ctx) {
        const t = ctx.tweet;
        if (this.cfg.skip_retweets && t.is_retweet) {
            return { kind: VerdictKind.DROP, rule: this.name, reason: "retweet" };
        }
        if (this.cfg.skip_replies && t.is_reply) {
            return { kind: VerdictKind.DROP, rule: this.name, reason: "reply" };
        }
        if (this.cfg.skip_quotes && t.is_quote) {
            return { kind: VerdictKind.DROP, rule: this.name, reason: "quote tweet" };
        }
        return { kind: VerdictKind.ABSTAIN, rule: this.name };
    }
}

class KeywordFilter {
    name = "keyword";

    constructor(cfg) {
        const items = cfg.keyword_blacklist ?? [];
        this.literalPatterns = items
            .filter(item => !item.startsWith("re:"))
            .map(item => new RegExp(escapeRegExp(item), "i"));
        this.regexSources = items.filter(item => item.startsWith("re:")).map(item => item.slice(3));
        this.regexMatcher = this.regexSources.length > 0
            ? new BoundedRegexMatcher(this.regexSources)
            : null;
    }

    async check(ctx) {
        const text = ctx.tweet.text ?? "";
        for (const pat of this.literalPatterns) {
            if (pat.test(text)) {
                return {
                    kind: VerdictKind.DROP,
                    rule: this.name,
                    reason: `matched keyword /${pat.source}/`,
                };
            }
        }
        if (this.regexMatcher) {
            const result = await this.regexMatcher.test(text);
            if (result.matched) {
                const reason = result.timedOut
                    ? "custom keyword pattern exceeded its execution limit"
                    : `matched keyword /${this.regexSources[result.index]}/`;
                return { kind: VerdictKind.DROP, rule: this.name, reason };
            }
        }
        return { kind: VerdictKind.ABSTAIN, rule: this.name };
    }

    async close() {
        await this.regexMatcher?.close();
    }
}

class MediaRuleFilter {
    name = "media_rule";

    constructor(cfg) {
        this.cfg = cfg;
    }

    async check(ctx) {
        const t = ctx.tweet;
        const photos = (t.media ?? []).filter((m) => m.kind === "photo");
        const videos = (t.media ?? []).filter(
            (m) => m.kind === "video" || m.kind === "gif",
        );

        if (photos.length > this.cfg.max_images) {
            ctx.extras.truncateImages = this.cfg.max_images;
        }

        for (const v of videos) {
            if (v.duration_s && v.duration_s > this.cfg.max_video_s) {
                return {
                    kind: VerdictKind.DROP,
                    rule: this.name,
                    reason:
                        `video duration ${Math.round(v.duration_s)}s exceeds ` +
                        `${this.cfg.max_video_s}s`,
                };
            }
        }
        return { kind: VerdictKind.ABSTAIN, rule: this.name };
    }
}

class FilterChain {
    constructor(rules) {
        this.rules = rules;
    }

    async run(ctx) {
        for (const rule of this.rules) {
            const verdict = await rule.check(ctx);
            if (verdict.kind === VerdictKind.DROP || verdict.kind === VerdictKind.DEFER) {
                return verdict;
            }
        }
        return { kind: VerdictKind.PASS, rule: "chain", reason: "" };
    }

    async close() {
        await Promise.all(this.rules.map(rule => rule.close?.()));
    }
}

function buildFilterChain(cfg) {
    return new FilterChain([
        new StructuralFilter(cfg.filter),
        new KeywordFilter(cfg.filter),
        new MediaRuleFilter(cfg.filter),
    ]);
}

module.exports = { VerdictKind, StructuralFilter, KeywordFilter, MediaRuleFilter, FilterChain, buildFilterChain };
