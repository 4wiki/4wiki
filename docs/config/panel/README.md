# Server panel

`/panel` (also available as `/setup`) is where a server configures the bot. It opens an ephemeral panel with a button or select for every setting, and each one opens a modal form. Changes apply to that server only and are saved to `data/server-config.json`.

## Who can open it

The command works in servers only. It needs either:

* the **Manage Server** permission, or
* a user ID listed in `ADMIN_USER_IDS`.

Other members cannot open or submit the panel.

## How the panel is laid out

| Control                                                        | What it opens                                                                                                                                                                                                                 |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [**Profile**](./#profile)                                      | Nickname, bio, profile picture and banner for the bot in this server.                                                                                                                                                         |
| [**Wiki configuration**](../wiki-selection.md)                 | Default wiki, channel map, wiki catalogue and wiki removal.                                                                                                                                                                   |
| [**Customise features**](./#features)                          | Background feature toggles.                                                                                                                                                                                                   |
| [**Commands**](./#commands)                                    | Slash command toggles.                                                                                                                                                                                                        |
| [**More features bundled here...**](./#more-settings)          | Speedrun, Cosmetic, Game shortcuts, Visit tracker, Update tracker, Event tracker, Contribs, Upload, Talk watcher, Deletion watcher and Twitter watcher. Each entry only appears when that command or feature is enabled here. |
| [**Miscellaneous bot settings...**](./#more-settings)          | Permissions, User lookup and Appearance.                                                                                                                                                                                      |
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
| Deletion watcher                          | Posts new pages in the deletion category.                      | off                 |
| Talk page watcher                         | Mirrors new talk page topics.                                  | off                 |
| Twitter watcher                           | Forwards Twitter/X posts to Discord channels.                  | off                 |
| Uploads                                   | `/upload`.                                                     | off                 |

A server's saved values override these defaults. Toggling features also re-registers commands, and `/upload` only exists while **Uploads** is on.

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

| Page                                                                                | Entry            | Covers                                            |
| ----------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------- |
| [Visit tracker](../../configuration/panel/trackers/visit-tracker.md)                | Visit tracker    | Roblox visit milestones per channel.              |
| [Update tracker](../../configuration/panel/trackers/update-tracker.md)              | Update tracker   | Roblox update announcements.                      |
| [Event tracker](../../configuration/panel/trackers/event-tracker.md)                | Event tracker    | Roblox experience events and Discord events.      |
| [Talk watcher](../../configuration/panel/watchers/talk-watcher.md)                  | Talk watcher     | New talk-page topics.                             |
| [Deletion watcher](../../configuration/panel/watchers/deletion-watcher.md)          | Deletion watcher | New deletion candidates.                          |
| [Twitter watcher](../../configuration/panel/watchers/twitter-watcher.md)            | Twitter watcher  | Twitter/X posts relayed to Discord.               |
| [Game shortcuts](../../configuration/panel/embedding/roblox-game-embedding.md)      | Game shortcuts   | Named shortcuts for `/game` and `[[game:...]]`.   |
| [Upload](../../configuration/panel/upload.md)                                       | Upload           | Upload expiry, size limits and session reuse.     |
| [Contribution leaderboards](../../configuration/panel/contribution-leaderboards.md) | Contribs         | Emoji used by the contribution score leaderboard. |
| [Cosmetic](../../configuration/panel/cosmetic.md)                                   | Cosmetic         | Wiki used for outfit lookups.                     |

### Server panel

| Page                                           | Buttons                                          | Covers                                             |
| ---------------------------------------------- | ------------------------------------------------ | -------------------------------------------------- |
| [Export, import and reset](config-transfer.md) | Export config, Import config, Reset to config.js | Moving settings between servers and starting over. |

### Miscellaneous settings

Open these from **Miscellaneous bot settings...**.

| Page                                                                    | Entry       | Covers                                     |
| ----------------------------------------------------------------------- | ----------- | ------------------------------------------ |
| [Interwiki](../../configuration/panel/interwiki.md)                     | Permissions | Who can use interwiki links.               |
| [User embedding](../../configuration/panel/embedding/user-embedding.md) | User lookup | Which MediaWiki groups appear on profiles. |
| [Appearance](appearance.md)                                             | Appearance  | Accent color for the bot's cards.          |

### Help

| Page                                            | Covers                                           |
| ----------------------------------------------- | ------------------------------------------------ |
| [Troubleshooting](../../dev/troubleshooting.md) | Common problems and what each panel error means. |

## Related pages

* [Wiki selection](../wiki-selection.md) - wikis, the wiki map and defaults.
* [Visit tracker](../../configuration/panel/trackers/visit-tracker.md), [Update tracker](../../configuration/panel/trackers/update-tracker.md) and [Event tracker](../../configuration/panel/trackers/event-tracker.md) - Roblox trackers.
* [Talk watcher](../../configuration/panel/watchers/talk-watcher.md), [Deletion watcher](../../configuration/panel/watchers/deletion-watcher.md) and [Twitter watcher](../../configuration/panel/watchers/twitter-watcher.md) - wiki and social watchers.
