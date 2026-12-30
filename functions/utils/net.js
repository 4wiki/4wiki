// SSRF protection for every outbound request that takes a URL from a user or
// from wiki content: private destinations are refused before the request and
// the validated DNS answer is pinned for the connection.
const dns = require("dns");
const http = require("http");
const https = require("https");
const net = require("net");

// the IPv4 address embedded in an IPv4-mapped IPv6 address written in hex
// (::ffff:7f00:1) or an expanded form; null when it isn't one.
function mappedIPv4(ip) {
    const parts = String(ip).split("::");
    if (parts.length > 2) return null;
    const head = parts[0] ? parts[0].split(":") : [];
    const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
    const groups = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail];
    if (groups.length !== 8 || groups.some(group => !/^[0-9a-f]{1,4}$/i.test(group))) return null;
    const nums = groups.map(group => parseInt(group, 16));
    if (!nums.slice(0, 5).every(num => num === 0) || nums[5] !== 0xffff) return null;
    return [nums[6] >> 8, nums[6] & 0xff, nums[7] >> 8, nums[7] & 0xff].join(".");
}

// address ranges a wiki/media URL must never reach on the bot's network.
function isPrivateAddress(address) {
    const ip = String(address || "").replace(/^\[|\]$/g, "").toLowerCase();
    const family = net.isIP(ip);

    if (family === 4) {
        const [a, b] = ip.split(".").map(Number);
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true; // link-local + metadata
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a === 192 && b === 0) return true;
        if (a === 198 && (b === 18 || b === 19)) return true;
        if (a >= 224) return true; // multicast/reserved
        return false;
    }

    if (family === 6) {
        if (ip === "::" || ip === "::1") return true;
        if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // unique local
        if (ip.startsWith("fe80")) return true; // link-local
        if (ip.startsWith("ff")) return true; // multicast
        // an IPv4-mapped address is IPv4 in disguise: classify the embedded
        // address, whether it's written dotted or in hex.
        const mapped = ip.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1] || mappedIPv4(ip);
        if (mapped) return isPrivateAddress(mapped);
        return false;
    }

    return false;
}

// resolves the destination before requesting it. (DNS can still change
// between this check and the connection; this stops the ordinary cases.)
async function assertPublicDestination(rawUrl, signal = undefined) {
    let url;
    try {
        url = new URL(String(rawUrl));
    } catch {
        throw new Error("Invalid destination URL.");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("Only http(s) destinations are allowed.");
    }

    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host)) {
        if (isPrivateAddress(host)) throw new Error("Refusing to fetch a private network address.");
        return { url, addresses: [{ address: host, family: net.isIP(host) }] };
    }
    const lower = host.toLowerCase();
    if (!lower || lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local") || lower.endsWith(".internal")) {
        throw new Error("Refusing to fetch a private network address.");
    }

    let lookup;
    try {
        lookup = dns.promises.lookup(host, signal ? { all: true, signal } : { all: true });
    } catch (error) {
        if (signal?.aborted) throw signal.reason || new Error("The destination lookup was aborted.");
        throw error;
    }
    const addresses = signal
        ? await Promise.race([
            lookup,
            new Promise((resolve, reject) => {
                if (signal.aborted) {
                    reject(signal.reason || new Error("The destination lookup was aborted."));
                    return;
                }
                const abort = () => reject(signal.reason || new Error("The destination lookup was aborted."));
                signal.addEventListener("abort", abort, { once: true });
                lookup.finally(() => signal.removeEventListener("abort", abort)).catch(() => {});
            })
        ])
        : await lookup;
    if (addresses.length === 0 || addresses.some(entry => isPrivateAddress(entry.address))) {
        throw new Error(`Refusing to fetch ${host}: it resolves to a private address.`);
    }
    return { url, addresses };
}

function createPinnedAgent(protocol, addresses) {
    const AgentClass = protocol === "https:" ? https.Agent : http.Agent;
    const lookup = (_hostname, options, callback) => {
        if (typeof options === "function") {
            callback = options;
            options = {};
        }
        if (options?.all) {
            return callback(null, addresses);
        }
        const chosen = addresses[0];
        return callback(null, chosen.address, chosen.family);
    };
    return new AgentClass({ lookup });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// destroys the pinned agent once the response body is finished, cancelled or
// failed. destroying it right after the headers would abort a slow download.
function releaseAgentWhenDone(agent, response) {
    const body = response?.body;
    if (!body || typeof body.once !== "function") {
        agent.destroy();
        return;
    }
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        agent.destroy();
    };
    body.once("end", release);
    body.once("error", release);
    body.once("close", release);
}

// follows redirects manually so every hop is checked, not just the first URL,
// and pins the validated DNS result to prevent DNS rebinding.
async function fetchChecked(fetchImpl, rawUrl, options = {}, maxRedirects = 5) {
    let currentUrl = String(rawUrl);
    let currentOptions = { ...options };

    for (let redirects = 0; ; redirects++) {
        const { url, addresses } = await assertPublicDestination(currentUrl, currentOptions.signal);
        const agent = createPinnedAgent(url.protocol, addresses);
        const hopOptions = { ...currentOptions, redirect: "manual" };
        if (!hopOptions.agent) hopOptions.agent = agent;
        let response;
        try {
            response = await fetchImpl(currentUrl, hopOptions);
        } catch (error) {
            // no response was returned: release the agent immediately.
            agent.destroy();
            throw error;
        }
        if (!REDIRECT_STATUSES.has(response.status)) {
            releaseAgentWhenDone(agent, response);
            return response;
        }

        const location = response.headers.get("location");
        if (!location) {
            releaseAgentWhenDone(agent, response);
            return response;
        }
        // don't leave the redirect body's connection open.
        try {
            response.body?.destroy?.();
        } catch {}
        agent.destroy();
        if (redirects >= maxRedirects) throw new Error("Too many redirects.");

        currentUrl = new URL(location, currentUrl).toString();
        // a redirected POST becomes a body-less GET.
        if (response.status === 303 ||
            ((response.status === 301 || response.status === 302) &&
                currentOptions.method && currentOptions.method !== "GET" && currentOptions.method !== "HEAD")) {
            currentOptions = { ...currentOptions, method: "GET" };
            delete currentOptions.body;
        }
    }
}

module.exports = { isPrivateAddress, assertPublicDestination, fetchChecked };
