# Server panel

`/panel` (also available as `/setup`) opens an ephemeral Components V2 panel for
the current server. Members with the **Manage Server** permission and the user
IDs in `ADMIN_USER_IDS` can use it.

## Sections

- **Profile** - nickname, bio, profile picture and banner in one modal. Images
  use Discord's File Upload component and are applied with
  `guild.members.editMe()`, so they only affect that server.
- **Commands** - one checkbox per command.
- **Customise features** - one checkbox per background feature (`inlineText`,
  `voiceMessages`, `robloxGame`, `visitTracker`, `eventTracker`,
  `discordEvents`, `deletionWatch`, `talkWatch`, `uploads`).
- **Speedrun presets** - presets for `CONECORP` and `untitled tag game`.
- **Watcher** - deletion-watcher channel, wiki, category and ping role; talk
  watcher channel and intervals.
- **Upload** - upload limits and expiry for the upload server.
- **Tracker** - Roblox visit/update tracker: channels, ping role, milestone
  interval, ping-after and batch window.
- **Event tracker** - visibility, grace period, ping role, channels, interval,
  look-ahead, distribution, Discord events and max pages.
- **Wiki configuration** - default wiki, the wiki map, adding wikis as JSON and
  removing wiki keys, all in one modal.
- **Game shortcuts** - JSON mapping shortcut names to place IDs or game links.

Server-locked features only appear where they can run: upload and the talk-page
watcher in `UPLOAD.guildId`, Discord scheduled events in `TRACKER.guildId`, and
`/cosmetic` plus the untitled tag game preset in `COSMETIC.guildId`.

## Storage and backups

Settings live in `data/server-config.json`, which is gitignored. Writes are
atomic (temporary file plus rename). On startup and every 12 hours the file is
copied to `data/backups/`, keeping the newest `CONFIG_BACKUP.retention` copies
(30 by default). A missing or corrupt file is restored from the newest readable
backup. When the bot leaves a server its settings are archived to
`data/archive/`, and restored if the bot is added back.

## Export and import

- **Export config** produces a `WGC1.…` code containing a snapshot of the
  server's configuration.
- **Import config** applies such a code to the current server. Damaged or
  unsupported codes are rejected, and imported values are sanitized to known
  settings with valid types.
