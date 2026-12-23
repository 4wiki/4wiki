# Wiki embedding

4wiki reads wiki markup in messages and answers with a page embed: the page
extract, a link and the wiki's identity.

To find it in the admin panel, open **Wiki configuration** - the wikis
available for embedding are managed there (see
[Wiki selection](../../../config/wiki-selection.md)).

## What embeds

`[[Page]]` and `{{Template}}` are parsed by the message parser and shown as
page embeds. `{{Name}}` expands to `Template:Name`, while `{{:Name}}` embeds the
main-namespace page and `{{:Help:Name}}` embeds `Help:Name`.

Interwiki links configured by the channel's wiki also work, for example
`[[wikipedia:Chicken]]` or `[[commons:Main page]]`. The bot reads the source
wiki's interwiki map and checks that the destination page exists before
building the embed. Prefixes from `config.js` take precedence over interwiki
prefixes.

## Example

```text
[[Main Page]]
{{Infobox}}
{{:Help:Contents}}
[[wikipedia:Chicken]]
```

`[[User:Name]]` and `[[User:Name/subpage]]` are covered in
[User embedding](user-embedding.md).
