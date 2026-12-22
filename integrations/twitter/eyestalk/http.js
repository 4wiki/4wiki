// fetch wrapper with optional HTTP(S) proxy support (undici ProxyAgent).
const { ProxyAgent, fetch: undiciFetch } = require("undici");

function createFetch(proxy = "") {
    if (!proxy) return globalThis.fetch;
    // NOTE: ProxyAgent supports http:// and https:// proxies, not socks5://
    const dispatcher = new ProxyAgent(proxy);
    return (url, init = {}) => undiciFetch(url, { ...init, dispatcher });
}

// Retry-After is either delta-seconds or an HTTP date; returns ms or null.
function parseRetryAfter(value, now = Date.now()) {
    if (value === null || value === undefined || value === "") return null;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(value);
    return Number.isNaN(date) ? null : Math.max(0, date - now);
}

module.exports = { createFetch, parseRetryAfter };
