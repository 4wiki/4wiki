# Commands and features

Commands are registered per server, not globally. A command, wiki preset or
speedrun preset disabled for a server is not registered there. The global
registration only holds DM/private-channel copies. Registration refreshes when
the panel changes commands, wiki presets or speedrun presets, and when the bot
joins a server.

`COMMANDS` and `FEATURES` in `config.js` set the deployment defaults; each
server can override them with `/panel`.

## Slash commands

| Command | What it does |
| --- | --- |
| [`/speedrun`](panel/README.md#speedrun-configuration) | Speedrun helpers and presets. |
| [`/contribs`](panel/contribs.md) | Contribution scores for a wiki. |
| [`/wiki`](wikis-and-shortcuts.md) | Wiki page lookup. |
| [`/game`](panel/game-shortcuts.md) | Roblox game card, with shortcut autocomplete and Roblox search fallback. |
| [`/parse`](wikis-and-shortcuts.md) | Parses wiki text. |
| [`/user`](panel/user-lookup.md) | User profile lookup. |
| [`/random`](wikis-and-shortcuts.md) | Random wiki page. |
| [`/cosmetic`](panel/cosmetic.md) | Registered only in `COSMETIC.guildId`. |
| [`/admin`](panel/config-transfer.md) | Administrative helpers. |
| [`/upload`](panel/upload.md) | Registered only in `UPLOAD.guildId`. |

`/panel` and `/setup` open the server panel described in
[Server panel overview](panel/).

## Background features

| Feature | Default | Purpose |
| --- | --- | --- |
| [`inlineText`](wikis-and-shortcuts.md) | on | Parses inline wiki syntax in messages. |
| `voiceMessages` | on | Sends audio files as Discord voice messages. |
| [`robloxGame`](panel/game-shortcuts.md) | off | Enables `/game` and `[[game:...]]`. |
| [`visitTracker`](panel/trackers-and-watchers.md#visit-tracker) | off | Roblox visit/update tracking. |
| [`eventTracker`](panel/trackers-and-watchers.md#event-tracker) | off | Roblox experience events. |
| [`discordEvents`](panel/trackers-and-watchers.md#event-tracker) | off | Discord scheduled events. |
| [`deletionWatch`](panel/trackers-and-watchers.md#deletion-watcher) | off | Deletion-candidate watcher. |
| [`talkWatch`](panel/trackers-and-watchers.md#talk-watcher) | off | Talk-page watcher. |
| [`uploads`](panel/upload.md) | off | Wiki file uploads. |
| [`contributionScores`](panel/contribs.md) | off | Contribution score leaderboard. |
| [`twitterWatch`](panel/trackers-and-watchers.md#twitter-watcher) | off | Twitter/X watcher. |

## Inline syntax

* `[[Page]]`, `[[User:Name]]`, `[[File:Song.mp3]]` - see
  [Wikis and shortcuts](wikis-and-shortcuts.md).
* `[[game:...]]` - see [Game shortcuts](panel/game-shortcuts.md).
* `{{Template}}`, `{{:Page}}`, `{{Help:Name}}` - see
  [Wikis and shortcuts](wikis-and-shortcuts.md).
* Interwiki prefixes, for example `[[wikipedia:Chicken]]` - see
  [Wikis and shortcuts](wikis-and-shortcuts.md).

Audio files are converted to opus with ffmpeg. When ffmpeg is unavailable, or
voice messages are disabled, the usual file card is posted instead.
