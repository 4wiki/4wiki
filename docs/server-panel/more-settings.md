# More settings

These editors live in the two selects at the bottom of the panel and in the
utility row. They are available whenever the matching command or feature is
enabled.

## Game shortcuts

**More features bundled here... → Game shortcuts** (shown while
**Roblox games** is enabled)

Named shortcuts for `/game` and `[[game:...]]`. One entry per line:

```text
crossroads: 1818
doors: 6516141723
bedwars: https://www.roblox.com/games/6872265039
untitled tag game: 4864117649
```

- Quotes and commas are optional; the outer braces can be left off.
- A name must start with a letter and may contain up to 32 letters, numbers,
  spaces, dashes or underscores. Names are unique ignoring case.
- A value is a Roblox place ID or a `roblox.com/games/<id>` link.
- An empty field restores the `config.js` defaults instead of saving an empty
  list.

If a line cannot be read nothing is saved, and the panel shows the text back
with the first problem line and the entries that could still be read. Common
hints: a missing quote around a name, a missing comma between entries, or a
missing colon.

## Upload

**More features bundled here... → Upload** (upload server only, while `/upload`
is enabled)

| Field | What to put in it |
| --- | --- |
| **Pending upload expiry (minutes)** | Positive number, at most 35791. |
| **Max file size (MB)** | Positive number, at most 2048, and no larger than the total limit. |
| **Max total size (MB)** | Positive number, at most 2048. |
| **MediaWiki session reuse (minutes)** | Positive number. How long a login session is kept. |

The defaults are 15 minutes, 100 MB, 200 MB and 10 minutes. All four values are
required and are stored as milliseconds or bytes.

## Contribs

**More features bundled here... → Contribs** (while the contribution score
feature is enabled)

| Field | What to put in it |
| --- | --- |
| **Score emoji ID** | A custom emoji mention such as `<:star:123456789012345678>` or its numeric ID. Empty uses the default. |

## Cosmetic

**More features bundled here... → Cosmetic** (cosmetic server only, while
`/cosmetic` is enabled)

| Field | What to put in it |
| --- | --- |
| **Wiki key used for outfit lookups** | An existing wiki key, lowercase. Defaults to `untitled-tag-game`. |

An unknown key is rejected with "Unknown wiki key".

## Permissions

**Miscellaneous bot settings... → Permissions**

| Field | What to put in it |
| --- | --- |
| **Roles that can use interwiki** | Up to 25 roles allowed to use links such as `[[mh:meta:Main Page]]`. Leave it empty for `@everyone`. |

Selecting `@everyone` stores an empty list, so the decision survives export and
import.

## User lookup

**Miscellaneous bot settings... → User lookup**

| Field | What to put in it |
| --- | --- |
| **Exclude implicit groups** | Check to hide groups the wiki reports as implicit. |
| **Groups to show** | Check the MediaWiki groups shown on user profiles. Unchecked groups are hidden. |

The group list comes from the server's default wiki, with a standard MediaWiki
fallback (bureaucrat, sysop, interface-admin, bot, rollbacker, patroller,
autopatrolled, checkuser, oversight, confirmed). Four checkbox groups of ten are
shown at most. Groups that are hidden but not listed right now stay hidden.

## Appearance

**Miscellaneous bot settings... → Appearance**

| Field | What to put in it |
| --- | --- |
| **Accent color for all container cards** | Optional color. Empty means no accent color. |

The color applies to every container the bot sends in this server. The picker
accepts a color between `#000000` and `#FFFFFF`; leave it empty for no accent
color.

## Export config

**Export config** in the utility row opens a list of sections that have saved
settings. Only the checked sections are included.

| Section | Includes |
| --- | --- |
| Wikis | Enabled wikis, default wiki, wiki map |
| Custom wikis | Custom wiki presets added or removed with `/admin` |
| Commands | Per-command toggles |
| Features | Background feature toggles |
| Game shortcuts | Named shortcuts for `/game` |
| Speedrun | Games and button emoji |
| Profile & permissions | Nickname, bio, images, user lookup, interwiki access |
| Upload | Upload limits and expiry |
| Tracker | Visit/update/event tracker settings and ping roles |
| Watchers | Deletion, talk page and Twitter settings |
| Cosmetic & contribs | Cosmetic wiki and contribs emoji |
| Appearance | Accent color |

The result looks like:

```text
WGC1.eyJ2IjoyLCJjIjp7fX0.0f3a9c…
```

The code is a self-contained snapshot (`WGC1.` + compressed data + checksum),
so it does not change when the server's settings change later. It can be shared
between servers and deployments.

## Import config

**Import config** opens a single field:

| Field | What to put in it |
| --- | --- |
| **Configuration code** | A complete `WGC1.…` code. |

The import is sanitized to known settings with valid types; unknown keys are
dropped. A damaged, incomplete or unsupported code is rejected and nothing is
saved. Imported command settings are re-registered immediately.

## Reset to config.js

The red **Reset to config.js** button asks for confirmation first. Confirming:

- deletes every saved setting for this server,
- re-registers the commands from the `config.js` defaults,
- re-applies the default profile.

This cannot be undone from the panel. Export the configuration first if you may
want it back.

## Troubleshooting

| What you see | What it means |
| --- | --- |
| `You are not allowed to configure this bot.` | You need **Manage Server** or an ID in `ADMIN_USER_IDS`. |
| `This form is out of date or belongs to another server.` | The modal is older than 15 minutes or was opened elsewhere. Reopen it from `/panel`. |
| `Could not save your settings. Please try again later.` | The settings file could not be written. Retry. |
| `Missing permissions: …` | Give the bot the named Discord permission in this server or channel. |
| `The channel ID must be a numeric Discord ID…` | Copy the ID with Discord's Developer Mode; do not paste a channel name. |
| `The check interval must be a positive number of minutes.` | Enter a number above 0, at most 35791. |
| `All upload values must be positive numbers.` | Fill every upload field with a number above 0. |
| `The upload size limits must be at most 2048 MB.` | Lower the file or total limit. |
| `The max file size cannot be bigger than the max total size.` | Raise the total or lower the file limit. |
| `The emoji must be a custom emoji or its numeric ID.` | Use `<:name:id>` or just the digits. |
| `Unknown wiki key …` | Add the wiki first, then use its key. |
| `Roblox game cards are disabled in this server.` | Enable **Roblox games** in the features modal. |
