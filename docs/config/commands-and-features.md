# Commands and features

Commands are registered per server, not globally. A command, wiki preset or speedrun preset disabled for a server is not registered there. The global registration only holds DM/private-channel copies. Registration refreshes when the panel changes commands, wiki presets or speedrun presets, and when the bot joins a server.

`COMMANDS` and `FEATURES` in `config.js` set the deployment defaults; each server can override them with `/panel`.

## Slash commands

| Command                                             | What it does                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------ |
| [`/speedrun`](panel/#speedrun-configuration)        | Speedrun helpers and presets.                                            |
| [`/contribs`](../configuration/panel/contribution-leaderboards.md)   | Contribution scores for a wiki.                                          |
| [`/wiki`](wiki-selection.md)                                 | Wiki page lookup.                                                        |
| [`/game`](../configuration/panel/embedding/roblox-game-embedding.md) | Roblox game card, with shortcut autocomplete and Roblox search fallback. |
| [`/parse`](wiki-selection.md)                                | Parses wiki text.                                                        |
| [`/user`](../configuration/panel/embedding/user-embedding.md)                     | User profile lookup.                                                     |
| [`/random`](wiki-selection.md)                               | Random wiki page.                                                        |
| [`/cosmetic`](../configuration/panel/cosmetic.md)   | Registered only in `COSMETIC.guildId`.                                   |
| [`/admin`](panel/config-transfer.md)                | Administrative helpers.                                                  |
| [`/upload`](../configuration/panel/upload.md)       | Registered only in `UPLOAD.guildId`.                                     |

`/panel` and `/setup` open the server panel described in [Server panel overview](panel/).

## Background features

| Feature                                                                            | Default | Purpose                                      |
| ---------------------------------------------------------------------------------- | ------- | -------------------------------------------- |
| [`inlineText`](wiki-selection.md)                                                           | on      | Parses inline wiki syntax in messages.       |
| `voiceMessages`                                                                    | on      | Sends audio files as Discord voice messages. |
| [`robloxGame`](../configuration/panel/embedding/roblox-game-embedding.md)                           | off     | Enables `/game` and `[[game:...]]`.          |
| [`visitTracker`](../configuration/panel/trackers/visit-tracker.md)                          | off     | Roblox visit/update tracking.                |
| [`eventTracker`](../configuration/panel/trackers/event-tracker.md)                          | off     | Roblox experience events.                    |
| [`discordEvents`](../configuration/panel/trackers/event-tracker.md#creating-discord-events) | off     | Discord scheduled events.                    |
| [`deletionWatch`](../configuration/panel/watchers/deletion-watcher.md)                      | off     | Deletion-candidate watcher.                  |
| [`talkWatch`](../configuration/panel/watchers/talk-watcher.md)                              | off     | Talk-page watcher.                           |
| [`uploads`](../configuration/panel/upload.md)                                      | off     | Wiki file uploads.                           |
| [`contributionScores`](../configuration/panel/contribution-leaderboards.md)                         | off     | Contribution score leaderboard.              |
| [`twitterWatch`](../configuration/panel/watchers/twitter-watcher.md)                        | off     | Twitter/X watcher.                           |

## Inline syntax

* `[[Page]]`, `[[User:Name]]`, `[[File:Song.mp3]]` - see [Wiki selection](wiki-selection.md).
* `[[game:...]]` - see [Game shortcuts](../configuration/panel/embedding/roblox-game-embedding.md).
* `{{Template}}`, `{{:Page}}`, `{{Help:Name}}` - see [Wiki selection](wiki-selection.md).
* Interwiki prefixes, for example `[[wikipedia:Chicken]]` - see [Wiki selection](wiki-selection.md).

Audio files are converted to opus with ffmpeg. When ffmpeg is unavailable, or voice messages are disabled, the usual file card is posted instead.
