---
tags:
  - tag: selfhost
    primary: true
---

# Deployment

## Requirements

* Node.js 22.13.0 or newer
* FFmpeg and ffprobe on the `PATH` (or pointed at with `FFMPEG_PATH` / `FFPROBE_PATH`) if audio should be sent as voice messages
* A Discord application and bot token from the [Discord Developer Portal](https://discord.com/developers/applications)

For the first run, follow [Installation](../installation.md).

## Web server

`bot/server.js` starts a small Express web server so Instatus can check whether the bot is active. It listens on `0.0.0.0` and uses `PORT` from `.env`, or port `3000` when unset. Set `WEB_SERVER` to `false` to skip it; `PORT` is then not required.

## Runtime data

Runtime state is kept out of git:

* `data/server-config.json` - per-server settings, written atomically.
* `data/backups/` - rotating copies made at startup and every 12 hours. The bot keeps the newest `CONFIG_BACKUP.retention` copies (30 by default) and restores the newest readable copy if the settings file is missing or corrupt.
* `data/archive/` - settings of servers the bot has left; archived settings are restored if the bot rejoins.
* `monitor/*.json` - tracker state.

If saving settings fails, `/panel` returns an ephemeral error and asks the administrator to try again later.

## Server-exclusive features

Some features stay exclusive even when a server enables them:

* `/upload` and the talk-page watcher run only in `UPLOAD.guildId`.
* `/cosmetic` runs only in `COSMETIC.guildId`.
* Discord scheduled events run only in `TRACKER.guildId`.

The Roblox `visitTracker`, `eventTracker` and `deletionWatch` are configurable per server but default to `false`.

## Environment

Deployment-level values come from `.env` (see `.env.example`) and `config.js`. Per-server values saved with `/panel` override `editMe[serverId]`, then `editMe.default`, then the global `config.js` settings.

## Next steps

* [Configuration](../config/configjs.md) for `config.js` and `.env` settings.
* [Server panel overview](../config/panel/) to set the bot up per server.
