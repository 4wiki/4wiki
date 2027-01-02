<p align="center">
  <img src="https://files.catbox.moe/bbp2yn.png" width="500" alt="banner">
</p>

<h3 align="center">the Discord bot 4 cool wikis</h3>

<p align="center">
  <a href="https://discord.com/oauth2/authorize?client_id=1472272697798037524">Add to server</a>
</p>

4wiki is a Discord bot for wiki communities. It embeds MediaWiki pages, supports Roblox game cards, and lets each server configure its wikis, commands and background features with `/panel`.

## Documentation

The [documentation](https://github.com/4wiki/4wiki/tree/docs) contains the installation guide, configuration reference, server panel walkthrough, feature guides and deployment notes.

- [Install and start the bot](https://github.com/4wiki/4wiki/blob/docs/installation.md)
- [Configure deployment defaults](https://github.com/4wiki/4wiki/blob/docs/config/configuration.md)
- [Set up a server with `/panel`](https://github.com/4wiki/4wiki/blob/docs/config/panel/README.md)
- [Deployment and runtime details](https://github.com/4wiki/4wiki/blob/docs/dev/deployment.md)

For local development, install dependencies with `npm install`, create `.env` from `.env.example`, and start the bot with `npm start`. FFmpeg and ffprobe on `PATH` enable animated WebP thumbnails for page videos shorter than 10 seconds; `FFMPEG_PATH` and `FFPROBE_PATH` can point to nonstandard executable locations. The docs explain the requirements and configuration options.

## Recent Changes notifications

In a configured server, an administrator with **Manage Server** can use `/recent-changes add` to subscribe a text or announcement channel to a MediaWiki wiki URL or `api.php` URL. The bot needs **Manage Webhooks** in that destination. Use `/recent-changes list`, `/recent-changes set`, and `/recent-changes remove` to manage subscriptions. Each server can subscribe to up to 25 wikis, choose compact or embed messages, and filter by namespace IDs, usernames, change types, bot edits, or minor edits.

The background monitor polls the MediaWiki Action API once a minute and keeps wiki checkpoints, queued changes, delivery acknowledgements, and webhook credentials in `monitor/recent-changes/state.db`. Its SQLite schema is created or upgraded automatically at startup; back up this file with the same care as a secret because it contains webhook tokens. New subscriptions start from the latest change observed while they are added. Existing subscriptions replay undelivered changes after restarts, and a failed webhook delivery holds that wiki's checkpoint until retry succeeds. Discord does not offer an idempotency key for webhook messages, so a process or network failure after Discord accepts a message but before the acknowledgement is saved can result in a duplicate on retry.
