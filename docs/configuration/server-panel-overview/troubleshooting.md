# Troubleshooting

Errors from the panel and what they mean.

| What you see | What it means |
| --- | --- |
| `You are not allowed to configure this bot.` | You need **Manage Server** or an ID in `ADMIN_USER_IDS`. |
| `This form is out of date or belongs to another server.` | The modal is older than 15 minutes or was opened elsewhere. Reopen it from `/panel`. |
| `Could not save your settings. Please try again later.` | The settings file could not be written. Retry. |
| `Missing permissions: …` | Give the bot the named Discord permission in this server or channel. |
| `The channel ID must be a numeric Discord ID…` | Copy the ID with Discord's Developer Mode; do not paste a channel name. |
| `The check interval must be a positive number of minutes.` | Enter a number above 0, at most 35791. |
| `All upload values must be positive numbers.` | Fill every upload field with a number above 0. |
| `The upload size limits must be at most 2048 MB.` | Lower the file or total limit. |
| `The max file size cannot be bigger than the max total size.` | Raise the total or lower the file limit. |
| `The emoji must be a custom emoji or its numeric ID.` | Use `<:name:id>` or just the digits. |
| `Unknown wiki key …` | Add the wiki first, then use its key. |
| `Roblox game cards are disabled in this server.` | Enable **Roblox games** in the features modal. |

[Back to Server panel overview](README.md)
