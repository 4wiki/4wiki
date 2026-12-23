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

Open `.env` and set at least:

| Variable                                  | Purpose                                            |
| ----------------------------------------- | -------------------------------------------------- |
| `DISCORD_TOKEN`                           | Bot token from the Discord Developer Portal.       |
| `PORT`                                    | Port for the small web server. Defaults to `3000`. |
| `WIKI_BOT_USERNAME` / `WIKI_BOT_PASSWORD` | MediaWiki bot account used by `/upload`.           |

Optional Twitter/X watcher overrides (`TWITTER_WATCH_*`) are documented in `.env.example` itself.
{% endstep %}

{% step %}
#### Start the bot

```bash
npm start
```

`npm start` runs `index.js`. The web server is only started when `WEB_SERVER` is not `false`; in that case `PORT` is not required.
{% endstep %}

{% step %}
#### Set up your server

Invite the bot and run `/panel` in a server. A newly added server only has `/panel` until its first setting is saved - pick a wiki and enable what you need there.

<a href="../config/panel/" class="button primary">Server panel</a>
{% endstep %}
{% endstepper %}

## Next steps

* Read [Configuration](../config/configuration.md) for `config.js` and the `.env` settings.
* See [Deployment](../deploy/deployment.md) for requirements and runtime details.
