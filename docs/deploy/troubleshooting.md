# Troubleshooting

Fixes for the problems people hit most often, plus what each panel error
means. It sits in the docs under **Deployment**, next to the runtime notes.

## Common problems

| Problem | What to check |
| --- | --- |
| The bot does not answer slash commands | Check that the bot is online and was invited with the `applications.commands` scope. A newly added server only has `/panel` until its first setting is saved. |
| Embeds show an error instead of the wiki page | Check the wiki name or shortcut, and make sure the page exists on that wiki. Use `/panel` to review the wikis saved for the server. |
| Audio is not sent as a voice message | Install FFmpeg and ffprobe, or point `FFMPEG_PATH` / `FFPROBE_PATH` at them. |
| `npm start` fails on startup | Check that `.env` has a valid `DISCORD_TOKEN`, and that Node.js 22.13.0 or newer is installed. |

## Panel errors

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
| `Roblox game cards are disabled in this server.` | Enable **Roblox games** in the features modal. |
