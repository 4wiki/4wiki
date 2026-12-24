---
tags:
  - tag: roblox
    primary: true
---

# Roblox game embedding

{% include "../../../.gitbook/includes/roblox-feature-callout.md" %}

`/game <name>` and `[[game:name]]` show a Roblox game card with the game's icon, details and a link. A name is resolved through the shortcut list first, then searched on Roblox and the first result is shown.

To find it in the admin panel, open **More features bundled here... → Game shortcuts** (shown while **Roblox games** is enabled).

## Game shortcuts

Named aliases for Roblox games. When someone uses `/game doors` or `[[game:doors]]`, 4wiki looks the name up here and shows the game card for its place ID or link. A saved list replaces the `config.js` defaults for this server.

### Fields

| Field         | Type             | What to put in it                           |
| ------------- | ---------------- | ------------------------------------------- |
| **Shortcuts** | text (multiline) | One `name: place ID or game link` per line. |

### Example

```
crossroads: 1818
doors: 6516141723
bedwars: https://www.roblox.com/games/6872265039
untitled tag game: 4864117649
```

### Rules

* Quotes and commas are optional; the outer braces can be left off.
* A name must start with a letter and may contain up to 32 letters, numbers, spaces, dashes or underscores. Names are unique ignoring case.
* A value is a Roblox place ID or a `roblox.com/games/<id>` link.
* An empty field restores the `config.js` defaults instead of saving an empty list.

If a line cannot be read nothing is saved, and the panel shows the text back with the first problem line and the entries that could still be read. Common hints: a missing quote around a name, a missing comma between entries, or a missing colon.

### Defaults

`GAME_SHORTCUTS` in `config.js` holds the deployment defaults:

```js
{ "crossroads": 1818 }
```

A server's saved list replaces the whole default list, and an empty field restores it.

## Enabling the feature

Enable **Roblox games** in `/panel` → **Customise features**, or set `FEATURES.robloxGame = true` in `config.js`. This editor only appears while it is on.

## Using the command

Use `/game <name>` in Discord, or `[[game:name]]` in a message. The name is matched against the shortcut list first, then against Roblox search.
