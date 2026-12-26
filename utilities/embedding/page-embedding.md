# Page embedding

4wiki reads wiki markup in messages and answers with a page embed: the page extract, a link and the wiki's identity.

To find it in the admin panel, open **Wiki configuration** - the wikis available for embedding are managed there (see [Wiki selection](../../config/wiki-selection.md)).

## What embeds

`[[Page]]` and `{{Template}}` are parsed by the message parser and shown as page embeds. `{{Name}}` expands to `Template:Name`, while `{{:Name}}` embeds the main-namespace page and `{{:Help:Name}}` embeds `Help:Name`.

{% include "../../.gitbook/includes/interwiki-links-configured-....md" %}

When embedding a page, users can also edit their message to embed different pages. For example, when a message is sent as `[[A]]`, the bot outputs `[[A]]`. If the message is edited to `[[B]]`, the bot edits the message and outputs `[[B]]`.

## Embed a page

Use the following syntax to embed a page:

```
[[Page name]]
{{:Page name}}
```

The colon (`:`) tells the bot to embed a page from the main namespace instead of looking for a template.

For example:

```
[[Doors]]
```

This embeds the `Doors` page.

<figure><img src="../../.gitbook/assets/image (9).png" alt=""><figcaption><p>Death Effects page being transcluded</p></figcaption></figure>

You can also specify a namespace:

```
[[Help:Contents]]
```

This embeds the `Help:Contents` page.

### Embed a subpage

You can embed a subpage by specifying its full page title:

```
[[User:Username/Subpage]]
```

For example:

```
[[User:Example/Statistics]]
```

This embeds the `User:Example/Statistics` page.

## Embed a section

To embed a section, use its page name followed by the section name with a hashtag:

```
[[Help:Contents#Editing]]
```

This embeds the `Help:Contents` page under the `Editing` section.

### Embed a gallery

If a section contains a gallery, it will embed up to 9 images in the gallery. To do so, use the same syntax to embed a section.

<figure><img src="../../.gitbook/assets/image.png" alt="" width="375"><figcaption><p>Gallery section transcluded from the Gearshock Beach page<br>under Wiki Guy persona</p></figcaption></figure>

## Embed a category

To embed a category, use its name with the `Category:` prefix:

```
[[Category:Stubs]]
```

This embeds the `Stubs` category.

<figure><img src="../../.gitbook/assets/image (3).png" alt="" width="563"><figcaption><p>Stubs category transcluded under Mandrake persona</p></figcaption></figure>

## Embed a template

To embed a template, use its name without a namespace prefix:

```
{{Template name}}
```

The bot resolves the name to the `Template:` namespace.

For example:

```
{{Infobox}}
```

This embeds the `Template:Infobox` page.

You can also specify the namespace explicitly:

```
{{Template:Infobox}}
```

Both syntaxes embed the same page.

<figure><img src="../../.gitbook/assets/image (10).png" alt=""><figcaption><p>Template:Stub button being sent</p></figcaption></figure>

## Embed a file

For file embedding, use normal linking with the File: namespace. Behaviour varies based on file extension.

For example:

```
[[File:The Rock.jpg]]
```

Link buttons use the wiki's configured emoji when one is set. For page links, a title or page extract containing `Bucket:` uses the bucket emoji instead. File links use the configured wiki emoji, or 🔊 for audio files and 📁 for other files when no wiki emoji is set.

<figure><img src="../../.gitbook/assets/image (1).png" alt="" width="245"><figcaption><p>The Rock.jpg transcluded under<br>Goggofang persona</p></figcaption></figure>

Audio files (`mp3`, `wav`, `ogg` and other audio types) are converted to Opus with FFmpeg and sent as Discord voice messages when **Voice messages** is enabled. If FFmpeg/ffprobe is unavailable or the feature is disabled, the bot posts the usual file card instead.

For message links, the voice message is sent first and the file button follows in a separate message; slash-command replies show the button first, then send the voice message. A voice message cannot carry the file button as a component.

{% hint style="warning" %}
The bot needs permission to send voice messages. To disable voice messages, uncheck this feature in the [Features modal](../../config/commands-and-features.md#background-features).
{% endhint %}

<figure><img src="../../.gitbook/assets/image (2).png" alt="" width="317"><figcaption></figcaption></figure>

## Embed something random

### Random page

For the bot to output a random page, use either the `/random` slash command or embed the Special:Random page:

```
[[Special:Random]]
```

<figure><img src="../../.gitbook/assets/image (4).png" alt="" width="563"><figcaption><p>A subpage being transcluded under the Goggofang persona</p></figcaption></figure>

#### Random root page

For the bot to output a random page excluding subpages, set the `rootpage` parameter in `/random` to `true` or embed the Special:Randomrootpage page:

```
[[Special:Randomrootpage]]
```

<figure><img src="../../.gitbook/assets/image (5).png" alt="" width="563"><figcaption><p>Random page being selected under the Stella Guardia persona</p></figcaption></figure>

### Random redirect

For the bot to output a random redirect page, set the `redirect` parameter in `/random` to `true` or embed the Special:RandomRedirect page:

```
[[Special:RandomRedirect]]
```

<figure><img src="../../.gitbook/assets/image (7).png" alt="" width="563"><figcaption><p>Plaza redirect page being transcluded to the destination page under Goggofang persona</p></figcaption></figure>

### Random category

For the bot to output a random page under a category, select a category in the `category` parameter in `/random` or embed the Special:RandomInCategory page:

```
[[Special:RandomInCategory/Category]]
```

<figure><img src="../../.gitbook/assets/image (8).png" alt="" width="563"><figcaption><p>Shamrock Rod page being chosen after selecting a random page in the<br>FIshing Rods category under Goggofang persona</p></figcaption></figure>

## Example

| Syntax                                                              | Behaviour                                          |
| ------------------------------------------------------------------- | -------------------------------------------------- |
| `{{Name}}`                                                          | Embeds `Template:Name`.                            |
| <p><code>[[Name]]</code></p><p><code>{{:Name}}</code></p>           | Embeds the main-namespace page `Name`.             |
| <p><code>[[Help:Name]]</code></p><p><code>{{:Help:Name}}</code></p> | Embeds `Help:Name`.                                |
| `[[User:Name]]`                                                     | Displays the [user's profile](user-embedding.md).  |
| `[[User:Name/subpage]]`                                             | Embeds the specified user subpage.                 |
| `[[File:Example.mp3]]`                                              | Embeds an audio message.                           |
| `[[File:Example.png]]`                                              | Embeds an image.                                   |
| `[[wikipedia:Chicken]]`                                             | Embeds the chicken article from English Wikipedia. |

## Requirements

Inline wiki syntax must be enabled for the server. Server administrators can manage this feature through the **Customise features** section of `/panel`.

If inline text parsing is disabled, the bot won't process page-embedding syntax in regular messages.

## Related

{% content-ref url="user-embedding.md" %}
[user-embedding.md](user-embedding.md)
{% endcontent-ref %}
