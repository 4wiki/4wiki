# Configuration

`config.js` is deprecated: each server is configured with `/panel`. The file is
kept only for deployment-level defaults. A server that has never been set up
only sees `/panel` until it saves its first setting (for example by enabling a
wiki).

Copy `config_example.js` to `config.js` to start from the example. Settings are
merged in this order, highest first:

1. values saved with `/panel`
2. `editMe[serverId]`
3. `editMe.default`
4. global settings in `config.js`

## Main settings

| Setting | Description |
| --- | --- |
| `BOT_NAME` | Optional display name. The bot's Discord name is used when empty. |
| `WIKIS` | Supported wikis: name, MediaWiki API endpoint, article URL, message prefix, optional emoji and `default: true`. |
| `WIKI_MAP` | Discord channel or category IDs mapped to wiki keys. |
| `COMMANDS` | Enables or disables slash commands globally. |
| `FEATURES` | Defaults for background features such as `inlineText`, `voiceMessages`, `robloxGame`, `visitTracker`, `eventTracker`, `discordEvents`, `deletionWatch`, `talkWatch` and `uploads`. |
| `GAME_SHORTCUTS` | Named shortcuts for `/game` and `[[game:...]]`, mapping a name to a Roblox place ID or game link. |
| `ADMIN_USER_IDS` | Users allowed to use `/panel` without the **Manage Server** permission. |
| `editMe` | Per-server configuration keyed by server ID; `default` applies everywhere. |
| `UPLOAD` | `/upload` settings: guild, approval expiry, size limits and MediaWiki session reuse. |
| `COSMETIC` | `/cosmetic` settings: guild. |
| `TRACKER` | Roblox visit/update tracker: guild, role, channel distribution, frequency and batching. |
| `EVENT_TRACKER` | Roblox experience-event tracker: visibility, look-ahead, grace period and fetch settings. |
| `DELETION_CHANNEL_ID`, `DELETION_WIKI`, `DELETION_CATEGORY` | Deletion-candidate watcher. |
| `TALK_CHANNEL_ID`, `TALK_WIKI` | Talk-page watcher. |
| `INLINE_TEXT` | Enables inline wiki syntax in messages. |
| `EMOJIS` | Optional feature emojis for speedrun buttons and contribution scores. |
| `WEB_SERVER` | Starts the status web server when `true`. |
| `PAGE_CACHE_MS` | Page cache lifetime, 30 minutes by default. |
| `NOT_FOUND_DELETE_MS` | How long "not found" messages stay visible, 5 seconds by default. |

See [Wikis and shortcuts](wikis-and-shortcuts.md) for wiki-specific behaviour.
Most of these values can also be changed from the
[Server panel overview](server-panel-overview/README.md).
