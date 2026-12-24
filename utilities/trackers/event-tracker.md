---
description: Posts Roblox experience events
tags:
  - tag: roblox
    primary: true
---

# Event tracker

4wiki polls Roblox experience events and posts Discord announcements for new ones, starts and updates.&#x20;

<figure><img src="../../.gitbook/assets/image (21).png" alt="" width="336"><figcaption><p>4wiki posting about updated event details under<br>Derik persona</p></figcaption></figure>

When an update moves an event's start or end time, the card shows how far it moved in minutes or days (for example `(30 minutes earlier)`) after the Discord timestamp. Visibility, look-ahead and the grace period decide which events are followed and how long they stay posted.

To find it in the admin panel, open **More features bundled here... → Event tracker**.

Enable **Event tracker** in `/panel` → **Customise features** (or `FEATURES.eventTracker = true` in `config.js`). There is no slash command; the tracker posts announcements on its own.

## Fields

| Field                                       | Type                         | What to put in it                                        |
| ------------------------------------------- | ---------------------------- | -------------------------------------------------------- |
| **Visibility**                              | radio                        | `Public` or `Private`.                                   |
| **Grace period after an event ends (days)** | integer                      | `0` or more. How long a finished event is still posted.  |
| **Ping role**                               | role select                  | Optional role pinged for event posts.                    |
| **Channels**                                | multiselect (channel select) | Up to 25 channels for event announcements.               |
| **Advanced**                                | text (multiline)             | One `key: value,` per line for the less common settings. |

## Advanced layout

```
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

| Key                   | Type             | Meaning                                                                                           |
| --------------------- | ---------------- | ------------------------------------------------------------------------------------------------- |
| `intervalMinutes`     | positive number  | How often to check for events.                                                                    |
| `lookaheadDays`       | positive number  | How many days ahead to look.                                                                      |
| `createDiscordEvents` | `true` / `false` | Mirror Roblox events as Discord scheduled events. Needs **Create Events** and **Manage Events**.  |
| `fetchRetryAttempts`  | 0 or more        | Retries for a failed Roblox request.                                                              |
| `requestStaggerMs`    | 0 or more        | Delay between requests, in milliseconds.                                                          |
| `maxPages`            | 0 or more        | Page limit when reading events.                                                                   |
| `distribution`        | object           | `{ "channelId": ["universeId"] }` routes events to channels. An empty object clears saved routes. |
| `roleID`              | numeric ID       | Discord role ID, an alternative to the role select.                                               |

When `distribution` is set it wins over the channel select. Without it, the channel select re-routes the existing distribution without losing the universes already mapped to each channel.

## Creating Discord events

When enabled, 4wiki also mirrors each Roblox event as a Discord scheduled event in the server's event calendar.&#x20;

{% columns %}
{% column width="50%" %}
<figure><img src="../../.gitbook/assets/image (18).png" alt="" width="375"><figcaption><p>An event created by 4wiki under Derik persona</p></figcaption></figure>


{% endcolumn %}

{% column width="50%" %}
<figure><img src="../../.gitbook/assets/image (19).png" alt="" width="375"><figcaption><p>4wiki creating a Discord event</p></figcaption></figure>

<figure><img src="../../.gitbook/assets/image (20).png" alt=""><figcaption><p>4wiki updating the Discord event<br>after the Roblox event details were updated</p></figcaption></figure>
{% endcolumn %}
{% endcolumns %}

It remembers which Discord event belongs to which Roblox event, so a resync never creates a duplicate: changed titles, times, descriptions or cover images are updated, including after an event has started, and unchanged events are left alone.

If someone edits a Discord event by hand (for example replacing its cover art or rewriting its description), that part is locked and future resyncs will not overwrite it. Other fields still follow Roblox as usual.&#x20;

{% hint style="warning" %}
The bot needs **View Audit Log** permission to detect manual edits made before it started tracking the event.
{% endhint %}

Turn it on in either place:

* check **Create Discord events for new game events** in `/panel` → **Customise features** (the `discordEvents` feature), or
* set `createDiscordEvents: true` in the Advanced layout above.

{% hint style="warning" %}
The bot needs **Create Events** and **Manage Events** permissions in the server for this to work.
{% endhint %}

Events are created with server-only privacy and an external location that points at the Roblox event page. In this deployment the calendar is managed in the tracker server (`TRACKER.guildId`).
