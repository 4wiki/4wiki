---
hidden: true
tags:
  - tag: experimental
    primary: true
---

# Cosmetic querying

{% hint style="info" %}
This command is only available for the [untitled tag game wiki](https://dsc.gg/utgwiki) server.
{% endhint %}

{% include "../.gitbook/includes/experimental-feature-callout.md" %}

Chooses which wiki `/cosmetic` reads outfit names from. When someone looks up an outfit, 4wiki searches that wiki's pages, so the wiki must already be enabled for the server.

To use this feature, run `/cosmetic outfit name:<outfit>` to look up an outfit. Add `game` to filter by `Legacy` or `Recode`, and `ephemeral` to keep the reply private.

To find it in the admin panel, open **More features bundled here... → Cosmetic** (cosmetic server only, while `/cosmetic` is enabled).

## Fields

| Field                            | Type | What to put in it                                                               |
| -------------------------------- | ---- | ------------------------------------------------------------------------------- |
| **Wiki used for outfit lookups** | text | The short name of an existing wiki, lowercase. Defaults to `untitled-tag-game`. |

## Example

```
untitled-tag-game
```

The value is matched against the wikis saved for the server. An unknown wiki is rejected.

## Enabling the feature

Enable `/cosmetic` in `/panel` → **Commands**. It is only registered in the cosmetic server (`COSMETIC.guildId`).
