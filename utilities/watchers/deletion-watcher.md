---
description: Posts new pages in a deletion category
---

# Deletion watcher

Checks a wiki's deletion category and posts new candidates with their reasons into a channel.

To find it in the admin panel, open **More features bundled here... → Deletion watcher**.

Enable **Deletion watcher** in `/panel` → **Customise features** (or `FEATURES.deletionWatch = true` in `config.js`). There is no slash command; the watcher posts notices on its own.

## Fields

| Field                                 | Type           | What to put in it                                                                                                                                      |
| ------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Wiki to watch**                     | select         | The wiki whose category is checked.                                                                                                                    |
| **Deletion category**                 | text           | Category name. Empty uses `Candidates for deletion`. The `Category:` prefix is optional, and spaces or underscores are normalized. Max 255 characters. |
| **Ping role**                         | role select    | Mentioned silently in notices. If the role is not mentionable, the bot needs **Mention Everyone**.                                                     |
| **Deletion watcher channel**          | channel select | Text, announcement, forum, or thread channel for notices. Empty turns posting off.                                                                     |
| **Deletion check interval (minutes)** | integer        | Positive number, at most 35791.                                                                                                                        |
