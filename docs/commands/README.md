# Commands and features

Commands are registered per server, not globally. A command, wiki preset or speedrun preset disabled for a server is not registered there. The global registration only holds DM/private-channel copies. Registration refreshes when the panel changes commands, wiki presets or speedrun presets, and when the bot joins a server.

## Slash commands

`COMMANDS` in `config.js` enables or disables them globally.

| Command     | What it does                                                             |
| ----------- | ------------------------------------------------------------------------ |
| `/speedrun` | Speedrun helpers and presets.                                            |
| `/contribs` | Contribution scores for a wiki.                                          |
| `/wiki`     | Wiki page lookup.                                                        |
| `/game`     | Roblox game card, with shortcut autocomplete and Roblox search fallback. |
| `/parse`    | Parses wiki text.                                                        |
| `/user`     | User profile lookup.                                                     |
| `/random`   | Random wiki page.                                                        |
| `/cosmetic` | Registered only in `COSMETIC.guildId`.                                   |
| `/admin`    | Administrative helpers.                                                  |
| `/upload`   | Registered only in `UPLOAD.guildId`.                                     |

`/panel` and `/setup` open the server panel described in [Server panel overview](../configuration/panel/).

## Background features

`FEATURES` sets the defaults; servers override them with `editMe` or `/panel`.

| Feature         | Default | Purpose                                      |
| --------------- | ------- | -------------------------------------------- |
| `inlineText`    | on      | Parses inline wiki syntax in messages.       |
| `voiceMessages` | on      | Sends audio files as Discord voice messages. |
| `robloxGame`    | off     | Enables `/game` and `[[game:...]]`.          |
| `visitTracker`  | off     | Roblox visit/update tracking.                |
| `eventTracker`  | off     | Roblox experience events.                    |
| `discordEvents` | off     | Discord scheduled events.                    |
| `deletionWatch` | off     | Deletion-candidate watcher.                  |
| `talkWatch`     | off     | Talk-page watcher.                           |
| `uploads`       | off     | Wiki file uploads.                           |

## Inline syntax

* `[[Page]]`, `[[User:Name]]`, `[[File:Song.mp3]]`, `[[game:...]]`
* `{{Template}}`, `{{:Page}}`, `{{Help:Name}}`
* Interwiki prefixes, for example `[[wikipedia:Chicken]]`

Audio files are converted to opus with ffmpeg. When ffmpeg is unavailable, or voice messages are disabled, the usual file card is posted instead.
