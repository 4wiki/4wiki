const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { MONITOR_DIR } = require("../utils/state.js");

const DEFAULT_DB_PATH = path.join(MONITOR_DIR, "recent-changes", "state.db");
const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS subscriptions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id        TEXT NOT NULL,
    channel_id      TEXT NOT NULL,
    webhook_id      TEXT NOT NULL,
    webhook_token   TEXT NOT NULL,
    api_endpoint    TEXT NOT NULL,
    base_url        TEXT NOT NULL,
    article_path    TEXT NOT NULL,
    wiki_name       TEXT NOT NULL,
    format          TEXT NOT NULL DEFAULT 'embed'
                    CHECK (format IN ('compact', 'embed')),
    filters_json    TEXT NOT NULL DEFAULT '{}',
    start_rcid      INTEGER NOT NULL DEFAULT 0,
    active          INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    UNIQUE (guild_id, api_endpoint)
);

CREATE INDEX IF NOT EXISTS idx_recent_changes_subscriptions_endpoint
    ON subscriptions (api_endpoint, active);
CREATE INDEX IF NOT EXISTS idx_recent_changes_subscriptions_guild
    ON subscriptions (guild_id, id);

CREATE TABLE IF NOT EXISTS checkpoints (
    api_endpoint    TEXT PRIMARY KEY,
    last_rcid       INTEGER NOT NULL DEFAULT 0,
    last_timestamp  TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS changes (
    api_endpoint    TEXT NOT NULL,
    rcid            INTEGER NOT NULL,
    timestamp       TEXT NOT NULL,
    payload_json    TEXT NOT NULL,
    PRIMARY KEY (api_endpoint, rcid)
);
CREATE INDEX IF NOT EXISTS idx_recent_changes_queue
    ON changes (api_endpoint, timestamp, rcid);

CREATE TABLE IF NOT EXISTS deliveries (
    api_endpoint    TEXT NOT NULL,
    rcid            INTEGER NOT NULL,
    subscription_id INTEGER NOT NULL
                    REFERENCES subscriptions (id) ON DELETE CASCADE,
    status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'sent', 'filtered')),
    attempt_count   INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    last_error      TEXT,
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (api_endpoint, rcid, subscription_id),
    FOREIGN KEY (api_endpoint, rcid)
        REFERENCES changes (api_endpoint, rcid) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_recent_changes_delivery_due
    ON deliveries (api_endpoint, status, next_attempt_at);

CREATE TABLE IF NOT EXISTS processed_changes (
    api_endpoint    TEXT NOT NULL,
    rcid            INTEGER NOT NULL,
    timestamp       TEXT NOT NULL,
    PRIMARY KEY (api_endpoint, rcid)
);
CREATE INDEX IF NOT EXISTS idx_recent_changes_processed_time
    ON processed_changes (api_endpoint, timestamp);
`;

function nowIso() {
    return new Date().toISOString();
}

function parseSubscription(row) {
    if (!row) return null;
    let filters = {};
    try {
        filters = JSON.parse(row.filters_json || "{}");
    } catch (error) {
        console.error(`recentChanges: could not read filters for subscription ${row.id}:`, error.message);
    }
    return {
        ...row,
        filters,
        active: row.active === 1
    };
}

class RecentChangesStore {
    constructor(dbPath = DEFAULT_DB_PATH) {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
        this.db = new DatabaseSync(dbPath);
        this.db.exec("PRAGMA journal_mode=WAL");
        this.db.exec("PRAGMA synchronous=FULL");
        this.db.exec("PRAGMA foreign_keys=ON");
        this.db.exec("PRAGMA busy_timeout=5000");

        const version = Number(this.db.prepare("PRAGMA user_version").get().user_version) || 0;
        if (version > SCHEMA_VERSION) {
            this.db.close();
            throw new Error(`Recent Changes database version ${version} is newer than supported version ${SCHEMA_VERSION}.`);
        }
        this.db.exec(SCHEMA);
        this.db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
        try {
            fs.chmodSync(dbPath, 0o600);
        } catch {
            // Windows and some mounted filesystems do not support POSIX modes.
        }
    }

    close() {
        this.db.close();
    }

    transaction(callback) {
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const result = callback();
            this.db.exec("COMMIT");
            return result;
        } catch (error) {
            try { this.db.exec("ROLLBACK"); } catch {}
            throw error;
        }
    }

    addSubscription(subscription, baseline) {
        const now = nowIso();
        return this.transaction(() => {
            const duplicate = this.db.prepare(
                "SELECT id FROM subscriptions WHERE guild_id = ? AND api_endpoint = ?"
            ).get(String(subscription.guild_id), subscription.api_endpoint);
            if (duplicate) throw new Error("This server already has a subscription for that wiki.");

            const baselineRcid = Number(baseline?.rcid) || 0;
            const baselineTimestamp = Number.isFinite(Date.parse(baseline?.timestamp))
                ? new Date(baseline.timestamp).toISOString()
                : now;
            this.db.prepare(
                `INSERT OR IGNORE INTO checkpoints
                    (api_endpoint, last_rcid, last_timestamp, updated_at)
                 VALUES (?, ?, ?, ?)`
            ).run(subscription.api_endpoint, baselineRcid, baselineTimestamp, now);

            const result = this.db.prepare(
                `INSERT INTO subscriptions
                    (guild_id, channel_id, webhook_id, webhook_token, api_endpoint,
                     base_url, article_path, wiki_name, format, filters_json,
                     start_rcid, active, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
            ).run(
                String(subscription.guild_id),
                String(subscription.channel_id),
                String(subscription.webhook_id),
                String(subscription.webhook_token),
                subscription.api_endpoint,
                subscription.base_url,
                subscription.article_path,
                subscription.wiki_name,
                subscription.format || "embed",
                JSON.stringify(subscription.filters || {}),
                baselineRcid,
                now,
                now
            );
            const id = Number(result.lastInsertRowid);
            this.db.prepare(
                `INSERT OR IGNORE INTO deliveries
                    (api_endpoint, rcid, subscription_id, status, updated_at)
                 SELECT api_endpoint, rcid, ?, 'pending', ?
                 FROM changes
                 WHERE api_endpoint = ? AND rcid > ?`
            ).run(id, now, subscription.api_endpoint, baselineRcid);
            return id;
        });
    }

    listSubscriptions(guildId = null) {
        const rows = guildId === null
            ? this.db.prepare("SELECT * FROM subscriptions WHERE active = 1 ORDER BY guild_id, id").all()
            : this.db.prepare("SELECT * FROM subscriptions WHERE guild_id = ? AND active = 1 ORDER BY id").all(String(guildId));
        return rows.map(parseSubscription);
    }

    getSubscription(id, guildId = null) {
        const row = guildId === null
            ? this.db.prepare("SELECT * FROM subscriptions WHERE id = ? AND active = 1").get(Number(id))
            : this.db.prepare("SELECT * FROM subscriptions WHERE id = ? AND guild_id = ? AND active = 1").get(Number(id), String(guildId));
        return parseSubscription(row);
    }

    listEndpoints() {
        return this.db.prepare(
            "SELECT DISTINCT api_endpoint FROM subscriptions WHERE active = 1 ORDER BY api_endpoint"
        ).all().map(row => row.api_endpoint);
    }

    listSubscriptionsForEndpoint(apiEndpoint) {
        return this.db.prepare(
            "SELECT * FROM subscriptions WHERE api_endpoint = ? AND active = 1 ORDER BY id"
        ).all(apiEndpoint).map(parseSubscription);
    }

    updateSubscription(id, guildId, patch) {
        const allowed = new Set(["channel_id", "webhook_id", "webhook_token", "format", "filters"]);
        const fields = [];
        const values = [];
        for (const [key, value] of Object.entries(patch || {})) {
            if (!allowed.has(key) || value === undefined) continue;
            const column = key === "filters" ? "filters_json" : key;
            fields.push(`${column} = ?`);
            values.push(key === "filters" ? JSON.stringify(value) : String(value));
        }
        if (fields.length === 0) return false;
        fields.push("updated_at = ?");
        values.push(nowIso(), Number(id), String(guildId));
        const result = this.db.prepare(
            `UPDATE subscriptions SET ${fields.join(", ")} WHERE id = ? AND guild_id = ? AND active = 1`
        ).run(...values);
        return result.changes === 1;
    }

    deleteSubscription(id, guildId) {
        const result = this.db.prepare(
            "DELETE FROM subscriptions WHERE id = ? AND guild_id = ?"
        ).run(Number(id), String(guildId));
        return result.changes === 1;
    }

    getCheckpoint(apiEndpoint) {
        return this.db.prepare("SELECT * FROM checkpoints WHERE api_endpoint = ?").get(apiEndpoint) || null;
    }

    enqueueChanges(apiEndpoint, changes) {
        const insertChange = this.db.prepare(
            `INSERT OR IGNORE INTO changes (api_endpoint, rcid, timestamp, payload_json)
             VALUES (?, ?, ?, ?)`
        );
        const insertDelivery = this.db.prepare(
            `INSERT OR IGNORE INTO deliveries
                (api_endpoint, rcid, subscription_id, status, updated_at)
             VALUES (?, ?, ?, 'pending', ?)`
        );
        const isProcessed = this.db.prepare(
            "SELECT 1 FROM processed_changes WHERE api_endpoint = ? AND rcid = ?"
        );

        this.transaction(() => {
            const subscriptions = this.listSubscriptionsForEndpoint(apiEndpoint);
            for (const change of changes) {
                const rcid = Number(change.rcid);
                const timestamp = new Date(change.timestamp).toISOString();
                if (!Number.isSafeInteger(rcid) || rcid < 1 || !Number.isFinite(Date.parse(timestamp))) {
                    throw new Error("MediaWiki returned a Recent Changes entry without a valid rcid or timestamp.");
                }
                if (isProcessed.get(apiEndpoint, rcid)) continue;
                const inserted = insertChange.run(apiEndpoint, rcid, timestamp, JSON.stringify(change));
                if (inserted.changes !== 1) continue;
                for (const subscription of subscriptions) {
                    if (rcid <= Number(subscription.start_rcid || 0)) continue;
                    insertDelivery.run(apiEndpoint, rcid, subscription.id, nowIso());
                }
            }
        });
    }

    getQueuedChanges(apiEndpoint) {
        return this.db.prepare(
            `SELECT api_endpoint, rcid, timestamp, payload_json
             FROM changes WHERE api_endpoint = ?
             ORDER BY timestamp ASC, rcid ASC`
        ).all(apiEndpoint).map(row => ({
            ...row,
            change: JSON.parse(row.payload_json)
        }));
    }

    getDeliveries(apiEndpoint, rcid) {
        return this.db.prepare(
            `SELECT * FROM deliveries
             WHERE api_endpoint = ? AND rcid = ?
             ORDER BY subscription_id`
        ).all(apiEndpoint, Number(rcid));
    }

    markDelivery(apiEndpoint, rcid, subscriptionId, status) {
        if (!["sent", "filtered"].includes(status)) throw new Error("Invalid delivery status.");
        this.db.prepare(
            `UPDATE deliveries SET status = ?, next_attempt_at = NULL, last_error = NULL, updated_at = ?
             WHERE api_endpoint = ? AND rcid = ? AND subscription_id = ?`
        ).run(status, nowIso(), apiEndpoint, Number(rcid), Number(subscriptionId));
    }

    markDeliveryRetry(apiEndpoint, rcid, subscriptionId, { nextAttemptAt, error }) {
        this.db.prepare(
            `UPDATE deliveries
             SET attempt_count = attempt_count + 1, next_attempt_at = ?, last_error = ?, updated_at = ?
             WHERE api_endpoint = ? AND rcid = ? AND subscription_id = ? AND status = 'pending'`
        ).run(nextAttemptAt, String(error).slice(0, 300), nowIso(), apiEndpoint, Number(rcid), Number(subscriptionId));
    }

    completeChange(apiEndpoint, rcid, timestamp) {
        const completedAt = nowIso();
        const normalizedTimestamp = new Date(timestamp).toISOString();
        this.transaction(() => {
            const checkpoint = this.getCheckpoint(apiEndpoint);
            const lastRcid = Math.max(Number(checkpoint?.last_rcid) || 0, Number(rcid));
            const lastTimestamp = checkpoint && checkpoint.last_timestamp > normalizedTimestamp
                ? checkpoint.last_timestamp
                : normalizedTimestamp;
            this.db.prepare(
                `INSERT INTO checkpoints (api_endpoint, last_rcid, last_timestamp, updated_at)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(api_endpoint) DO UPDATE SET
                    last_rcid = excluded.last_rcid,
                    last_timestamp = excluded.last_timestamp,
                    updated_at = excluded.updated_at`
            ).run(apiEndpoint, lastRcid, lastTimestamp, completedAt);
            this.db.prepare(
                `INSERT OR IGNORE INTO processed_changes (api_endpoint, rcid, timestamp)
                 VALUES (?, ?, ?)`
            ).run(apiEndpoint, Number(rcid), normalizedTimestamp);
            this.db.prepare(
                "DELETE FROM changes WHERE api_endpoint = ? AND rcid = ?"
            ).run(apiEndpoint, Number(rcid));
            const overlapCutoff = new Date(Date.parse(lastTimestamp) - 2 * 60 * 1000).toISOString();
            this.db.prepare(
                "DELETE FROM processed_changes WHERE api_endpoint = ? AND timestamp < ?"
            ).run(apiEndpoint, overlapCutoff);
        });
    }
}

module.exports = { DEFAULT_DB_PATH, SCHEMA_VERSION, RecentChangesStore };
