# Game shortcuts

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

[Back to Server panel overview](README.md)
