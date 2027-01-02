const { WebhookClient } = require("discord.js");
const { DEFAULT_DB_PATH, RecentChangesStore } = require("./recentChangesStore.js");
const { getRecentChanges } = require("./recentChangesApi.js");
const { buildNotification, hasChangeFlag } = require("./recentChangesMessage.js");

const POLL_INTERVAL_MS = 60 * 1000;
const OVERLAP_MS = 60 * 1000;
const MAX_PAGES_PER_POLL = 5;
const MAX_DELIVERIES_PER_POLL = 100;
const MAX_CONCURRENT_WIKIS = 4;
const MAX_API_BACKOFF_MS = 15 * 60 * 1000;

let sharedStore = null;
let sharedMonitor = null;
const webhookClients = new Map();

function getRecentChangesStore() {
    if (!sharedStore) sharedStore = new RecentChangesStore(DEFAULT_DB_PATH);
    return sharedStore;
}

function isChangeFiltered(change, filters = {}) {
    if (Array.isArray(filters.namespaces) && filters.namespaces.length > 0 &&
        !filters.namespaces.includes(Number(change.ns))) return true;
    if (Array.isArray(filters.users) && filters.users.length > 0) {
        const user = String(change.user || "").toLowerCase();
        if (!filters.users.some(name => String(name).toLowerCase() === user)) return true;
    }
    if (Array.isArray(filters.types) && filters.types.length > 0 &&
        !filters.types.includes(String(change.type || ""))) return true;
    if (filters.ignoreMinor && hasChangeFlag(change, "minor")) return true;
    if (filters.ignoreBots && (hasChangeFlag(change, "bot") || change.tags?.includes?.("bot"))) return true;
    return false;
}

function safeErrorMessage(error, webhookToken = "") {
    let message = String(error?.message || error || "Unknown error");
    if (webhookToken) message = message.split(webhookToken).join("[redacted]");
    return message
        .replace(/https?:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[^\s"'<>]+/gi, "[redacted webhook URL]")
        .replace(/[\r\n]+/g, " ")
        .slice(0, 300);
}

function getWebhookClient(subscription) {
    const key = `${subscription.webhook_id}:${subscription.webhook_token}`;
    if (!webhookClients.has(key)) {
        webhookClients.set(key, new WebhookClient({
            id: subscription.webhook_id,
            token: subscription.webhook_token
        }));
    }
    return webhookClients.get(key);
}

async function deliverNotification(subscription, change) {
    return getWebhookClient(subscription).send(buildNotification(subscription, change));
}

function sortChanges(changes) {
    return [...changes].sort((left, right) => {
        const byTime = String(left.timestamp).localeCompare(String(right.timestamp));
        return byTime || Number(left.rcid) - Number(right.rcid);
    });
}

class RecentChangesMonitor {
    constructor({
        store,
        fetchChanges = getRecentChanges,
        deliver = deliverNotification,
        pollIntervalMs = POLL_INTERVAL_MS,
        maxPagesPerPoll = MAX_PAGES_PER_POLL,
        maxDeliveriesPerPoll = MAX_DELIVERIES_PER_POLL,
        now = Date.now
    } = {}) {
        if (!store) throw new Error("Recent Changes monitor requires a persistent store.");
        this.store = store;
        this.fetchChanges = fetchChanges;
        this.deliver = deliver;
        this.pollIntervalMs = pollIntervalMs;
        this.maxPagesPerPoll = maxPagesPerPoll;
        this.maxDeliveriesPerPoll = maxDeliveriesPerPoll;
        this.now = now;
        this.inFlight = new Set();
        this.apiFailures = new Map();
        this.timer = null;
        this.running = false;
    }

    start() {
        if (this.running) return this;
        this.running = true;
        const loop = async () => {
            if (!this.running) return;
            try {
                await this.pollOnce();
            } catch (error) {
                console.error("recentChanges: monitor pass failed:", safeErrorMessage(error));
            }
            if (!this.running) return;
            this.timer = setTimeout(loop, this.pollIntervalMs);
            this.timer.unref?.();
        };
        void loop();
        return this;
    }

    stop() {
        this.running = false;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }

    async pollOnce() {
        const endpoints = this.store.listEndpoints();
        for (let offset = 0; offset < endpoints.length; offset += MAX_CONCURRENT_WIKIS) {
            await Promise.all(endpoints
                .slice(offset, offset + MAX_CONCURRENT_WIKIS)
                .map(endpoint => this.pollEndpoint(endpoint)));
        }
    }

    async pollEndpoint(apiEndpoint) {
        if (this.inFlight.has(apiEndpoint)) return;
        const backoffUntil = this.apiFailures.get(apiEndpoint)?.until || 0;
        if (this.now() < backoffUntil) return;

        this.inFlight.add(apiEndpoint);
        try {
            if (!await this.processPending(apiEndpoint)) return;

            const checkpoint = this.store.getCheckpoint(apiEndpoint);
            if (!checkpoint) return;
            const startMs = Date.parse(checkpoint.last_timestamp) - OVERLAP_MS;
            const startTimestamp = Number.isFinite(startMs)
                ? new Date(startMs).toISOString()
                : null;
            const result = await this.fetchChanges(apiEndpoint, startTimestamp, {
                maxPages: this.maxPagesPerPoll
            });
            this.apiFailures.delete(apiEndpoint);
            this.store.enqueueChanges(apiEndpoint, sortChanges(result.changes));
            await this.processPending(apiEndpoint);
        } catch (error) {
            const previous = this.apiFailures.get(apiEndpoint)?.attempts || 0;
            const attempts = previous + 1;
            const delay = Math.min(MAX_API_BACKOFF_MS, 15_000 * (2 ** Math.min(attempts - 1, 6)));
            this.apiFailures.set(apiEndpoint, { attempts, until: this.now() + delay });
            console.error(`recentChanges: poll failed for ${apiEndpoint}:`, safeErrorMessage(error));
        } finally {
            this.inFlight.delete(apiEndpoint);
        }
    }

    async processPending(apiEndpoint) {
        let deliveredCount = 0;
        for (const queued of this.store.getQueuedChanges(apiEndpoint)) {
            const deliveries = this.store.getDeliveries(apiEndpoint, queued.rcid);
            for (const delivery of deliveries) {
                if (delivery.status !== "pending") continue;
                if (delivery.next_attempt_at && Date.parse(delivery.next_attempt_at) > this.now()) return false;
                if (deliveredCount >= this.maxDeliveriesPerPoll) return false;

                const subscription = this.store.getSubscription(delivery.subscription_id);
                if (!subscription) continue;
                if (isChangeFiltered(queued.change, subscription.filters)) {
                    this.store.markDelivery(apiEndpoint, queued.rcid, subscription.id, "filtered");
                    continue;
                }

                try {
                    await this.deliver(subscription, queued.change);
                    this.store.markDelivery(apiEndpoint, queued.rcid, subscription.id, "sent");
                    deliveredCount++;
                } catch (error) {
                    const attempts = Number(delivery.attempt_count) + 1;
                    const delay = Math.min(MAX_API_BACKOFF_MS, 15_000 * (2 ** Math.min(attempts - 1, 6)));
                    const message = safeErrorMessage(error, subscription.webhook_token);
                    this.store.markDeliveryRetry(apiEndpoint, queued.rcid, subscription.id, {
                        nextAttemptAt: new Date(this.now() + delay).toISOString(),
                        error: message
                    });
                    console.error(
                        `recentChanges: delivery failed for subscription ${subscription.id}, rcid ${queued.rcid}:`,
                        message
                    );
                    return false;
                }
            }

            const remaining = this.store.getDeliveries(apiEndpoint, queued.rcid)
                .some(delivery => delivery.status === "pending");
            if (remaining) return false;
            this.store.completeChange(apiEndpoint, queued.rcid, queued.timestamp);
        }
        return true;
    }
}

function startRecentChangesWatch() {
    if (sharedMonitor) return sharedMonitor;
    sharedMonitor = new RecentChangesMonitor({ store: getRecentChangesStore() });
    sharedMonitor.start();
    console.log("recentChanges: monitoring subscribed MediaWiki wikis.");
    return sharedMonitor;
}

function stopRecentChangesWatch() {
    sharedMonitor?.stop();
    sharedMonitor = null;
    sharedStore?.close();
    sharedStore = null;
    webhookClients.clear();
}

module.exports = {
    POLL_INTERVAL_MS,
    OVERLAP_MS,
    MAX_PAGES_PER_POLL,
    MAX_DELIVERIES_PER_POLL,
    MAX_CONCURRENT_WIKIS,
    isChangeFiltered,
    safeErrorMessage,
    sortChanges,
    deliverNotification,
    getRecentChangesStore,
    RecentChangesMonitor,
    startRecentChangesWatch,
    stopRecentChangesWatch
};
