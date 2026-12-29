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
