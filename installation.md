# Installation

{% stepper %}
{% step %}
#### Clone the repository

```bash
git clone https://github.com/4wiki/4wiki.git
cd 4wiki
```
{% endstep %}

{% step %}
#### Install dependencies

```bash
npm install
```
{% endstep %}

{% step %}
#### Create the environment file

```bash
cp .env.example .env
```

Open `.env` and set the required Discord bot token:

| Variable        | Purpose                                      |
| --------------- | -------------------------------------------- |
| `DISCORD_TOKEN` | Bot token from the Discord Developer Portal. |

`PORT` defaults to `3000` when the status web server is enabled. `/upload` also needs a MediaWiki bot account; `WIKI_BOT_USERNAME` and `WIKI_BOT_PASSWORD` are only needed when that feature is deployed. Optional Twitter/X watcher overrides (`TWITTER_WATCH_*`) are documented in `.env.example`.
{% endstep %}

{% step %}
#### Start the bot

```bash
npm start
```

`npm start` runs `index.js`. When `WEB_SERVER` is enabled, the status web server listens on `PORT` (default `3000`); set `WEB_SERVER=false` to disable it.
{% endstep %}

{% step %}
#### Set up your server

Invite the bot and run `/panel` in a server. A newly added server only has `/panel` until its first setting is saved. Choose a default wiki in **Wiki configuration** and save; built-in wikis are enabled until a server saves its own wiki list. Then enable the commands and features you want.

<a href="config/panel/" class="button primary">Server panel</a>
{% endstep %}
{% endstepper %}

## Next steps

* Read [Configuration](config/configjs.md) for `config.js` and the `.env` settings.
* See [Deployment](dev/deployment.md) for requirements and runtime details.
