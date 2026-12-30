# Server panel

`/panel` (also available as `/setup`) is where a server configures the bot. It opens an ephemeral panel with a button or select for every setting, and each one opens a modal form. Changes apply to that server only and are saved to `data/server-config.json`.

## Setting up a new server

A server that has never saved a setting only has `/panel`. Open **Wiki configuration**, choose a default wiki (or add a custom wiki), and save. Built-in wikis are enabled until the server saves its own wiki list. Then open **Commands** and **Customise features** to enable the commands and background features the server needs. The panel registers commands for each server; a disabled command is not registered there.

## Who can open it

The command works in servers only. It needs either:

* the **Manage Server** permission, or
* a user ID listed in `ADMIN_USER_IDS`.

Other members cannot open or submit the panel.

## How the panel is laid out

| Control                                                        | What it opens                                                                                                                                                                                                                 |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [**Profile**](./#profile)                                      | Nickname, bio, profile picture and banner for the bot in this server.                                                                                                                                                         |
| **Wiki configuration**                                         | Default wiki, channel map, wiki catalogue and wiki removal.                                                                                                                                                                   |
| [**Customise features**](./#features)                          | Background feature toggles.                                                                                                                                                                                                   |
| [**Commands**](./#commands)                                    | Slash command toggles.                                                                                                                                                                                                        |
| [**More features bundled here...**](./#more-settings)          | Speedrun, Cosmetic, Game shortcuts, Visit tracker, Update tracker, Event tracker, Contribs, Upload, Talk watcher, Deletion watcher and Twitter watcher. Each entry only appears when that command or feature is enabled here. |
| [**Miscellaneous bot settings...**](./#more-settings)          | Permissions, User lookup, Appearance and Heatmaps.                                                                                                                                                                           |
| [**Reset to config.js**](config-transfer.md#reset-to-configjs) | Deletes this server's saved settings after a confirmation.                                                                                                                                                                    |
| [**Import config**](config-transfer.md#import-config)          | Applies a `WGC1.…` configuration code.                                                                                                                                                                                        |
| [**Export config**](config-transfer.md#export-config)          | Produces a `WGC1.…` configuration code.                                                                                                                                                                                       |

The headings above the panel buttons show the current state: nickname and bio, default and enabled wikis plus how many channels are mapped, enabled features and enabled commands.

## Forms, saving and expiry

* A modal belongs to the server it was opened in and expires after **15 minutes**. An old form is rejected with "This form is out of date or belongs to another server. Please reopen it from /panel."
* Saving returns you to the panel with a note under the heading, for example `Saved 2 wikis.` or `Wiki map saved.`
* If nothing changed, the panel usually says so instead of writing a new value.
* Some changes re-register the server's slash commands immediately.

## Profile

The **Profile** modal changes how the bot looks in this server.

| Field                      | Type             | What to put in it                                                                            | Example                           |
| -------------------------- | ---------------- | -------------------------------------------------------------------------------------------- | --------------------------------- |
| **Nickname**               | text             | The bot's nickname here. Leave it empty to remove it.                                        | `DOORS Wiki Helper`               |
| **Bio**                    | text (multiline) | Short text shown in the panel and applied to the bot's profile. Leave it empty to remove it. | `Editing help for the DOORS Wiki` |
| **Remove profile picture** | checkbox         | Check to clear the saved picture.                                                            |                                   |
| **Profile picture**        | file upload      | Optional image upload. A new file replaces the current picture.                              |                                   |
| **Banner**                 | file upload      | Optional image upload. A new file replaces the current banner.                               |                                   |

Changing the nickname needs the **Change Nickname** permission; if Discord rejects the update, check **Manage Nicknames** too. An empty nickname or bio removes that value, and uploaded images replace the old ones.

## Commands

The **Commands** modal lists every command available in this server as a checkbox. Checked commands are registered; unchecked ones are not.

* `/panel` and `/setup` are always available and are not toggles.
* `/game` is controlled by the **Roblox games** feature, not here.
* `/upload` is only listed while **Uploads** is enabled, and only in the upload server.
* `/contribs` is only listed while **Contribution score leaderboard** is enabled.
* Server-locked commands only appear in the server where they can run.
* `/speedrun` stays listed even when disabled so it can be enabled again.

Saving the modal re-registers the server's commands. A disabled command is really absent from the server, not just hidden.

## Features

The **Customise features** modal has one checkbox per background feature. Long lists continue in "Enabled features (more)" groups.

| Feature                                   | What it enables                                                | `config.js` default |
| ----------------------------------------- | -------------------------------------------------------------- | ------------------- |
| Inline text                               | Replies to `[[Page]]` and `{{Template}}` messages.             | on                  |
| Voice messages                            | Sends audio files as voice messages instead of file cards.     | on                  |
| Roblox games                              | `/game` and `[[game:...]]` game cards.                         | off                 |
| Visit tracker                             | Roblox visit milestone posts.                                  | off                 |
| Update tracker                            | Roblox game update announcements.                              | off                 |
| Event tracker                             | Roblox experience events.                                      | off                 |
| Create Discord events for new game events | Mirrors Roblox events as Discord scheduled events.             | off                 |
| Contribution score leaderboard            | `/contribs`. Requires the wiki's ContributionScores extension. | off                 |
| [Heatmaps](../utilities/contribution-heatmaps) | `/heatmap` and `[[heatmap:Username]]` contribution heatmaps. | on                  |
| Deletion watcher                          | Posts new pages in the deletion category.                      | off                 |
| Talk page watcher                         | Mirrors new talk page topics.                                  | off                 |
| Twitter watcher                           | Forwards Twitter/X posts to Discord channels.                  | off                 |
| Uploads                                   | `/upload`.                                                     | off                 |

A server's saved values override these defaults. Toggling features also re-registers commands, and `/upload` only exists while **Uploads** is on and only in the upload server.

## Saved settings and recovery

Settings are stored in the gitignored `data/server-config.json`. The precedence is: values saved with `/panel`, `editMe[serverId]`, `editMe.default`, then global settings in `config.js`. Writes use a temporary file followed by a rename so a crash cannot leave a partial settings file.

The bot backs up the settings file at startup and every 12 hours. It keeps the newest `CONFIG_BACKUP.retention` copies (30 by default), restores the newest readable backup if the current file is missing or corrupt, and archives a server's settings when the bot leaves that server. The archive is restored if the bot rejoins. If a save fails, the panel reports an ephemeral error instead of silently discarding the change. See [Deployment](../../dev/deployment.md) for the runtime data locations.

## Speedrun configuration

Open it from **More features bundled here...** while `/speedrun` is enabled.

| Field                        | Type                         | What to put in it                                                                                       |
| ---------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Games shown in /speedrun** | multiselect (checkbox group) | Check `sb64`, `sr`, `abj`, `utg` and/or `ufg`. Only checked games get subcommands.                      |
| **Button emoji ID**          | text (emoji ID)              | A custom emoji mention such as `<:timer:123456789012345678>` or its numeric ID. Empty uses the default. |

## More settings

These editors live in the two selects at the bottom of the panel and in the utility row. They are available whenever the matching command or feature is enabled.

### Utilities

Open the feature editors from **More features bundled here...**, and the configuration actions from the utility row.

| Page                                                                        | Entry            | Covers                                            |
| --------------------------------------------------------------------------- | ---------------- | ------------------------------------------------- |
| [Visit tracker](../utilities/trackers/visit-tracker "relative-link")        | Visit tracker    | Roblox visit milestones per channel.              |
| [Update tracker](../utilities/trackers/update-tracker "relative-link")      | Update tracker   | Roblox update announcements.                      |
| [Event tracker](../utilities/trackers/event-tracker "relative-link")        | Event tracker    | Roblox experience events and Discord events.      |
| [Talk watcher](../utilities/watchers/talk-watcher "relative-link")          | Talk watcher     | New talk-page topics.                             |
| [Deletion watcher](../utilities/watchers/deletion-watcher "relative-link")  | Deletion watcher | New deletion candidates.                          |
| [Twitter watcher](../utilities/watchers/twitter-watcher "relative-link")    | Twitter watcher  | Twitter/X posts relayed to Discord.               |
| [Game shortcuts](../utilities/embedding/game-embedding "relative-link")     | Game shortcuts   | Named shortcuts for `/game` and `[[game:...]]`.   |
| [Upload](../utilities/upload "relative-link")                               | Upload           | Upload expiry, size limits and session reuse.     |
| [Contribution leaderboards](../utilities/edit-leaderboards "relative-link") | Contribs         | Emoji used by the contribution score leaderboard. |
| [Cosmetic](../utilities/cosmetic "relative-link")                           | Cosmetic         | Wiki used for outfit lookups.                     |

### Server panel

| Page                     | Buttons                                          | Covers                                             |
| ------------------------ | ------------------------------------------------ | -------------------------------------------------- |
| Export, import and reset | Export config, Import config, Reset to config.js | Moving settings between servers and starting over. |

### Miscellaneous settings

Open these from **Miscellaneous bot settings...**.

| Page                                                                    | Entry       | Covers                                     |
| ----------------------------------------------------------------------- | ----------- | ------------------------------------------ |
| [Interwiki](../utilities/interwiki "relative-link")                     | Permissions | Who can use interwiki links.               |
| [User embedding](../utilities/embedding/user-embedding "relative-link") | User lookup | Which MediaWiki groups appear on profiles. |
| Appearance                                                              | Appearance  | Accent color for the bot's cards.          |
| [Heatmaps](../utilities/contribution-heatmaps "relative-link")          | Heatmaps    | Contribution heatmap defaults and options. |

### Help

| Page                                                      | Covers                                           |
| --------------------------------------------------------- | ------------------------------------------------ |
| [Troubleshooting](../dev/troubleshooting "relative-link") | Common problems and what each panel error means. |

## Related pages
