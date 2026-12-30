---
hidden: true
tags:
  - tag: experimental
    primary: true
---

# Uploading files

{% hint style="info" %}
This feature is only available for the [Official DOORS Wiki](https://dsc.gg/doorswiki) Discord server.
{% endhint %}

{% include "../.gitbook/includes/experimental-feature-callout.md" %}

4wiki offers users to upload files directly from Discord and to the MediaWiki site. The file gets uploaded under a bot MediaWiki account.

To use this feature:

* Use slash command `/upload` in the upload server and attach the file in the form that opens.&#x20;
  * The optional `name` parameter sets the file name: use `-` to generate it automatically, and a `File:` prefix is removed.

## Configuration

In the server panel, administrators are able to control the limits for `/upload`: how long an upload waits for approval, how large one file and the whole upload may be, and how long a MediaWiki login is reused. It only affects the upload server.

To find it in the admin panel, open **More features bundled here... → Upload** (upload server only, while `/upload` is enabled).

### Fields

| Field                                 | Type    | What to put in it                                                  |
| ------------------------------------- | ------- | ------------------------------------------------------------------ |
| **Pending upload expiry (minutes)**   | integer | Positive number, at most 35791.                                    |
| **Max file size (MB)**                | integer | Positive number, at most 2048, and no larger than the total limit. |
| **Max total size (MB)**               | integer | Positive number, at most 2048.                                     |
| **MediaWiki session reuse (minutes)** | integer | Positive number. How long a login session is kept.                 |

### Example

The defaults are:

| Setting                 | Value      |
| ----------------------- | ---------- |
| Pending upload expiry   | 15 minutes |
| Max file size           | 100 MB     |
| Max total size          | 200 MB     |
| MediaWiki session reuse | 10 minutes |

All four values are required and are stored as milliseconds or bytes.

## Enabling the feature

Enable **Uploads** in `/panel` → **Customise features**, and enable the `/upload` command in **Commands**. The command is only registered in the upload server (`UPLOAD.guildId`), and needs `WIKI_BOT_USERNAME` / `WIKI_BOT_PASSWORD` (or per-wiki overrides) in `.env`.
