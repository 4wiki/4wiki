const assert = require("node:assert/strict");
const test = require("node:test");
const dns = require("node:dns");

const { isPrivateAddress, assertPublicDestination, fetchChecked } = require("../functions/utils/net.js");
const { retry } = require("../functions/utils/index.js");

function fakeResponse(status, headers = {}, body = null) {
    return {
        status,
        headers: { get: name => headers[String(name).toLowerCase()] ?? null },
        body
    };
}

test("retry abandons operations when their cancellation signal is aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    let attempts = 0;

    await assert.rejects(
        retry(async () => {
            attempts++;
            throw new Error("cancelled");
        }, "cancelled operation", 3, undefined, () => !controller.signal.aborted),
        /cancelled/
    );
    assert.equal(attempts, 1);
});

test("isPrivateAddress blocks loopback, link-local, private and reserved ranges", () => {
    for (const ip of [
        "0.0.0.0",
        "10.1.2.3",
        "127.0.0.1",
        "169.254.169.254", // cloud metadata
        "172.16.0.1",
        "172.31.255.255",
        "192.168.1.1",
        "100.64.0.1",
        "192.0.0.1",
        "198.18.0.1",
        "224.0.0.1",
        "255.255.255.255",
        "::",
        "::1",
        "fc00::1",
        "fd12:3456::1",
        "fe80::1",
        "ff02::1"
    ]) {
        assert.equal(isPrivateAddress(ip), true, `${ip} should be private`);
    }
});

test("isPrivateAddress allows public addresses", () => {
    for (const ip of ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) {
        assert.equal(isPrivateAddress(ip), false, `${ip} should be public`);
    }
});

test("isPrivateAddress classifies IPv4-mapped IPv6 addresses", () => {
    assert.equal(isPrivateAddress("::ffff:127.0.0.1"), true);
    assert.equal(isPrivateAddress("::ffff:7f00:1"), true);
    assert.equal(isPrivateAddress("::ffff:10.0.0.1"), true);
    assert.equal(isPrivateAddress("::ffff:8.8.8.8"), false);
});

test("isPrivateAddress treats bracketed IPv6 addresses like bare ones", () => {
    assert.equal(isPrivateAddress("[::1]"), true);
    assert.equal(isPrivateAddress("[2606:4700:4700::1111]"), false);
});

test("isPrivateAddress treats non-addresses as public (nothing to block)", () => {
    assert.equal(isPrivateAddress("example.com"), false);
    assert.equal(isPrivateAddress(""), false);
    assert.equal(isPrivateAddress(null), false);
});

test("assertPublicDestination rejects malformed and non-http(s) URLs", async () => {
    await assert.rejects(() => assertPublicDestination("not a url"), /Invalid destination URL/);
    await assert.rejects(() => assertPublicDestination("file:///etc/passwd"), /Only http\(s\)/);
    await assert.rejects(() => assertPublicDestination("ftp://example.com/file"), /Only http\(s\)/);
});

test("assertPublicDestination rejects private hosts before any request", async () => {
    for (const url of [
        "http://127.0.0.1/api.php",
        "http://localhost/api.php",
        "http://foo.localhost/api.php",
        "http://[::1]/api.php",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/api.php",
        "http://service.internal/api.php"
    ]) {
        await assert.rejects(() => assertPublicDestination(url), undefined, url);
    }
});

test("assertPublicDestination accepts a public IP literal without DNS", async () => {
    const { url, addresses } = await assertPublicDestination("https://93.184.216.34/wiki");
    assert.equal(url.hostname, "93.184.216.34");
    assert.deepEqual(addresses, [{ address: "93.184.216.34", family: 4 }]);
});

test("assertPublicDestination honors an abort signal while DNS lookup is slow", async () => {
    const originalLookup = dns.promises.lookup;
    dns.promises.lookup = () => new Promise(() => {});
    try {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new Error("lookup deadline")), 10);
        await assert.rejects(
            () => assertPublicDestination("https://slow.example/wiki", controller.signal),
            /lookup deadline|destination lookup was aborted/
        );
    } finally {
        dns.promises.lookup = originalLookup;
    }
});

test("fetchChecked refuses a private URL without calling fetch", async () => {
    let called = false;
    const fetchImpl = async () => {
        called = true;
        return fakeResponse(200);
    };
    await assert.rejects(() => fetchChecked(fetchImpl, "http://127.0.0.1/"), /private network address/);
    assert.equal(called, false);
});

test("fetchChecked follows public redirects, absolute and relative", async () => {
    const calls = [];
    const fetchImpl = async url => {
        calls.push(url);
        if (calls.length === 1) return fakeResponse(301, { location: "https://8.8.8.8/final" });
        if (calls.length === 2) return fakeResponse(302, { location: "/relative" });
        return fakeResponse(200);
    };

    const response = await fetchChecked(fetchImpl, "https://93.184.216.34/start");
    assert.equal(response.status, 200);
    assert.deepEqual(calls, [
        "https://93.184.216.34/start",
        "https://8.8.8.8/final",
        "https://8.8.8.8/relative"
    ]);
});

test("fetchChecked re-checks every redirect hop and refuses a private one", async () => {
    const fetchImpl = async () => fakeResponse(302, { location: "http://169.254.169.254/latest/meta-data/" });
    await assert.rejects(() => fetchChecked(fetchImpl, "https://93.184.216.34/"), /private network address/);
});

test("fetchChecked stops after maxRedirects", async () => {
    let calls = 0;
    const fetchImpl = async () => {
        calls++;
        return fakeResponse(302, { location: "https://8.8.8.8/next" });
    };
    await assert.rejects(() => fetchChecked(fetchImpl, "https://8.8.8.8/", {}, 2), /Too many redirects/);
    assert.equal(calls, 3);
});

test("fetchChecked turns a redirected POST into a body-less GET", async () => {
    const seen = [];
    const fetchImpl = async (url, options) => {
        seen.push({ method: options.method, body: options.body });
        return seen.length === 1
            ? fakeResponse(303, { location: "https://8.8.8.8/result" })
            : fakeResponse(200);
    };

    await fetchChecked(fetchImpl, "https://8.8.8.8/", { method: "POST", body: "payload" });
    assert.deepEqual(seen, [
        { method: "POST", body: "payload" },
        { method: "GET", body: undefined }
    ]);
});

test("fetchChecked returns a redirect response that has no location", async () => {
    const redirect = fakeResponse(302);
    const response = await fetchChecked(async () => redirect, "https://8.8.8.8/");
    assert.equal(response, redirect);
});
