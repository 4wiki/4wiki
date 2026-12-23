# Installation

This page covers the requirements and the first run.

## Requirements

- Node.js 22.13.0 or newer
- FFmpeg and ffprobe on the `PATH` (or pointed at with `FFMPEG_PATH` /
  `FFPROBE_PATH`) if audio should be sent as voice messages
- A Discord application and bot token from the
  [Discord Developer Portal](https://discord.com/developers/applications)

## 1. Clone the repository

```bash
git clone https://github.com/4wiki/4wiki.git
cd 4wiki
```

## 2. Install dependencies

```bash
npm install
```

## 3. Create the environment file

```bash
cp .env.example .env
```

Open `.env` and set at least:

| Variable | Purpose |
| --- | --- |
| `DISCORD_TOKEN` | Bot token from the Discord Developer Portal. |
| `PORT` | Port for the small web server. Defaults to `3000`. |
| `WIKI_BOT_USERNAME` / `WIKI_BOT_PASSWORD` | MediaWiki bot account used by `/upload`. |

Optional Twitter/X watcher overrides (`TWITTER_WATCH_*`) are documented in
`.env.example` itself.

## 4. Start the bot

```bash
npm start
```

`npm start` runs `index.js`. The web server is only started when `WEB_SERVER`
is not `false`; in that case `PORT` is not required.

## Next steps

- Read [Configuration](../configuration/README.md) for `config.js` and the
  `.env` settings.
- Invite the bot and run `/panel` in a server to set it up. A newly added server
  only has `/panel` until its first setting is saved.
