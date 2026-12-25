---
description: Forward Twitter posts to Discord channels
---

# Twitter watcher

{% hint style="danger" %}
Currently disabled at the moment
{% endhint %}

Relays posts from the listed Twitter/X accounts into Discord channels, with optional keyword filters and skips for retweets, replies and quotes.

To find it in the admin panel, open **More features bundled here... → Twitter watcher**.

Enable **Twitter watcher** in `/panel` → **Customise features** (or `FEATURES.twitterWatch = true` in `config.js`). There is no slash command; the watcher posts on its own.

## Fields

| Field                        | Type                         | What to put in it                                                                        |
| ---------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------- |
| **Target Discord channels**  | multiselect (channel select) | Up to 25 text, announcement or thread channels.                                          |
| **Twitter/X handles**        | text                         | Comma-separated names, with or without `@`. Example: `doorswiki, lsplash`                |
| **Check interval (minutes)** | integer                      | Positive number, at most 35791.                                                          |
| **Keyword blacklist**        | text                         | Comma-separated words, or `re:pattern` regular expressions (case-insensitive). Optional. |
| **Skip post types**          | multiselect (checkbox group) | Check retweets, replies and/or quotes to leave them out.                                 |

An invalid regular expression is rejected before saving. Deployment defaults can come from the `TWITTER_WATCH_*` variables in `.env`.

## Relayed messages

There are different types of relayed messages:

| Type            | Relayed message                                          |
| --------------- | -------------------------------------------------------- |
| Original tweets | New tweet from @handle                                   |
| Retweets        | New retweet from @retweeter of @originaltweeter's tweet  |
| Quote tweets    | New quote tweet from @quoter on @originaltweeter's tweet |

This makes it clear who shared or quoted a post and who wrote it. The linked word opens the post's embed.
