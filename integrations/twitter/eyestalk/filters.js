// Tweet filters: structural (RT/reply/quote), keyword blacklist, and media limits.

const VerdictKind = Object.freeze({
    PASS: "pass",
    DROP: "drop",
    ABSTAIN: "abstain",
    DEFER: "defer",
});

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
        this.patterns = (cfg.keyword_blacklist ?? []).map((item) =>
            item.startsWith("re:")
                ? new RegExp(item.slice(3), "i")
                : new RegExp(escapeRegExp(item), "i"),
        );
    }

    async check(ctx) {
        const text = ctx.tweet.text ?? "";
        for (const pat of this.patterns) {
            if (pat.test(text)) {
                return {
                    kind: VerdictKind.DROP,
                    rule: this.name,
                    reason: `matched keyword /${pat.source}/`,
                };
            }
        }
        return { kind: VerdictKind.ABSTAIN, rule: this.name };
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
}

function buildFilterChain(cfg) {
    return new FilterChain([
        new StructuralFilter(cfg.filter),
        new KeywordFilter(cfg.filter),
        new MediaRuleFilter(cfg.filter),
    ]);
}

module.exports = { VerdictKind, StructuralFilter, KeywordFilter, MediaRuleFilter, FilterChain, buildFilterChain };
