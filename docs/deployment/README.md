# Deployment

## Requirements

- Node.js 22.13.0 or newer
- FFmpeg and ffprobe on the `PATH` (or pointed at with `FFMPEG_PATH` /
  `FFPROBE_PATH`) if audio should be sent as voice messages
- A Discord application and bot token from the
  [Discord Developer Portal](https://discord.com/developers/applications)

For the first run, follow [Installation](../introduction/installation.md).

## Web server

`bot/server.js` starts a small Express web server so Instatus can check whether
the bot is active. It listens on `0.0.0.0` and uses `PORT` from `.env`, or port
`3000` when unset. Set `WEB_SERVER` to `false` to skip it; `PORT` is then not
required.

## Runtime data

Runtime state is kept out of git:

- `data/server-config.json` - per-server settings, written atomically.
- `data/backups/` - rotating copies of the settings file.
- `data/archive/` - settings of servers the bot has left.
- `monitor/*.json` - tracker state.

## Server-exclusive features

Some features stay exclusive even when a server enables them:

- `/upload` and the talk-page watcher run only in `UPLOAD.guildId`.
- `/cosmetic` runs only in `COSMETIC.guildId`.
- Discord scheduled events run only in `TRACKER.guildId`.

The Roblox `visitTracker`, `eventTracker` and `deletionWatch` are configurable
per server but default to `false`.

## Environment

Deployment-level values come from `.env` (see `.env.example`) and `config.js`.
Per-server values saved with `/panel` override `editMe[serverId]`, then
`editMe.default`, then the global `config.js` settings.

## Next steps

- [Configuration](../configuration/) for `config.js` and `.env` settings.
- [Server panel overview](../configuration/panel/) to set the bot up per server.
