<p align="center">
  <img src="https://files.catbox.moe/bbp2yn.png" width="500" alt="banner">
</p>

<h3 align="center">the Discord bot 4 cool wikis</h3>

<p align="center">
  <a href="https://discord.com/oauth2/authorize?client_id=1472272697798037524">Add to server</a>
</p>

## Setup

### Requirements

- Node.js 22.13.0 or newer
- FFmpeg and ffprobe on the PATH (or pointed at with `FFMPEG_PATH` / `FFPROBE_PATH`) so audio files can be sent as Discord voice messages
- A Discord application and bot token from the [Discord Developer Portal](https://discord.com/developers/applications)

### Installation

1. Clone the repository and enter its directory:

   ```bash
   git clone https://github.com/4wiki/4wiki.git
   cd 4wiki
   ```

2. Install the dependencies:

   ```bash
   npm install
   ```

3. Create your environment file from the example:

   ```bash
   cp .env.example .env
   ```

4. Open `.env` and replace `your_discord_token_here` with the bot token from the Discord Developer Portal. If `WEB_SERVER` is enabled, the web server uses port `3000` by default; set `PORT` to a different value if needed.

5. Start the bot:

   ```bash
   npm start
   ```

## Configuration

`config.js` is deprecated: each server is configured with `/panel`. The file is kept only for deployment-level defaults. A server that has never been set up only sees `/panel` until it saves its first setting (for example by enabling a wiki).

| Setting | Description |
| --- | --- |
| `BOT_NAME` | Optional display name. If empty or omitted, the bot’s Discord name is used. |
| `WIKIS` | Defines the supported wikis. Each entry contains the wiki name, MediaWiki API endpoint, article URL, message prefix, optional emoji, and optionally `default: true`. |
| `WIKI_MAP` | Optional map of Discord channel or category IDs to wiki keys. Without a channel/category match, the wiki marked `default: true` is used. If none is marked, the first wiki is used. A server can replace its map with the **Wiki configuration** editor in `/panel`. |
| `COMMANDS` | Enables or disables slash commands globally. Set a command to `false` to prevent registration. Available commands are `speedrun`, `contribs`, `wiki`, `game`, `parse`, `user`, `random`, `cosmetic`, `admin`, and `upload`. `/upload` is registered only in `UPLOAD.guildId` and `/cosmetic` only in `COSMETIC.guildId`. |
| `FEATURES` | Defaults for background features: `inlineText`, `voiceMessages`, `robloxGame`, `visitTracker`, `eventTracker`, `discordEvents`, `deletionWatch`, `talkWatch`, and `uploads`. Servers override them with `editMe` or `/panel`. The Roblox trackers default to `false`; voice messages default to `true`. |
| `GAME_SHORTCUTS` | Named shortcuts for `/game` and `[[game:...]]`, mapping a name to a Roblox place ID or game link (e.g. `{ "crossroads": 1818 }`). Add entries to grow the list; servers can override it with **Game shortcuts** in `/panel`. |
| `ADMIN_USER_IDS` | User IDs allowed to use `/panel` even without the **Manage Server** permission. |
| `editMe` | Per-server configuration keyed by server ID (`default` applies everywhere): `name`, `pfp`, `bio`, `banner`, `defaultWiki`, `wikis`, `commands`, `features`, `speedrunGames`, `gameShortcuts`, `trackerRoleId`. Anything saved with `/panel` overrides it. |
| `UPLOAD` | Configures `/upload` (`guildId`, approval expiry, per-file and total size limits, MediaWiki session reuse). |
| `COSMETIC` | Configures `/cosmetic` (`guildId`). |
| `TRACKER` | Configures the Roblox visit/update tracker: `guildId`, `roleId`, `distribution` (Discord channel → Roblox universe IDs; entries may set `ping: false` or their own `frequency`), `frequency`, `updateBatchWindowMs`, `updateMaxBatchAgeMs`, `updatePingAfterMs`, `intervalMs`. |
| `EVENT_TRACKER` | Configures the Roblox experience-event tracker: `enabled`, `visibility`, `lookaheadDays`, `pastEventGraceDays`, `intervalMs`, `maxPages`, `fetchRetryAttempts`, `requestStaggerMs`. |
| `DELETION_CHANNEL_ID` | Channel the deletion-candidate watcher posts to. Empty disables it. |
| `DELETION_CHECK_INTERVAL_MS` | How often the deletion watcher checks. |
| `DELETION_WIKI` | Wiki key the deletion watcher reads. |
| `DELETION_CATEGORY` | Category the deletion watcher reads. Defaults to `Category:Candidates_for_deletion`. |
| `TALK_CHANNEL_ID` | Channel the talk-page watcher posts to. Empty disables it. |
| `TALK_CHECK_INTERVAL_MS` | How often the talk-page watcher checks. |
| `TALK_WIKI` | Wiki key the talk-page watcher reads. |
| `INLINE_TEXT` | Enables parsing inline wiki syntax such as `[[Page]]` and `{{Template}}`. Set it to `false` to disable those message triggers while keeping slash commands available. |
| `EMOJIS` | Optional feature emojis: `speedrun` is used on speedrun buttons and `contribs` is used in contribution score leaderboards. Leave either value empty or unset to omit that emoji. |
| `WEB_SERVER` | Starts the small status web server when `true`. Set it to `false` to disable the server; `PORT` is then not required. |
| `PAGE_CACHE_MS` | Controls how long page lookups stay cached in memory. The default is 30 minutes. |
| `NOT_FOUND_DELETE_MS` | Controls how long "not found" messages stay visible before being deleted. This applies to both single and multiple page links. The default is 5 seconds. |

Messages can also use interwiki links configured by the channel’s wiki, such as `[[wikipedia:Chicken]]` or `[[commons:Main page]]`. The bot reads the source wiki’s MediaWiki interwiki map, verifies that the destination page exists through its API, and then creates the usual extract embed with a link to the destination wiki. Prefixes configured in `config.js` take precedence over interwiki prefixes.

`{{Name}}` expands to the page `Template:Name`, like a template transclusion. `{{:Name}}` embeds the main-namespace page `Name`, and `{{:Help:Name}}` embeds `Help:Name`. `{{Help:Name}}` also embeds `Help:Name`. Likewise, `[[User:Name]]` shows the user’s profile, while `[[User:Name/subpage]]` embeds the user subpage.

`[[File:Song.mp3]]` sends audio files (mp3, wav, ogg, and other audio types) as a Discord voice message, the playable waveform player, and posts the file button in a separate message, since a voice message cannot carry components. A message link gets the voice message first and the button after it; a slash command replies with the button first, then sends the voice message. The audio is converted to opus with ffmpeg; when that is unavailable, or the **Voice messages** feature is turned off in `/panel`, the usual file card is posted instead.

`[[game:263761432]]` or `[[game:https://www.roblox.com/games/263761432/Horrific-Housing]]` posts the same Roblox game card as `/game`. Named shortcuts can be configured in `GAME_SHORTCUTS` (config.js) or with **Game shortcuts** in `/panel`, so `[[game:crossroads]]` and `/game crossroads` stand in for the shortcut’s place ID. A name that is not a shortcut is searched on Roblox, and the first game result is shown: `[[game:doors]]` and `/game doors` find the game by its title. The `/game` autocomplete lists the shortcuts, and falls back to Roblox search results when nothing matches what was typed. While the `robloxGame` feature is on, `[[game:...]]` takes precedence over a wiki page embed of the same name. The feature turns both the command and the inline syntax off.

When adding a wiki, add its configuration to `WIKIS` and update `WIKI_MAP` or the relevant status messages as needed. Discord channel, category, and emoji IDs can be copied using Discord’s Developer Mode. Emoji values are optional; unset values are omitted from buttons and contribution score lists.

## Per-server configuration (`/panel`)

`/panel` opens an ephemeral Components V2 panel for the server (the same panel is also available as `/setup`). It can be used by members with the **Manage Server** permission and by the user IDs listed in `ADMIN_USER_IDS`.

The panel shows the server’s current nickname, bio, profile picture, banner, enabled wikis, default wiki, command toggles, feature toggles and speedrun presets, with dedicated buttons to edit each one:

- **Profile** — one modal for nickname, bio, profile picture and banner (images use the File Upload component). The values are written to the bot’s per-server profile with `guild.members.editMe()`, so they only affect that server. Empty nickname/bio removes them; uploaded images replace the current ones.
- **Commands** — checkbox group with one checkbox per command.
- **Customise features** — checkbox group with one checkbox per background feature (`inlineText`, `voiceMessages`, `robloxGame`, `visitTracker`, `eventTracker`, `discordEvents`, `deletionWatch`, `talkWatch`, `uploads`).
- **Speedrun presets** — checkbox group for `CONECORP` and `untitled tag game`.
- **Watcher** — the deletion-watcher channel, wiki, category and ping role, the talk-watcher channel and the intervals. The deletion watcher runs in every server that enables it; `config.js` values are the defaults for the primary (upload) server.
- **Upload** — upload limits and expiry (`UPLOAD` equivalent), shown in the upload server.
- **Tracker** — Roblox visit/update tracker: multi-channel and ping-role selects, milestone interval, ping-after and batch window.
- **Event tracker** — visibility radio group, grace period, ping role, a multi-channel select and an advanced layout for interval, look-ahead, distribution, Discord events, and max pages. Retry attempts and request staggering remain operator-owned deployment settings.
- **Wiki configuration** — one modal combining: the default wiki select, the multiline wiki map (`ID: wiki-key,` per line, quotes/commas optional), adding one or more wikis as JSON (indented fragments and unquoted keys accepted; `prefix`/`emoji` optional), and a comma-separated list of wiki keys to remove. Invalid syntax or unknown wiki keys are rejected with an ephemeral error. To make a newly added wiki the default, save it first, reopen the editor, then select it as the default wiki.
- **Game shortcuts** — one JSON field mapping shortcut names to Roblox place IDs or game links (for example `{ "crossroads": 1818 }`). `/game` autocompletes the names, and `[[game:name]]` works inline too. Shown while the `robloxGame` feature is enabled.

Server-locked features only show their buttons and checkbox options in the server where they can run: upload and the talk-page watcher in `UPLOAD.guildId`, Discord scheduled events in `TRACKER.guildId`, and `/cosmetic` plus the untitled tag game preset in `COSMETIC.guildId`. The deletion watcher, visit tracker, and event tracker are configurable per server.

Every panel action is acknowledged immediately, so Discord never shows “Bot didn’t respond in time” while a save, profile update or command re-registration is running.

Settings are stored in `data/server-config.json` (gitignored). Precedence is: values saved with `/panel` → `editMe[serverId]` → `editMe.default` → global settings in `config.js`.

Writes are atomic (temp file + rename), so a crash can’t leave a half-written file. On startup and every 12 hours (`CONFIG_BACKUP.intervalMs`) the file is copied into `data/backups/`, keeping the newest `CONFIG_BACKUP.retention` copies (30 by default). If `data/server-config.json` is missing or corrupt, the newest readable backup is restored automatically. If a save fails, `/panel` replies with an ephemeral error asking you to try again later instead of silently dropping the change. When the bot is removed from a server, that server's settings are archived to `data/archive/` and restored automatically if the bot is added back.

### Setting up a new server

A newly added server is not set up yet: only `/panel` is registered there. Run `/panel`, pick and save a default wiki in **Wiki configuration** (or add a custom wiki there), then save; built-in wikis are already enabled when no wiki list has been saved. Setup registers only the commands that are enabled — enable the others you want in the **Commands** modal.

### Exporting and importing

- **Export config** shows a `WGC1.…` code that embeds a snapshot of the server’s current configuration. The code is self-contained, so it never changes even after the server’s settings are changed later.
- **Import config** opens a modal for such a code and applies it to the current server. Damaged, incomplete or unsupported codes are rejected with an ephemeral error, and the import is sanitized to known settings with valid types. Codes can be shared between servers and deployments.

Commands are registered per server rather than globally: a command, wiki preset or speedrun preset that is disabled for a server is simply not registered there. The global registration only holds DM/private-channel copies. Registration is refreshed when the panel changes commands, wiki presets or speedrun presets, and when the bot joins a new server.

Server-exclusive features stay exclusive even when a server enables them: `/upload` and the talk-page watcher run only in `UPLOAD.guildId` (`1018420500839530536`), `/cosmetic` only in `COSMETIC.guildId` (`996487363624710356`), and Discord scheduled events only in `TRACKER.guildId`. The Roblox `visitTracker`, `eventTracker` and `deletionWatch` are configurable per server but default to `false`.

## Web server and Instatus

`bot/server.js` starts a small web server so Instatus can check whether the bot is active. It listens on `0.0.0.0` and uses the `PORT` value from `.env` (or port `3000` when it is unset). Set `WEB_SERVER` to `false` to skip starting it; in that case, `PORT` is not required.
