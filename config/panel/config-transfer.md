# Export, import and reset

Moves a server's settings between servers and deployments, or starts over. The utility row under the panel holds three actions: **Export config** produces a self-contained code, **Import config** applies one, and **Reset to config.js** deletes everything saved and falls back to the deployment defaults.

To find it in the admin panel, use the utility row under the panel: **Export config**, **Import config** and **Reset to config.js**.

## Export config

**Export config** opens a list of sections that have saved settings. Only the checked sections are included.

| Section                                                                                    | Includes                                             |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| [Wikis](../wiki-selection.md)                                                              | Enabled wikis, default wiki, wiki map                |
| [Custom wikis](../wiki-selection.md#adding-a-wiki)                                         | Custom wiki presets added or removed with `/admin`   |
| [Commands](../commands-and-features.md#slash-commands)                                     | Per-command toggles                                  |
| [Features](../commands-and-features.md#background-features)                                | Background feature toggles                           |
| [Game shortcuts](../../utilities/embedding/game-embedding.md)                              | Named shortcuts for `/game`                          |
| Speedrun                                                                                   | Games and button emoji                               |
| [Profile](./#profile) & permissions                                                        | Nickname, bio, images, user lookup, interwiki access |
| [Upload](../../utilities/upload.md)                                                        | Upload limits and expiry                             |
| [Tracker](../../utilities/trackers/)                                                       | Visit/update/event tracker settings and ping roles   |
| [Watchers](../../utilities/watchers/)                                                      | Deletion, talk page and Twitter settings             |
| [Cosmetic](../../utilities/cosmetic.md) & [contribs](../../utilities/edit-leaderboards.md) | Cosmetic wiki and contribs emoji                     |
| [Appearance](appearance.md)                                                                | Accent color                                         |
| [Contribution heatmaps](../../utilities/contribution-heatmaps.md)                          | Heatmap display defaults and options                 |

The result looks like:

```
WGC1.eyJ2IjoyLCJjIjp7fX0.0f3a9c…
```

The code is a self-contained snapshot (`WGC1.` + compressed data + checksum), so it does not change when the server's settings change later. It can be shared between servers and deployments.

## Import config

**Import config** opens a single field:

| Field                  | Type             | What to put in it         |
| ---------------------- | ---------------- | ------------------------- |
| **Configuration code** | text (multiline) | A complete `WGC1.…` code. |

The import is sanitized to known settings with valid types; unknown keys are dropped. A damaged, incomplete or unsupported code is rejected and nothing is saved. Imported command settings are re-registered immediately.

## Reset to config.js

The red **Reset to config.js** button asks for confirmation first. Confirming:

* deletes every saved setting for this server,
* re-registers the commands from the `config.js` defaults,
* re-applies the default profile.

This cannot be undone from the panel. Export the configuration first if you may want it back.
