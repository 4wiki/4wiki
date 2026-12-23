# Wikis and shortcuts

## Wikilinks

`[[Page]]` and `{{Template}}` are parsed by the message parser and shown as
page embeds. `{{Name}}` expands to `Template:Name`, while `{{:Name}}` embeds the
main-namespace page and `{{:Help:Name}}` embeds `Help:Name`.

Interwiki links configured by the channel's wiki also work, for example
`[[wikipedia:Chicken]]` or `[[commons:Main page]]`. The bot reads the source
wiki's interwiki map and checks that the destination page exists before
building the embed. Prefixes from `config.js` take precedence over interwiki
prefixes.

`[[User:Name]]` shows a user profile and `[[User:Name/subpage]]` embeds a user
subpage.

## Choosing the wiki

Each channel can be mapped to a wiki with `WIKI_MAP`. Without a match, the wiki
marked `default: true` is used; if none is marked, the first wiki is used. A
server can replace its map with the **Wiki configuration** editor in `/panel`.

## Game shortcuts

`GAME_SHORTCUTS` maps names to Roblox place IDs or game links:

```js
{ "crossroads": 1818 }
```

Then `[[game:crossroads]]` and `/game crossroads` both work. A name that is not
a shortcut is searched on Roblox and the first result is shown. Servers can
override the list with **Game shortcuts** in `/panel`.

## Adding a wiki

Add its entry to `WIKIS`, then update `WIKI_MAP` or any status messages that
should mention it. Discord channel, category and emoji IDs can be copied with
Discord's Developer Mode. Emoji values are optional.
