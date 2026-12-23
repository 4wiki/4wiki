# Export, import and reset

Moves a server's settings between servers and deployments, or starts over. The
utility row under the panel holds three actions: **Export config** produces a
self-contained code, **Import config** applies one, and **Reset to config.js**
deletes everything saved and falls back to the deployment defaults.

To find it in the admin panel, use the utility row under the panel: **Export config**, **Import config** and **Reset to config.js**.

## Export config

**Export config** opens a list of sections that have saved settings. Only the
checked sections are included.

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

## Enabling it

There is nothing to enable: these are buttons in the utility row of `/panel`.
You need **Manage Server** or an ID in `ADMIN_USER_IDS`.

## Using it

Open `/panel`, then use **Export config**, **Import config** or
**Reset to config.js**. These are buttons, not slash commands.
