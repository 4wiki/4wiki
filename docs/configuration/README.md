# Configuration

`config.js` is deprecated: each server is configured with `/panel`. The file is kept only for deployment-level defaults. A server that has never been set up only sees `/panel` until it saves its first setting (for example by enabling a wiki).

Copy `config_example.js` to `config.js` to start from the example. Settings are merged in this order, highest first:

1. values saved with `/panel`
2. `editMe[serverId]`
3. `editMe.default`
4. global settings in `config.js`

## Main settings

| Setting                                                     | Description                                                                                                                                                                        |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOT_NAME`                                                  | Optional display name. The bot's Discord name is used when empty.                                                                                                                  |
| `WIKIS`                                                     | Supported wikis: name, MediaWiki API endpoint, article URL, message prefix, optional emoji and `default: true`.                                                                    |
| `WIKI_MAP`                                                  | Discord channel or category IDs mapped to wiki keys.                                                                                                                               |
| `COMMANDS`                                                  | Enables or disables slash commands globally.                                                                                                                                       |
| `FEATURES`                                                  | Defaults for background features such as `inlineText`, `voiceMessages`, `robloxGame`, `visitTracker`, `eventTracker`, `discordEvents`, `deletionWatch`, `talkWatch` and `uploads`. |
| `GAME_SHORTCUTS`                                            | Named shortcuts for `/game` and `[[game:...]]`, mapping a name to a Roblox place ID or game link.                                                                                  |
| `ADMIN_USER_IDS`                                            | Users allowed to use `/panel` without the **Manage Server** permission.                                                                                                            |
| `editMe`                                                    | Per-server configuration keyed by server ID; `default` applies everywhere.                                                                                                         |
| `UPLOAD`                                                    | `/upload` settings: guild, approval expiry, size limits and MediaWiki session reuse.                                                                                               |
| `COSMETIC`                                                  | `/cosmetic` settings: guild.                                                                                                                                                       |
| `TRACKER`                                                   | Roblox visit/update tracker: guild, role, channel distribution, frequency and batching.                                                                                            |
| `EVENT_TRACKER`                                             | Roblox experience-event tracker: visibility, look-ahead, grace period and fetch settings.                                                                                          |
| `DELETION_CHANNEL_ID`, `DELETION_WIKI`, `DELETION_CATEGORY` | Deletion-candidate watcher.                                                                                                                                                        |
| `TALK_CHANNEL_ID`, `TALK_WIKI`                              | Talk-page watcher.                                                                                                                                                                 |
| `INLINE_TEXT`                                               | Enables inline wiki syntax in messages.                                                                                                                                            |
| `EMOJIS`                                                    | Optional feature emojis for speedrun buttons and contribution scores.                                                                                                              |
| `WEB_SERVER`                                                | Starts the status web server when `true`.                                                                                                                                          |
| `PAGE_CACHE_MS`                                             | Page cache lifetime, 30 minutes by default.                                                                                                                                        |
| `NOT_FOUND_DELETE_MS`                                       | How long "not found" messages stay visible, 5 seconds by default.                                                                                                                  |

## Examples

### Add a wiki and map channels to it

```js
const WIKIS = {
    "wikipedia-en": {
        name: "English Wikipedia",
        baseUrl: "https://en.wikipedia.org",
        apiEndpoint: "https://en.wikipedia.org/w/api.php",
        articlePath: "https://en.wikipedia.org/wiki/",
        prefix: "wikipedia",
        default: true
    },
    "example-wiki": {
        name: "Example Wiki",
        baseUrl: "https://wiki.example.com",
        apiEndpoint: "https://wiki.example.com/w/api.php",
        articlePath: "https://wiki.example.com/wiki/",
        prefix: "example",
        emoji: "123456789012345678"
    }
};

const WIKI_MAP = {
    "123456789012345678": "example-wiki", // a channel ID
    "987654321098765432": "wikipedia-en"  // a category ID
};
```

`emoji` is optional, and `default: true` marks the fallback wiki when a channel has no mapping.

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

See [Wikis and shortcuts](wikis-and-shortcuts.md) for wiki-specific behaviour. Most of these values can also be changed from the [Server panel overview](panel/).
