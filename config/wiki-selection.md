---
description: Which wikis a server can use, and how 4wiki chooses one for a message.
---

# Wiki selection

## Configuring wikis in the panel

The **Wiki configuration** modal manages which wikis the server can use. It has four parts: the default wiki select, the wiki map, the wiki catalogue as JSON, and a removal field. All four are validated together, so an error in any field leaves the saved configuration untouched.

To find it in the admin panel, open **Wiki configuration**.

### Default wiki

The select sets the wiki used when no channel mapping matches. Its description shows the wiki's address.

* If a new wiki is added with `"default": true` in [the JSON](wiki-selection.md#wikis-json) and the select still shows the current default, the new wiki becomes the default.
* However, a choice in the select wins over `"default": true`.

{% hint style="info" %}
Recommended method: save a newly added wiki first, reopen the editor, then select it as default.
{% endhint %}

### Wiki map

Wiki maps are an optional way to make specific channels have different default wikis. This is useful for wiki servers which focus on multiple wiki sites.&#x20;

Maps a Discord channel or category ID to a wiki. One entry per line:

```
<channel/category ID>: Wiki name,
123456789012345678: Doors,
987654321098765432: Untitled Tag Game
```

* The left side is a Discord channel or category ID (17-20 digits).
* The right side is a wiki **name** or **prefix**. Names are matched case-insensitively; if two wikis share a name, use the exact capitalisation.
* The placeholder `000000000000000000: Wiki Name` is ignored when submitted unchanged.
* An empty field clears the map.
* A mapped wiki must already be in the catalogue. Add it in the JSON field in the same save, or save it first.

### Wikis (JSON)

This field is prefilled with the whole catalogue in a loose JSON format. It adds new wikis and updates existing ones. You rarely need to type the whole object: unquoted keys and values, missing commas and trailing commas are all accepted, and `https://` may be left off URL fields.

Each entry describes one wiki:

| Field         | Type               | Required | What to put in it                                                                              |
| ------------- | ------------------ | -------- | ---------------------------------------------------------------------------------------------- |
| Entry name    | text               | yes      | A label for the wiki. For a new wiki this is all you type; 4wiki derives the rest from `name`. |
| `name`        | text               | no       | Display name. Defaults to the entry name. Two wikis cannot share a name.                       |
| `baseUrl`     | text (URL)         | yes      | The wiki's address, without a trailing slash.                                                  |
| `apiEndpoint` | text (URL)         | no       | Full `api.php` URL. Discovered from `baseUrl` when omitted.                                    |
| `articlePath` | text (URL)         | no       | URL used to open articles. Discovered from `baseUrl` when omitted.                             |
| `prefix`      | text               | no       | Short prefix for inline links such as `[[p:Page]]`. Defaults to the lowercased name.           |
| `emoji`       | text (emoji ID)    | no       | Custom emoji ID shown on the wiki's buttons.                                                   |
| `default`     | checkbox (boolean) | no       | `true` makes it the default wiki, unless the select chooses another.                           |

#### Example: add a minimal wiki

```
my-wiki:
  name: My Wiki
  baseUrl: https://mywiki.example
  prefix: myw
```

The bot looks for the MediaWiki API at `https://mywiki.example/api.php` and `https://mywiki.example/w/api.php`. If neither answers, the save fails with "Could not find the MediaWiki API" and you must fill in the two fields below.

#### Example: add a wiki with explicit endpoints

```
my-wiki:
  name: My Wiki
  baseUrl: https://mywiki.example
  apiEndpoint: https://mywiki.example/w/api.php
  articlePath: https://mywiki.example/wiki/
  prefix: myw
  emoji: 123456789012345678
```

`articlePath` is normalized: a trailing `/` is added unless the path contains `?` or ends with `=`.

#### Example: update a wiki and make it default

```
My Wiki:
  baseUrl: https://new.example
  default: true
```

An entry is matched to an existing wiki by name (case-insensitive) or by its existing label, so an update does not create a duplicate.

#### Prefix rules

The prefix is what `[[prefix:Page]]` uses.

* It must start with a letter and contain only letters, numbers, `_` and `-`.
* It must be unique in the server; two wikis cannot share one.
* Keep it short, around five characters or fewer.
* If omitted, it is built from the name: lowercase, invalid characters removed, and a leading `w` added when it would not start with a letter.

### Remove wikis

Comma-separated wiki names:

```
Old Wiki, DOORS Wiki
```

* A single value that matches a wiki name exactly is treated as one name, even if it contains a comma.
* At least one wiki must remain; removing everything fails with "At least one wiki is required."

{% hint style="danger" %}
Removing a wiki takes it out of the catalogue. Update any channel mapping or default that still points at it.
{% endhint %}

## Configuration in config.js

Each channel can be mapped to a wiki with `WIKI_MAP`. Without a match, the wiki marked `default: true` is used; if none is marked, the first wiki is used. A server can replace its map with the **Wiki configuration** editor in `/panel` (see [Wiki map](wiki-selection.md#wiki-map)).

### Adding a wiki in config.js

Add its entry to `WIKIS`, then update `WIKI_MAP` or any status messages that should mention it. Discord channel, category and emoji IDs can be copied with Discord's Developer Mode. Emoji values are optional.

#### Example: add a wiki and map channels to it

```js
const WIKIS = {
    "wikipedia-en": {
        name: "English Wikipedia",
        baseUrl: "https://en.wikipedia.org",
        apiEndpoint: "https://en.wikipedia.org/w/api.php",
        articlePath: "https://en.wikipedia.org/wiki/",
        prefix: "wikipedia",
        default: true
    },
    "example-wiki": {
        name: "Example Wiki",
        baseUrl: "https://wiki.example.com",
        apiEndpoint: "https://wiki.example.com/w/api.php",
        articlePath: "https://wiki.example.com/wiki/",
        prefix: "example",
        emoji: "123456789012345678"
    }
};

const WIKI_MAP = {
    "123456789012345678": "example-wiki", // a channel ID
    "987654321098765432": "wikipedia-en"  // a category ID
};
```

`emoji` is optional, and `default: true` marks the fallback wiki when a channel has no mapping.

## Common error messages

| Message                                                                            | Fix                                                                      |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `Unknown wiki name(s): … Add them with Add wiki first.`                            | The wiki map references a wiki that is not in the catalogue.             |
| `The prefix … is already used by another wiki in this server.`                     | Pick another prefix.                                                     |
| `…: baseUrl must be an http(s) URL.`                                               | Start the address with `https://` or `http://`.                          |
| `Could not find the MediaWiki API for … Add apiEndpoint and articlePath manually.` | Fill in both fields from the wiki's `/api.php` and article URL.          |
| `…: apiEndpoint must be an http(s) URL.`                                           | Use the full API URL.                                                    |
| `…: articlePath must be an http(s) URL.`                                           | Use the full article URL.                                                |
| `A wiki named … already exists.`                                                   | Update the existing entry instead of adding a second one with that name. |
| `More than one wiki is named like …; use the exact capitalisation.`                | Use the exact name.                                                      |
| `… does not exist` / `… is already removed`                                        | Check the name in the removal field.                                     |
| `At least one wiki is required.`                                                   | Keep one wiki in the catalogue.                                          |
