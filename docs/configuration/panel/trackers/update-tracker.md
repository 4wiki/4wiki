---
description: Posts game update announcements
tags:
  - tag: roblox
    primary: true
---

# Update tracker

{% include "../../../.gitbook/includes/roblox-feature-callout.md" %}

Watches the games for update announcements. Updates are batched and posted to the selected channels, with role pings limited by the quiet period.

To find it in the admin panel, open **More features bundled here... → Update tracker**.

Enable **Update tracker** in `/panel` → **Customise features** (or `FEATURES.updateTracker = true` in `config.js`). There is no slash command; the tracker posts updates on its own.

## Fields

| Field                        | Type                         | What to put in it                                                     |
| ---------------------------- | ---------------------------- | --------------------------------------------------------------------- |
| **Channels**                 | multiselect (channel select) | Up to 25 channels that should receive update announcements.           |
| **Ping role**                | role select                  | Role pinged for updates. No role means no pings at all.               |
| **Ping again after (hours)** | integer                      | Quiet period before the same update can ping again. `0` always pings. |
| **Universes (JSON)**         | text (JSON)                  | Same shape as the visit list, with update keys.                       |

```json
[
  "4864117649",
  { "id": "3202699936", "updatePing": false },
  { "id": "5752062456", "rootPlaceOnly": true }
]
```

## Entry fields

| Key             | Default  | Meaning                                               |
| --------------- | -------- | ----------------------------------------------------- |
| `id`            | required | Roblox universe ID.                                   |
| `updateSet`     | `true`   | `false` stops update announcements for this universe. |
| `updatePing`    | `true`   | `false` disables pings for this universe.             |
| `rootPlaceOnly` | `false`  | `true` ignores subplaces.                             |

`rootPlaceOnly` can be set from either tracker editor.
