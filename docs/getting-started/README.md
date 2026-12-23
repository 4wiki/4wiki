# Getting started

WikiGuy (the `4wiki` bot) is a Discord bot for wiki communities. It embeds
MediaWiki pages and Roblox games in Discord, and each server configures its own
wikis, commands and features with `/panel`.

## What the bot does

- Turns `[[Page]]`, `{{Template}}` and interwiki links into page embeds.
- Sends audio files from `[[File:Song.mp3]]` as Discord voice messages.
- Shows Roblox game cards for `/game` and `[[game:...]]`.
- Runs background watchers and trackers: deletion candidates, talk pages,
  Roblox visits and updates, Roblox events, and Discord scheduled events.
- Registers commands per server, so a disabled command simply is not there.

## Requirements

- Node.js 22.13.0 or newer
- FFmpeg and ffprobe on the `PATH` (or pointed at with `FFMPEG_PATH` /
  `FFPROBE_PATH`) if audio should be sent as voice messages
- A Discord application and bot token from the
  [Discord Developer Portal](https://discord.com/developers/applications)

Continue with [Installation](installation.md) to run the bot, then read
[Configuration](../configuration/README.md) and the
[Server panel](../server-panel/README.md).
