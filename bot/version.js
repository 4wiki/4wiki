const { execFileSync } = require("child_process");

const REPOSITORY_URL = "https://github.com/4wiki/4wiki";

function git(args) {
    return execFileSync("git", args, {
        cwd: __dirname,
        stdio: ["ignore", "pipe", "ignore"]
    }).toString().trim();
}

// commit the code on disk is checked out from. read on every call, not cached:
// the bot can run for days across a deploy, and a cached value keeps showing
// the commit it started on instead of the latest one.
function getVersion() {
    try {
        const full = git(["rev-parse", "HEAD"]);
        if (/^[0-9a-f]{40}$/.test(full)) {
            // tracked edits mean the code is not exactly that commit.
            const dirty = git(["status", "--porcelain", "--untracked-files=no"]) !== "";
            return {
                short: `${full.slice(0, 7)}${dirty ? "-dirty" : ""}`,
                full,
                url: `${REPOSITORY_URL}/commit/${full}`
            };
        }
    } catch {
        // not a git checkout: fall through.
    }
    return { short: "unknown", full: null, url: null };
}

module.exports = { getVersion, REPOSITORY_URL };
