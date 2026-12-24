# Commands and features

Commands are registered per server, not globally. A command, wiki preset or speedrun preset disabled for a server is not registered there. The global registration only holds DM/private-channel copies. Registration refreshes when the panel changes commands, wiki presets or speedrun presets, and when the bot joins a server.

`COMMANDS` and `FEATURES` in `config.js` set the deployment defaults; each server can override them with `/panel`.

## Slash commands

<table><thead><tr><th width="305">Command</th><th width="100" align="center">Default</th><th>What it does</th></tr></thead><tbody><tr><td><a href="panel/#speedrun-configuration"><code>/speedrun</code></a></td><td align="center"></td><td>Speedrun helpers and presets.</td></tr><tr><td><a href="../utilities/contribution-leaderboards.md"><code>/contribs</code></a></td><td align="center"></td><td>Contribution scores for a wiki.</td></tr><tr><td><a href="wiki-selection.md"><code>/wiki</code></a></td><td align="center">✓</td><td>Wiki page lookup.</td></tr><tr><td><a href="../utilities/embedding/roblox-game-embedding.md"><code>/game</code></a></td><td align="center"></td><td>Roblox game card, with shortcut autocomplete and Roblox search fallback.</td></tr><tr><td><a href="wiki-selection.md"><code>/parse</code></a></td><td align="center"></td><td>Parses wiki text.</td></tr><tr><td><a href="../utilities/embedding/user-embedding.md"><code>/user</code></a></td><td align="center"></td><td>User profile lookup.</td></tr><tr><td><a href="wiki-selection.md"><code>/random</code></a></td><td align="center"></td><td>Random wiki page.</td></tr><tr><td><a href="../utilities/cosmetic.md"><code>/cosmetic</code></a></td><td align="center"></td><td>Registered only in <code>COSMETIC.guildId</code>.</td></tr><tr><td><a href="panel/config-transfer.md"><code>/admin</code></a></td><td align="center"></td><td>Administrative helpers.</td></tr><tr><td><a href="../utilities/upload.md"><code>/upload</code></a></td><td align="center"></td><td>Registered only in <code>UPLOAD.guildId</code>.</td></tr></tbody></table>

`/panel` and `/setup` open the server panel described in [Server panel overview](panel/).

## Background features

<table><thead><tr><th>Feature</th><th width="99.800048828125" align="center" valign="middle">Default</th><th>Purpose</th></tr></thead><tbody><tr><td><a href="wiki-selection.md"><code>inlineText</code></a></td><td align="center" valign="middle">✓</td><td>Parses inline wiki syntax in messages.</td></tr><tr><td><code>voiceMessages</code></td><td align="center" valign="middle">✓</td><td>Sends audio files as Discord voice messages.</td></tr><tr><td><a href="../utilities/embedding/roblox-game-embedding.md"><code>robloxGame</code></a></td><td align="center" valign="middle"></td><td>Enables <code>/game</code> and <code>[[game:...]]</code>.</td></tr><tr><td><a href="../utilities/trackers/visit-tracker.md"><code>visitTracker</code></a></td><td align="center" valign="middle"></td><td>Roblox visit/update tracking.</td></tr><tr><td><a href="../utilities/trackers/event-tracker.md"><code>eventTracker</code></a></td><td align="center" valign="middle"></td><td>Roblox experience events.</td></tr><tr><td><a href="../utilities/trackers/event-tracker.md#creating-discord-events"><code>discordEvents</code></a></td><td align="center" valign="middle"></td><td>Discord scheduled events.</td></tr><tr><td><a href="../utilities/watchers/deletion-watcher.md"><code>deletionWatch</code></a></td><td align="center" valign="middle"></td><td>Deletion-candidate watcher.</td></tr><tr><td><a href="../utilities/watchers/talk-watcher.md"><code>talkWatch</code></a></td><td align="center" valign="middle"></td><td>Talk-page watcher.</td></tr><tr><td><a href="../utilities/upload.md"><code>uploads</code></a></td><td align="center" valign="middle"></td><td>Wiki file uploads.</td></tr><tr><td><a href="../utilities/contribution-leaderboards.md"><code>contributionScores</code></a></td><td align="center" valign="middle"></td><td>Contribution score leaderboard.</td></tr><tr><td><a href="../utilities/watchers/twitter-watcher.md"><code>twitterWatch</code></a></td><td align="center" valign="middle"></td><td>Twitter/X watcher.</td></tr></tbody></table>

## Inline syntax

* `[[Page]]`, `[[User:Name]]`, `[[File:Song.mp3]]` - see [Wiki selection](wiki-selection.md).
* `[[game:...]]` - see [Game shortcuts](../utilities/embedding/roblox-game-embedding.md).
* `{{Template}}`, `{{:Page}}`, `{{Help:Name}}` - see [Wiki selection](wiki-selection.md).
* Interwiki prefixes, for example `[[wikipedia:Chicken]]` - see [Wiki selection](wiki-selection.md).

Audio files are converted to opus with ffmpeg. When ffmpeg is unavailable, or voice messages are disabled, the usual file card is posted instead.
