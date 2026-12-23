# WikiGuy documentation

WikiGuy (the `4wiki` bot) is a Discord bot for wiki communities. It embeds
MediaWiki pages and Roblox games in Discord, and every server configures its
own wikis, commands and features with `/panel`.

These docs are for server admins setting the bot up, and for developers working
on it.

## New here?

1. [Install the bot](../getting-started/installation.md) or invite it to a server.
2. Run `/panel` in the server to pick a wiki and enable what you need.
3. Read [Configuration](../configuration/README.md) when you want to tune the
   deployment defaults.

## Browse the docs

### Guide

| Page | What you will find |
| --- | --- |
| **Introduction** | This page: what the bot does and where to go next. |
| [Getting started](../getting-started/README.md) | Requirements, installation and the first run. |
| [Configuration](../configuration/README.md) | `config.js`, `.env`, per-server precedence and the main settings. |
| [Wikis and shortcuts](../configuration/wikis-and-shortcuts.md) | Wikilinks, interwiki links, choosing a wiki and game shortcuts. |
| [Server panel](../server-panel/README.md) | `/panel`: profile, commands, features, watchers, trackers, backups and config import/export. |

### Reference

| Page | What you will find |
| --- | --- |
| [Commands and features](../commands/README.md) | Slash commands, background features and inline syntax. |
| [Deployment](../deployment/README.md) | Web server, runtime data and server-exclusive features. |

### Contributing

| Page | What you will find |
| --- | --- |
| [Development](../development/README.md) | Code layout, running the bot locally, tests and style. |

## Common tasks

- **Set up a new server** - open [Server panel](../server-panel/README.md) and
  save a default wiki first.
- **Add or change a wiki** - see
  [Wikis and shortcuts](../configuration/wikis-and-shortcuts.md).
- **Send audio as a voice message** - see
  [Commands and features](../commands/README.md).
- **Run the bot yourself** - start at
  [Installation](../getting-started/installation.md).
- **Change tracker or watcher behaviour** - see
  [Server panel](../server-panel/README.md) and
  [Deployment](../deployment/README.md).

## About the project

WikiGuy runs on Node.js 22.13.0 or newer and is released under the MIT license.
It talks to Discord, MediaWiki wikis and Roblox.
