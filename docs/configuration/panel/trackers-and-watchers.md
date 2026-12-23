# Trackers and watchers

These editors appear under **More features bundled here...** only while their
feature is enabled. Every one of them saves for this server only.

None of these editors has a slash command of its own: they configure
background features. Enable the matching feature in `/panel` → **Customise
features** (or set `FEATURES.<name>` in `config.js`), then configure it here.
The features post on their own.

| Editor | Feature to enable |
| --- | --- |
| Visit tracker | **Visit tracker** |
| Update tracker | **Update tracker** |
| Event tracker | **Event tracker**, plus **Create Discord events for new game events** for Discord scheduled events |
| Talk watcher | **Talk page watcher** |
| Deletion watcher | **Deletion watcher** |
| Twitter watcher | **Twitter watcher** |

## Visit tracker

Watches Roblox universes for visit milestones and posts them in the selected
channels. Each channel can track its own set of universes, with optional
per-universe pings and milestone intervals.

**More features bundled here... → Visit tracker**

| Field | What to put in it |
| --- | --- |
| **Channels** | Up to 25 channels that should receive visit milestones. A channel needs a route to appear. |
| **Ping role** | Optional role pinged for visit milestones. Falls back to the update tracker's role. |
| **Visit milestone interval** | A positive number: post a milestone every N visits. | 
| **Universes (JSON)** | The Roblox universes to track, one entry per line or a JSON array. |

The universe field accepts a plain list of IDs, or objects:

```json
[
  "4864117649",
  { "id": "3202699936", "visitPing": true },
  { "id": "5581729181", "frequency": 1000000, "rootPlaceOnly": true },
  { "id": "5752062456", "visitSet": false }
]
```

| Key | Default | Meaning |
| --- | --- | --- |
| `id` | required | Roblox **universe** ID (not a place ID). |
| `visitSet` | `true` | `false` stops visit milestone posts for this universe. |
| `visitPing` | `false` | `true` pings the role for this universe. |
| `frequency` | server interval | A per-universe milestone interval. |
| `rootPlaceOnly` | `false` | `true` ignores subplaces and tracks only the root place. |

- Removing an entry from the list turns visit posts off for it in the selected
  channels.
- Unselected channels only stop visit posts; their update routes stay as they
  were.
- Leaving the field untouched keeps each channel's existing entries, even when
  the field shows a shortened union.

## Update tracker

Watches the games for update announcements. Updates are batched and posted to
the selected channels, with role pings limited by the quiet period.

**More features bundled here... → Update tracker**

| Field | What to put in it |
| --- | --- |
| **Channels** | Up to 25 channels that should receive update announcements. |
| **Ping role** | Role pinged for updates. No role means no pings at all. |
| **Ping again after (hours)** | Quiet period before the same update can ping again. `0` always pings. |
| **Universes (JSON)** | Same shape as the visit list, with update keys. |

```json
[
  "4864117649",
  { "id": "3202699936", "updatePing": false },
  { "id": "5752062456", "rootPlaceOnly": true }
]
```

| Key | Default | Meaning |
| --- | --- | --- |
| `id` | required | Roblox universe ID. |
| `updateSet` | `true` | `false` stops update announcements for this universe. |
| `updatePing` | `true` | `false` disables pings for this universe. |
| `rootPlaceOnly` | `false` | `true` ignores subplaces. |

`rootPlaceOnly` can be set from either tracker editor.

## Event tracker

Polls Roblox experience events and posts Discord announcements for new ones.
Visibility, look-ahead and the grace period decide which events are followed
and how long they stay posted.

**More features bundled here... → Event tracker**

| Field | What to put in it |
| --- | --- |
| **Visibility** | `Public` or `Private`. |
| **Grace period after an event ends (days)** | `0` or more. How long a finished event is still posted. |
| **Ping role** | Optional role pinged for event posts. |
| **Channels** | Up to 25 channels for event announcements. |
| **Advanced** | One `key: value,` per line for the less common settings. |

### Advanced layout

```text
intervalMinutes: 5,
lookaheadDays: 14,
createDiscordEvents: true,
fetchRetryAttempts: 2,
requestStaggerMs: 750,
maxPages: 10,
distribution: { "123456789012345678": ["4864117649"] },
roleID: 123456789012345678
```

Any key can be left out. The placeholder `000` means "keep the saved value".

| Key | Type | Meaning |
| --- | --- | --- |
| `intervalMinutes` | positive number | How often to check for events. |
| `lookaheadDays` | positive number | How many days ahead to look. |
| `createDiscordEvents` | `true` / `false` | Mirror Roblox events as Discord scheduled events. Needs **Create Events** and **Manage Events**. |
| `fetchRetryAttempts` | 0 or more | Retries for a failed Roblox request. |
| `requestStaggerMs` | 0 or more | Delay between requests, in milliseconds. |
| `maxPages` | 0 or more | Page limit when reading events. |
| `distribution` | object | `{ "channelId": ["universeId"] }` routes events to channels. An empty object clears saved routes. |
| `roleID` | numeric ID | Discord role ID, an alternative to the role select. |

When `distribution` is set it wins over the channel select. Without it, the
channel select re-routes the existing distribution without losing the
universes already mapped to each channel.

### Creating Discord events

When enabled, 4wiki also mirrors each Roblox event as a Discord scheduled event
in the server's event calendar. It remembers which Discord event belongs to
which Roblox event, so a resync never creates a duplicate: changed titles,
times or cover images are updated, and unchanged events are left alone.

Turn it on in either place:

- check **Create Discord events for new game events** in `/panel` →
  **Customise features** (the `discordEvents` feature), or
- set `createDiscordEvents: true` in the Advanced layout above.

The bot needs **Create Events** and **Manage Events** in the server. Events are
created with server-only privacy and an external location that points at the
Roblox event page. In this deployment the calendar is managed in the tracker
server (`TRACKER.guildId`).

## Talk watcher

Mirrors new talk-page topics from the selected wikis into one channel through
a webhook. User talk, Blog talk and User blog talk are skipped.

**More features bundled here... → Talk watcher**

Only runs in the upload server (`UPLOAD.guildId`).

| Field | What to put in it |
| --- | --- |
| **Talk page watcher channel ID** | A channel, forum post or thread ID (17-20 digits). Empty turns posting off. |
| **Talk check interval (minutes)** | Positive number, at most 35791. |
| **Talk pages to watch** | One or more wikis. Empty means the default wiki. |

The bot needs **Manage Webhooks** in the target channel. User talk, Blog talk
and User blog talk namespaces are not watched.

## Deletion watcher

Checks a wiki's deletion category and posts new candidates with their reasons
into a channel.

**More features bundled here... → Deletion watcher**

| Field | What to put in it |
| --- | --- |
| **Wiki to watch** | The wiki whose category is checked. |
| **Deletion category** | Category name. Empty uses `Candidates for deletion`. The `Category:` prefix is optional, and spaces or underscores are normalized. Max 255 characters. |
| **Ping role** | Mentioned silently in notices. If the role is not mentionable, the bot needs **Mention Everyone**. |
| **Deletion watcher channel** | Text, announcement, forum, or thread channel for notices. Empty turns posting off. |
| **Deletion check interval (minutes)** | Positive number, at most 35791. |

## Twitter watcher

Relays posts from the listed Twitter/X accounts into Discord channels, with
optional keyword filters and skips for retweets, replies and quotes.

**More features bundled here... → Twitter watcher**

| Field | What to put in it |
| --- | --- |
| **Target Discord channels** | Up to 25 text, announcement or thread channels. |
| **Twitter/X handles** | Comma-separated names, with or without `@`. Example: `doorswiki, lsplash` |
| **Check interval (minutes)** | Positive number, at most 35791. |
| **Keyword blacklist** | Comma-separated words, or `re:pattern` regular expressions (case-insensitive). Optional. |
| **Skip post types** | Check retweets, replies and/or quotes to leave them out. |

An invalid regular expression is rejected before saving. Deployment defaults
can come from the `TWITTER_WATCH_*` variables in `.env`.
