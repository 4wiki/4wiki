---
description: Mirror new talk page topics
tags:
  - perms
---

# Talk watcher

Mirrors new talk-page topics from the selected wikis into one channel through a webhook. User talk, Blog talk and User blog talk namespaces are skipped.

{% hint style="warning" %}
The bot needs **Manage Webhooks** in the target channel.
{% endhint %}

To find it in the admin panel, open **More features bundled here... → Talk watcher**.

Enable **Talk page watcher** in `/panel` → **Customise features** (or `FEATURES.talkWatch = true` in `config.js`). There is no slash command; the watcher posts topics on its own.

It only runs in the upload server (`UPLOAD.guildId`).

## Fields

| Field                             | Type                      | What to put in it                                                           |
| --------------------------------- | ------------------------- | --------------------------------------------------------------------------- |
| **Talk page watcher channel ID**  | text (channel ID)         | A channel, forum post or thread ID (17-20 digits). Empty turns posting off. |
| **Talk check interval (minutes)** | integer                   | Positive number, at most 35791.                                             |
| **Talk pages to watch**           | multiselect (wiki select) | One or more wikis. Empty means the default wiki.                            |
