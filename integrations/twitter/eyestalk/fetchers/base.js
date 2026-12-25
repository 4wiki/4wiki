// Fetcher protocol and multi-backend fallback chain (sticky + circuit breaker).

class FetchError extends Error {}

// A temporary backend failure (HTTP 429/5xx): the request may succeed later,
// so the chain parks that backend instead of counting it as a broken one.
class RetryableError extends FetchError {
    constructor(message, { retryAfterMs = null, status = null } = {}) {
        super(message);
        this.retryAfterMs = retryAfterMs;
        this.status = status;
    }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function compareTweetIds(a, b) {
    const idA = BigInt(/^\d+$/.test(String(a ?? "")) ? String(a) : "0");
    const idB = BigInt(/^\d+$/.test(String(b ?? "")) ? String(b) : "0");
    return idA < idB ? -1 : idA > idB ? 1 : 0;
}

function selectRecentTweets(tweets, { sinceId = null, limit = 20 } = {}) {
    let out = [...tweets];
    if (sinceId && sinceId !== "0") {
        out = out.filter((t) => compareTweetIds(t.tweet_id, sinceId) > 0);
    }
    out.sort((a, b) => compareTweetIds(a.tweet_id, b.tweet_id));
    if (limit <= 0) return [];
    return (sinceId && sinceId !== "0") ? out.slice(0, limit) : out.slice(-limit);
}

class FetcherChain {
    constructor(
        fetchers,
        {
            stickyFailThreshold = 3,
            cooldownMs = 600_000,
            rateLimitCooldownMs = 60_000,
            transientCooldownMs = 5_000,
            maxRetryWaitMs = 30_000,
        } = {},
    ) {
        this.fetchers = fetchers;
        this.threshold = stickyFailThreshold;
        this.cooldownMs = cooldownMs;
        this.rateLimitCooldownMs = rateLimitCooldownMs;
        this.transientCooldownMs = transientCooldownMs;
        this.maxRetryWaitMs = maxRetryWaitMs;
        this.sticky = null;
        this.fails = new Map();
        this.openUntil = new Map();
    }

    ordered() {
        const names = new Set(this.fetchers.map((f) => f.name));
        const ordered = [...this.fetchers];
        if (this.sticky && names.has(this.sticky)) {
            ordered.sort((a, b) =>
                a.name === this.sticky ? -1 : b.name === this.sticky ? 1 : 0,
            );
        }
        return ordered;
    }

    available() {
        const now = performance.now();
        return this.ordered().filter(
            (f) => (this.openUntil.get(f.name) ?? 0) <= now,
        );
    }

    recordResult(name, ok) {
        if (ok) {
            this.sticky = name;
            this.fails.set(name, 0);
            this.openUntil.delete(name);
            return;
        }
        const fails = (this.fails.get(name) ?? 0) + 1;
        this.fails.set(name, fails);
        if (fails >= this.threshold) {
            this.openUntil.set(name, performance.now() + this.cooldownMs);
            this.fails.set(name, 0);
            console.warn(
                `Fetcher[${name}] failed ${this.threshold} times in a row, ` +
                    `cooling down for ${this.cooldownMs / 1000}s`,
            );
        }
    }

    // A retryable failure is temporary: park the backend until its Retry-After
    // (or a short backoff) instead of counting it toward the sticky-fail breaker.
    recordRetryable(name, e) {
        const fallbackMs =
            e.status === 429 ? this.rateLimitCooldownMs : this.transientCooldownMs;
        const waitMs = Math.max(0, e.retryAfterMs ?? fallbackMs);
        this.fails.set(name, 0);
        this.openUntil.set(name, performance.now() + waitMs);
        console.warn(
            `Fetcher[${name}] temporary failure` +
                (e.status ? ` (HTTP ${e.status})` : "") +
                `, cooling down for ${Math.ceil(waitMs / 1000)}s`,
        );
        return waitMs;
    }

    // Records a backend error; returns the retry wait (or null otherwise).
    recordError(name, e, errors, label) {
        errors.push(`${name}: ${e.message}`);
        if (e instanceof RetryableError) {
            return this.recordRetryable(name, e);
        }
        this.recordResult(name, false);
        console.warn(
            `Fetcher[${name}] ${label} failed, trying next backend: ${e.message}`,
        );
        return null;
    }

    async start() {
        for (const f of this.fetchers) {
            try {
                await f.start();
            } catch (e) {
                console.warn(`Fetcher[${f.name}] failed to start: ${e.message}`);
                this.openUntil.set(f.name, performance.now() + this.cooldownMs);
            }
        }
    }

    async close() {
        for (const f of this.fetchers) {
            try {
                await f.close();
            } catch {
                // ignore
            }
        }
    }

    async fetchUserTimeline({ targetHandle, sinceId = null, limit = 20 }) {
        const errors = [];
        let retryAfterMs = null;
        let retried = false;
        for (;;) {
            for (const f of this.available()) {
                if (!f.supportsTimeline) continue;
                try {
                    const tweets = await f.fetchUserTimeline({
                        targetHandle,
                        sinceId,
                        limit,
                    });
                    this.recordResult(f.name, true);
                    return tweets;
                } catch (e) {
                    const waitMs = this.recordError(f.name, e, errors, "timeline");
                    if (waitMs !== null) {
                        retryAfterMs = Math.min(retryAfterMs ?? waitMs, waitMs);
                    }
                }
            }
            // one bounded in-call retry when a backend said it will be back soon;
            // longer waits are left to the next poll round.
            if (retried || retryAfterMs === null || retryAfterMs > this.maxRetryWaitMs) {
                break;
            }
            retried = true;
            console.warn(
                `All timeline backends temporarily unavailable, retrying in ${Math.ceil(retryAfterMs / 1000)}s`,
            );
            await sleep(retryAfterMs);
            retryAfterMs = null;
        }
        throw new FetchError(
            errors.length
                ? `All available backends failed: ${errors.join("; ")}`
                : "No available backend",
        );
    }

    async fetchTweet(tweetId) {
        const errors = [];
        let retryAfterMs = null;
        let retried = false;
        for (;;) {
            for (const f of this.available()) {
                try {
                    const tweet = await f.fetchTweet(tweetId);
                    if (tweet) {
                        this.recordResult(f.name, true);
                        return tweet;
                    }
                    // Not found on this backend; try the next one
                } catch (e) {
                    const waitMs = this.recordError(f.name, e, errors, "single tweet");
                    if (waitMs !== null) {
                        retryAfterMs = Math.min(retryAfterMs ?? waitMs, waitMs);
                    }
                }
            }
            if (retried || retryAfterMs === null || retryAfterMs > this.maxRetryWaitMs) {
                break;
            }
            retried = true;
            console.warn(
                `All tweet backends temporarily unavailable, retrying in ${Math.ceil(retryAfterMs / 1000)}s`,
            );
            await sleep(retryAfterMs);
            retryAfterMs = null;
        }
        if (errors.length) {
            throw new FetchError(`All available backends failed: ${errors.join("; ")}`);
        }
        return null;
    }
}

module.exports = { FetchError, RetryableError, compareTweetIds, selectRecentTweets, FetcherChain };
