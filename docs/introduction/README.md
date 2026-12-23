---
description: >-
  A Discord bot for wiki communities - it embeds MediaWiki pages and Roblox
  games, and every server configures its own wikis, commands and features with
  /panel.
layout:
  width: wide
  title:
    visible: false
  description:
    visible: true
  tableOfContents:
    visible: false
  outline:
    visible: false
  pagination:
    visible: true
  metadata:
    visible: false
  tags:
    visible: true
  actions:
    visible: false
  anchors:
    visible: false
---

# 4wiki documentation

<button type="button" class="button primary" data-action="ask" data-icon="gitbook-assistant">Ask a question...</button>

<button type="button" class="button secondary" data-action="ask" data-query="How do I get started with 4wiki?" data-icon="rocket-launch">Get started</button><button type="button" class="button secondary" data-action="ask" data-query="How do I configure 4wiki?" data-icon="gear">Configure</button><button type="button" class="button secondary" data-action="ask" data-query="What commands does 4wiki have?" data-icon="terminal">Commands</button><button type="button" class="button secondary" data-action="ask" data-query="How do I contribute to 4wiki?" data-icon="code-pull-request">Contribute</button>

<table data-view="cards"><thead><tr><th></th><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><h4><i class="fa-book" style="color:$primary;">:book:</i></h4></td><td><strong>Guide</strong></td><td>Install the bot, configure it, and learn the server panel.</td><td><a href="getting-started.md">getting-started.md</a></td></tr><tr><td><h4><i class="fa-terminal" style="color:$primary;">:terminal:</i></h4></td><td><strong>Reference</strong></td><td>Slash commands, background features and deployment notes.</td><td><a href="https://app.gitbook.com/o/uptz8xxfvpb01HgqUtHb/s/GWiLHorIsQyp6O1VXTqr/">Commands and features</a></td></tr><tr><td><h4><i class="fa-code" style="color:$primary;">:code:</i></h4></td><td><strong>Contributing</strong></td><td>Code layout, running the bot locally, tests and style.</td><td><a href="https://app.gitbook.com/o/uptz8xxfvpb01HgqUtHb/s/6DJMPDMzofjrhYtIsNUL/">Development</a></td></tr></tbody></table>

{% columns %}
{% column width="50%" %}
## New here?

Install 4wiki, run `/panel` to pick a wiki, then read [Configuration](https://app.gitbook.com/o/uptz8xxfvpb01HgqUtHb/s/JboUJLZMscwiD0NxIMYq/) when you want to tune the deployment defaults.

{% hint style="info" icon="sparkle" %}
**Pick your wiki first**

Tell the assistant what your community covers and it points you at the right settings.

<button type="button" class="button primary" data-action="ask" data-icon="gitbook-assistant">What is your community about?</button>
{% endhint %}

{% hint style="warning" icon="life-ring" %}
**Need some help?**

Troubleshoot common issues or ask for help.

<details>

<summary>The bot does not answer slash commands</summary>

Check that the bot is online and was invited with the `applications.commands` scope.

A newly added server only has `/panel` until its first setting is saved.

</details>

<details>

<summary>Embeds show an error instead of the wiki page</summary>

Check the wiki name or shortcut, and make sure the page exists on that wiki.

Use `/panel` to review the wikis saved for the server.

</details>

<details>

<summary>Audio is not sent as a voice message</summary>

Install FFmpeg and ffprobe, or point `FFMPEG_PATH` / `FFPROBE_PATH` at them.

</details>

<details>

<summary>`npm start` fails on startup</summary>

Check that `.env` has a valid `DISCORD_TOKEN`, and that Node.js 22.13.0 or newer is installed.

</details>

<button type="button" class="button primary" data-action="ask" data-icon="gitbook-assistant">Explain what's happening...</button>
{% endhint %}

With 4wiki running, use the Guide for setup and the Reference for commands.

<a href="getting-started.md" class="button primary" data-icon="book-open">Guide</a> <a href="https://app.gitbook.com/o/uptz8xxfvpb01HgqUtHb/s/GWiLHorIsQyp6O1VXTqr/" class="button secondary" data-icon="terminal">Reference</a>
{% endcolumn %}

{% column width="50%" %}
{% stepper %}
{% step %}
#### Install 4wiki

Clone the repository, install dependencies and create your environment file.

{% code overflow="wrap" %}
```bash
git clone https://github.com/4wiki/4wiki.git
cd 4wiki
npm install
cp .env.example .env
```
{% endcode %}

<a href="installation.md" class="button primary">Installation guide</a><a href="https://github.com/4wiki/4wiki" class="button secondary">GitHub</a>
{% endstep %}

{% step %}
#### Start the bot

Set `DISCORD_TOKEN` in `.env`, then run the bot. Node.js 22.13.0 or newer is required.

{% code overflow="wrap" %}
```bash
npm start
```
{% endcode %}
{% endstep %}

{% step %}
#### Set up your server

Invite the bot and run `/panel` in your server. A newly added server only has `/panel` until its first setting is saved - pick a wiki and enable what you need there.

<a href="../configuration/server-panel-overview/" class="button primary">Server panel</a>
{% endstep %}
{% endstepper %}
{% endcolumn %}
{% endcolumns %}

***

<h3 align="center">From first install to a healthy server</h3>

<p align="center">Follow it end to end, or pick up where you left off.</p>

<table data-card-wrap="false" data-view="cards"><thead><tr><th><select><option value="install" label="INSTALL" color="blue"></option><option value="setup" label="SET UP" color="blue"></option><option value="configure" label="CONFIGURE" color="blue"></option><option value="maintain" label="MAINTAIN" color="blue"></option></select></th><th></th><th></th><th></th><th></th><th></th><th></th><th></th></tr></thead><tbody><tr><td><span data-option="install">INSTALL</span></td><td><h4>Get the bot running</h4></td><td>Clone it, fill in the environment file, start it.</td><td><a data-mention href="getting-started.md">Getting started</a></td><td><a data-mention href="installation.md">Installation</a></td><td><a data-mention href="../configuration/README.md">Configuration</a></td><td><a data-mention href="../deployment/README.md">Deployment</a></td><td><a data-mention href="https://github.com/4wiki/4wiki">GitHub</a></td></tr><tr><td><span data-option="setup">SET UP</span></td><td><h4>Prepare your server</h4></td><td>Pick a wiki and enable what you need.</td><td><a data-mention href="../configuration/server-panel-overview/README.md">Server panel overview</a></td><td><a data-mention href="../configuration/server-panel-overview/wiki-configuration.md">Wiki configuration</a></td><td><a data-mention href="../configuration/server-panel-overview/permissions.md">Permissions</a></td><td><a data-mention href="../configuration/server-panel-overview/user-lookup.md">User lookup</a></td><td><a data-mention href="../configuration/server-panel-overview/appearance.md">Appearance</a></td></tr><tr><td><span data-option="configure">CONFIGURE</span></td><td><h4>Tune the features</h4></td><td>Trackers, watchers, games and uploads.</td><td><a data-mention href="../configuration/server-panel-overview/trackers-and-watchers.md">Trackers and watchers</a></td><td><a data-mention href="../configuration/server-panel-overview/game-shortcuts.md">Game shortcuts</a></td><td><a data-mention href="../configuration/server-panel-overview/upload.md">Upload</a></td><td><a data-mention href="../configuration/server-panel-overview/contribs.md">Contribs</a></td><td><a data-mention href="../configuration/server-panel-overview/cosmetic.md">Cosmetic</a></td></tr><tr><td><span data-option="maintain">MAINTAIN</span></td><td><h4>Keep it healthy</h4></td><td>Move settings, fix problems, keep building.</td><td><a data-mention href="../configuration/server-panel-overview/troubleshooting.md">Troubleshooting</a></td><td><a data-mention href="../configuration/server-panel-overview/config-transfer.md">Export, import and reset</a></td><td><a data-mention href="../commands/README.md">Commands and features</a></td><td><a data-mention href="../deployment/README.md">Deployment</a></td><td><a data-mention href="../development/README.md">Development</a></td></tr></tbody></table>

***

## About the project

These docs are for server admins setting the bot up, and for developers working on it. 4wiki runs on Node.js 22.13.0 or newer and is released under the MIT license. It talks to Discord, MediaWiki wikis and Roblox.

<h2 align="center">Built for wiki communities</h2>

<p align="center">Join in: read the source, report an issue, or send your first pull request.</p>

<table data-card-size="large" data-view="cards"><thead><tr><th></th><th></th><th></th><th></th><th data-hidden data-card-cover data-type="files"></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><h4><i class="fa-github">:github:</i></h4></td><td><strong>GitHub</strong></td><td>The bot is open source and built for wiki communities. Head to the repository to read the code or open an issue.</td><td><a href="https://github.com/4wiki/4wiki" class="button secondary">Open GitHub</a></td><td></td><td><a href="https://github.com/4wiki/4wiki">https://github.com/4wiki/4wiki</a></td></tr><tr><td><h4><i class="fa-code-pull-request">:code-pull-request:</i></h4></td><td><strong>Contributing</strong></td><td>Code layout, running the bot locally, tests and style - everything for your first PR.</td><td><a href="https://app.gitbook.com/o/uptz8xxfvpb01HgqUtHb/s/6DJMPDMzofjrhYtIsNUL/" class="button secondary">Development guide</a></td><td></td><td><a href="https://app.gitbook.com/o/uptz8xxfvpb01HgqUtHb/s/6DJMPDMzofjrhYtIsNUL/">Development</a></td></tr></tbody></table>
