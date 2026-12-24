---
description: Posts visit milestones
tags:
  - tag: roblox
    primary: true
---

# Visit tracker

{% include "../../../.gitbook/includes/roblox-feature-callout.md" %}

Watches Roblox universes for visit milestones and posts them in the selected channels. Each channel can track its own set of universes, with optional per-universe pings and milestone intervals.

To find it in the admin panel, open **More features bundled here... → Visit tracker**.

Enable **Visit tracker** in `/panel` → **Customise features** (or `FEATURES.visitTracker = true` in `config.js`). There is no slash command; the tracker posts milestones on its own.

## Fields

| Field                        | Type                         | What to put in it                                                                          |
| ---------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------ |
| **Channels**                 | multiselect (channel select) | Up to 25 channels that should receive visit milestones. A channel needs a route to appear. |
| **Ping role**                | role select                  | Optional role pinged for visit milestones. Falls back to the update tracker's role.        |
| **Visit milestone interval** | integer                      | A positive number: post a milestone every N visits.                                        |
| **Universes (JSON)**         | text (JSON)                  | The Roblox universes to track, one entry per line or a JSON array.                         |

The universe field accepts a plain list of IDs, or objects:

```json
[
  "4864117649",
  { "id": "3202699936", "visitPing": true },
  { "id": "5581729181", "frequency": 1000000, "rootPlaceOnly": true },
  { "id": "5752062456", "visitSet": false }
]
```

## Entry fields

| Key             | Default         | Meaning                                                  |
| --------------- | --------------- | -------------------------------------------------------- |
| `id`            | required        | Roblox **universe** ID (not a place ID).                 |
| `visitSet`      | `true`          | `false` stops visit milestone posts for this universe.   |
| `visitPing`     | `false`         | `true` pings the role for this universe.                 |
| `frequency`     | server interval | A per-universe milestone interval.                       |
| `rootPlaceOnly` | `false`         | `true` ignores subplaces and tracks only the root place. |

## Notes

* Removing an entry from the list turns visit posts off for it in the selected channels.
* Unselected channels only stop visit posts; their update routes stay as they were.
* Leaving the field untouched keeps each channel's existing entries, even when the field shows a shortened union.
