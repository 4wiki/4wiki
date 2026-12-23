---
hidden: true
---

# Cosmetic

Chooses which wiki `/cosmetic` reads outfit names from. When someone looks up an outfit, 4wiki searches that wiki's pages, so the wiki must already be enabled for the server.

To find it in the admin panel, open **More features bundled here... → Cosmetic** (cosmetic server only, while `/cosmetic` is enabled).

## Fields

| Field                            | What to put in it                                                               |
| -------------------------------- | ------------------------------------------------------------------------------- |
| **Wiki used for outfit lookups** | The short name of an existing wiki, lowercase. Defaults to `untitled-tag-game`. |

## Example

```
untitled-tag-game
```

The value is matched against the wikis saved for the server. An unknown wiki is rejected.
