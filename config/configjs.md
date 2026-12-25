---
tags:
  - tag: selfhost
    primary: true
---

# config.js

`config.js` is deprecated: each server is configured with `/panel`. The file is kept only for deployment-level defaults. A server that has never been set up only sees `/panel` until it saves its first setting (for example by enabling a wiki).

Copy `config_example.js` to `config.js` to start from the example. Settings are merged in this order, highest first:

1. values saved with `/panel`
2. `editMe[serverId]`
3. `editMe.default`
4. global settings in `config.js`

## Main settings

| Setting                                                                                   | Description                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOT_NAME`                                                                                | Optional display name. The bot's Discord name is used when empty.                                                                                                           |
| `WIKIS`                                                                                   | Supported wikis: name, MediaWiki API endpoint, article URL, message prefix, optional emoji and `default: true`.                                                             |
| `WIKI_MAP`                                                                                | Discord channel or category IDs mapped to wikis. Without a match, the wiki marked `default: true` is used; if none is marked, the first wiki is used.                       |
| `COMMANDS`                                                                                | Deployment defaults for slash commands: `speedrun`, `contribs`, `wiki`, `game`, `parse`, `user`, `random`, `cosmetic`, `admin` and `upload`.                                |
| `FEATURES`                                                                                | Defaults for background features: `inlineText`, `voiceMessages`, `robloxGame`, `visitTracker`, `eventTracker`, `discordEvents`, `deletionWatch`, `talkWatch` and `uploads`. |
| `GAME_SHORTCUTS`                                                                          | Named shortcuts for `/game` and `[[game:...]]`, mapping a name to a Roblox place ID or game link.                                                                           |
| `ADMIN_USER_IDS`                                                                          | Users allowed to use `/panel` without the **Manage Server** permission.                                                                                                     |
| `editMe`                                                                                  | Per-server configuration keyed by server ID; `default` applies everywhere.                                                                                                  |
| `UPLOAD`                                                                                  | `/upload` settings: guild, approval expiry, size limits and MediaWiki session reuse.                                                                                        |
| `COSMETIC`                                                                                | `/cosmetic` settings: guild.                                                                                                                                                |
| `TRACKER`                                                                                 | Roblox visit/update tracker: guild, role, channel distribution, frequency and batching.                                                                                     |
| `EVENT_TRACKER`                                                                           | Roblox experience-event tracker: enabled state, visibility, look-ahead, grace period, polling and fetch settings.                                                           |
| `DELETION_CHANNEL_ID`, `DELETION_CHECK_INTERVAL_MS`, `DELETION_WIKI`, `DELETION_CATEGORY` | Deletion-candidate watcher destination, interval, wiki and category.                                                                                                        |
| `TALK_CHANNEL_ID`, `TALK_CHECK_INTERVAL_MS`, `TALK_WIKI`                                  | Talk-page watcher destination, interval and wiki.                                                                                                                           |
| `INLINE_TEXT`                                                                             | Enables inline wiki syntax in messages.                                                                                                                                     |
| `EMOJIS`                                                                                  | Optional feature emojis for speedrun buttons and contribution scores.                                                                                                       |
| `WEB_SERVER`                                                                              | Starts the status web server when `true`.                                                                                                                                   |
| `PAGE_CACHE_MS`                                                                           | Page cache lifetime, 30 minutes by default.                                                                                                                                 |
| `NOT_FOUND_DELETE_MS`                                                                     | How long "not found" messages stay visible, 5 seconds by default.                                                                                                           |
| `PORT`                                                                                    | Status web server port, `3000` by default. Not needed when `WEB_SERVER=false`.                                                                                              |

`/upload` is registered only in `UPLOAD.guildId`, and `/cosmetic` only in `COSMETIC.guildId`. These guild restrictions still apply when a command is enabled in the global defaults.

## Environment variables

Copy `.env.example` to `.env`. `DISCORD_TOKEN` is required. `PORT` is optional and defaults to `3000` when the status web server is enabled. The MediaWiki credentials `WIKI_BOT_USERNAME` and `WIKI_BOT_PASSWORD` are needed only for `/upload`; per-wiki and upload-server overrides are also supported. Optional `TWITTER_WATCH_*` overrides are listed in `.env.example`.

Do not commit `.env` or live bot credentials.

## Examples

### Set per-server defaults

```js
const editMe = {
    default: {
        defaultWiki: "wikipedia-en"
    },
    "123456789012345678": {
        name: "Example Wiki",
        defaultWiki: "example-wiki",
        wikis: ["example-wiki", "wikipedia-en"],
        commands: { upload: true, contribs: false },
        features: { robloxGame: true, visitTracker: true },
        speedrunGames: ["sb64", "utg"],
        trackerRoleId: "123456789012345678",
        containerColor: "#5865F2"
    }
};
```

A server's entry overrides `default`, and anything saved with `/panel` overrides both.

### Toggle commands and features

```js
const COMMANDS = {
    wiki: true,
    game: true,
    panel: true,
    speedrun: false
};

const FEATURES = {
    inlineText: true,
    voiceMessages: true,
    robloxGame: true,
    visitTracker: false
};
```

### Add game shortcuts

```js
const GAME_SHORTCUTS = {
    crossroads: 1818,
    doors: "https://www.roblox.com/games/6516141723"
};
```

Both `/game crossroads` and `[[game:doors]]` then work.

### Route the Roblox tracker

```js
const TRACKER = {
    guildId: "123456789012345678",
    distribution: {
        "123456789012345678": [
            "4864117649",
            { id: "3202699936", ping: false, frequency: 1000000 }
        ]
    },
    frequency: 500000
};
```

Each distribution entry is a universe ID or an object with `id`, `ping` and `frequency`.

### Precedence in practice

```
/panel saved:        features.robloxGame = false   <- wins
editMe["123..."]:    features.robloxGame = true
editMe.default:      features.robloxGame = true
config.js FEATURES:  robloxGame = false
```

Keep Discord IDs as strings (`"123456789012345678"`): JavaScript numbers lose precision past 2^53.

See [Wiki selection](wiki-selection.md) for wiki-specific behaviour. Most of these values can also be changed from the [Server panel overview](panel/).
