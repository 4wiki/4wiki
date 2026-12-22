// A small TTL cache with a size cap, used for wiki API results.
function createCache({ ttlMs, maxSize = 500 }) {
    const entries = new Map();

    return {
        get(key) {
            const entry = entries.get(key);
            if (!entry) return undefined;
            if (Date.now() >= entry.expiresAt) {
                entries.delete(key);
                return undefined;
            }
            return entry.value;
        },

        set(key, value) {
            entries.set(key, { value, expiresAt: Date.now() + ttlMs });
            while (entries.size > maxSize) {
                entries.delete(entries.keys().next().value);
            }
        }
    };
}

module.exports = { createCache };
