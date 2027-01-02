// --- wiki configuration ---
// @deprecated servers are configured with /panel. this file is
// kept only for deployment-level defaults and values that can't be per-server
// (built-in wiki presets, channel mapping, tracker universes, server locks).
const BOT_NAME = "4wiki";

// wiki presets. each entry is one wiki the bot can talk to. which presets a
// server uses is configured per server in `editMe` below (and via /panel).
const WIKIS = {
    // wikipedia (the default wiki when a server hasn't chosen one)
    "wikipedia-en": {
        name: "English Wikipedia",
        baseUrl: "https://en.wikipedia.org",
        apiEndpoint: "https://en.wikipedia.org/w/api.php",
        articlePath: "https://en.wikipedia.org/wiki/",
        prefix: "wikipedia",
        default: true
    }
};

// map a channel or category id to a wiki.
const WIKI_MAP = {};

// enable or disable slash commands globally. the global value is only a
// default: a per-server choice (editMe or saved /panel settings) wins.
const COMMANDS = {
    speedrun: false,
    contribs: false,
    wiki: true,
    game: true,
    parse: true,
    user: false,
    random: false,
    stats: true,
    docs: true,
    editcount: true,
    heatmap: true,
    cosmetic: false,
    panel: true,
    upload: false,
    "recent-changes": true
};

// background features. servers can override these with `editMe` or /panel.
// inline text and voice messages are on by default; everything else is enabled per server.
const FEATURES = {
    inlineText: true,
    // send audio files as discord voice messages; off posts the normal file card.
    voiceMessages: true,
    robloxGame: false,
    visitTracker: false,
    eventTracker: false,
    discordEvents: false,
    deletionWatch: false,
    talkWatch: false,
    twitterWatch: false,
    uploads: false,
    contributionScores: false,
    editCountNeue: false,
    heatmaps: true
};

// Optional follow-up notice sent ephemerally after an authorized /panel opens.
const ADMIN_PANEL_NOTICE = "Heads up, the Twitter watcher is off for now because our Twitter APIs aren't working. We'll turn it back on once they're back up!";

// named shortcuts for /game and [[game:...]]: add entries here to grow the
// list. a value is a roblox place id or a game link. servers can override the
// whole list with Game shortcuts in /panel.
const GAME_SHORTCUTS = {
    "abj":        110541442509291, // a blocks journey by conecorp
    "bedwars":    6872265039,      // bedwars by easy.gg
    "blockate":   1174068786,      // blockate by blockate
    "crossroads": 1818,            // the og game from roblox
    "dig":        126244816328678, // dig!
    "doors":      6516141723,      // doors by lsplash
    "dovedale":   12018816388,     // dovedale railway
    "fathom":     80288324251638,  // fathom 
    "fisch":      16732694052,     // fisch by fisching
    "forsaken":   18687417158,     // forsaken
    "gbp":        12334109280,     // guts & blackpowder
    "gag":        126884695634066, // grow a garden by the garden game
    "hellmet":    13815196156,     // hellmet
    "hh":         263761432,       // horrific housing by cookiescript
    "ia":         5670218884,      // item asylum
    "islands":    4872321990,      // islands by easy.gg
    "oaklands":   9938675423,      // oaklands
    "phighting":  7138009149,      // phighting!
    "rivals":     17625359962,     // rivals by nosniy games
    "sb64":       15644138782,     // super blox 64! by conecorp
    "sbs":        164051105,       // super bomb survival by polyhex
    "sds":        3725149043,      // super doomspire by doomsquires
    "sewh":       16991287194,     // something evil will happen by larvae studios
    "sr":         18238180555,     // superstar racers by conecorp
    "sfoth":      47324,           // sword fight on the heights by shedletsky
    "tpt2":       69184822,        // theme park tycoon 2 by den_s
    "ubg":        13621938427,     // untitled boxing game by drowningsome
    "utg":        14044547200,     // untitled tag game by create
    "utglegacy":  8365905206,      // untitled tag game [legacy] by create
    "ufg":        16157953915,     // untitled farming game by create
    "waapp":      192800,          // work at a pizza place
};

// user ids allowed to use /panel even without Manage Server.
// default user is @whostacking which is the bot owner
const ADMIN_USER_IDS = ["538674236127182866"];

// settings saved by /panel live in data/server-config.json. a copy is written
// to data/backups/ on startup and every `intervalMs`, keeping `retention` files.
// the newest readable backup is restored automatically if the data file is
// missing or corrupt.
const CONFIG_BACKUP = {
    intervalMs: 12 * 60 * 60 * 1000, // 12 hours
    // after /panel edits, back up once the server has been idle this long.
    debounceMs: 2 * 60 * 1000,
    retention: 30
};

// --- per-server configuration ---
// keyed by discord server (guild) id. `default` applies to every server.
// anything saved with /panel is stored in data/server-config.json and takes
// precedence over this object.
//
// each entry may set:
//   name, pfp, bio, banner  - the bot's server profile (applied with editMe)
//   defaultWiki            - wiki preset used when nothing else says otherwise
//   wikis                  - wiki presets enabled in this server (null = all)
//   customWikis            - extra wiki presets for this server (added by /panel)
//   wikiMap                - channel/category ID -> wiki key (replaces WIKI_MAP)
//   commands               - { commandName: true/false }
//   features               - { featureName: true/false }
//   speedrunGames          - ["sb64", "sr", "abj"] games shown in /speedrun
//   speedrunEmoji          - custom emoji ID for /speedrun buttons
//   gameShortcuts          - { name: place ID } shortcuts for /game and [[game:name]]
//   contribsEmoji          - custom emoji ID for /contribs score lists
//   trackerRoleId          - role pinged by the Roblox tracker in this server
//   deletionChannelId      - deletion watcher channel (falls back to config.js)
//   deletionWiki           - wiki the deletion watcher reads (falls back to DELETION_WIKI)
//   deletionCategory       - category the deletion watcher reads (falls back to DELETION_CATEGORY)
//   deletionRoleId         - role pinged by deletion notices
//   talkChannelId          - talk page watcher channel (falls back to config.js)
//   excludeImplicitGroups  - hide implicit MediaWiki groups from /user
//   hiddenGroups           - MediaWiki groups not shown in /user
//   interwikiRoles         - role IDs allowed to use interwiki links
//   containerColor         - accent color for the bot's cards ("#rrggbb" or an RGB integer)
const editMe = {
    default: {
        name: "",
        pfp: "",
        bio: "",
        banner: "",
        defaultWiki: null,
        wikis: null,
        customWikis: {},
        commands: {},
        features: {},
        speedrunEmoji: null,
        trackerRoleId: null,
        deletionChannelId: null,
        deletionWiki: null,
        deletionCategory: null,
        deletionRoleId: null,
        talkChannelId: null,
        containerColor: null
    },

    // doors wiki server (/upload, deletion watcher, talk watcher)
    "1018420500839530536": {
        name: "DOORS Wiki",
        commands: {
            upload: true
        }
    },

    // untitled tag game server (/cosmetic, roblox trackers)
    "996487363624710356": {
        name: "untitled tag game",
        commands: {
            cosmetic: true
        },
        trackerRoleId: "1360880411114209340"
    }
};

// --- upload (fih) ---
// /upload is exclusive to this server.
const UPLOAD = {
    guildId: "1018420500839530536",
    pendingTtlMs: 15 * 60 * 1000,
    maxFileBytes: 100 * 1024 * 1024,
    maxTotalBytes: 200 * 1024 * 1024,
    sessionTtlMs: 10 * 60 * 1000
};

// --- cosmetic (derik) ---
// /cosmetic is exclusive to this server.
const COSMETIC = {
    guildId: "996487363624710356"
};

// --- roblox tracker (derik + fih) ---
// the tracker shares the discord client. `distribution` maps a discord channel
// to one or more roblox universe ids; an entry may be an object such as
// { id: "123", ping: false, frequency: 1000000000 }. `guildId` limits
// tracker announcements and discord scheduled events to that server.
const TRACKER = {
    guildId: "996487363624710356",
    distribution: {
        // derik's games
        "1061009952199692410": [
            "4864117649", // utg recode
            "3202699936", // utg legacy
            "5581729181", // ufg
            { id: "5752062456", ping: false }
        ],
        // fih's game
        "1018420502286581812": [
            { id: "2440500124", frequency: 1000000000 }
        ]
    },
    frequency: 500000,
    updateBatchWindowMs: 5 * 60 * 1000,
    // a game that keeps updating is still posted once its oldest pending
    // update is this old.
    updateMaxBatchAgeMs: 10 * 60 * 1000,
    updatePingAfterMs: 2 * 60 * 60 * 1000,
    intervalMs: 3 * 60 * 1000
};

// event tracker. it polls roblox's public virtual-events endpoint and posts
// discord components v2 announcements.
const EVENT_TRACKER = {
    enabled: true,
    visibility: "public",
    lookaheadDays: 365,
    pastEventGraceDays: 7,
    intervalMs: 5 * 60 * 1000,
    maxPages: 10,
    fetchRetryAttempts: 3,
    requestStaggerMs: 750
};

// --- watchers (fih) ---
// posts newly added candidates from Category:Candidates_for_deletion.
const DELETION_CHANNEL_ID = "1021805956344066129";
const DELETION_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const DELETION_WIKI = "doors-en";
const DELETION_CATEGORY = "Category:Candidates_for_deletion";

// posts newly created talk-page topics through a webhook.
const TALK_CHANNEL_ID = "1018420502286581817";
const TALK_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const TALK_WIKI = "doors-en";

// optional Twitter/X watcher powered by the shared `eyestalk` library.
// disabled by default so existing deployments are unaffected until configured.
const TWITTER_WATCH = {
    enabled: false,
    // temporary global kill switch; this takes precedence over saved server settings.
    temporarilyDisabled: true,
    channelId: "",
    handles: [],
    intervalMs: 10 * 60 * 1000,
    backendOrder: ["nitter", "x_ssr", "fxtwitter"],
    nitterBaseUrl: "",
    proxy: "",
    skipRetweets: false,
    skipReplies: false,
    skipQuotes: false,
    keywordBlacklist: [],
    maxImages: 9,
    maxVideoMb: 25,
    maxPublishPerRound: 5,
    publishGapSeconds: 2,
    maxTweetAgeDays: 30,
    catchUpMaxAgeHours: 24
};

const INLINE_TEXT = true;

const EMOJIS = {
    speedrun: "1477323785366540439",
    contribs: "1472433775593000961"
};

const WEB_SERVER = true;

const PAGE_CACHE_MS = 30 * 60 * 1000;
const NOT_FOUND_DELETE_MS = 5000;

module.exports = {
    BOT_NAME,
    WIKIS,
    WIKI_MAP,
    COMMANDS,
    FEATURES,
    ADMIN_PANEL_NOTICE,
    GAME_SHORTCUTS,
    ADMIN_USER_IDS,
    CONFIG_BACKUP,
    editMe,
    UPLOAD,
    COSMETIC,
    TRACKER,
    EVENT_TRACKER,
    DELETION_CHANNEL_ID,
    DELETION_CHECK_INTERVAL_MS,
    DELETION_WIKI,
    DELETION_CATEGORY,
    TALK_CHANNEL_ID,
    TALK_CHECK_INTERVAL_MS,
    TALK_WIKI,
    TWITTER_WATCH,
    INLINE_TEXT,
    EMOJIS,
    WEB_SERVER,
    PAGE_CACHE_MS,
    NOT_FOUND_DELETE_MS
};
