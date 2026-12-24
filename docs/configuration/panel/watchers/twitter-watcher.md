---
description: Forward Twitter posts to Discord channels
---

# Twitter watcher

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
| **Post terminology**         | checkbox                     | Check for modern X slang (`post` / `posts` / `reposts`); unchecked uses Twitter slang (`tweet` / `tweets` / `retweets`). |

An invalid regular expression is rejected before saving. Deployment defaults can come from the `TWITTER_WATCH_*` variables in `.env`.

## Relayed messages

Original posts are announced as **New tweet from @handle**, retweets as **New retweet by @retweeter of @originaltweeter**, and quote tweets as **New quote tweet by @quoter of @originaltweeter**. That makes it clear who shared or quoted a post and who wrote it. The linked word opens the post's embed.

With **Post terminology** checked, the wording switches to modern X slang: **New post from @handle**, **New repost by @reposter of @original**, and **New quote post by @quoter of @original**.
