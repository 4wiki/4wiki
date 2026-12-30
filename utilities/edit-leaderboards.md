# Edit leaderboards

4wiki is integrated with the ContributionScores MediaWiki extension. It allows you to view top editors over the range of the past 7 days, 30 days, and all time.

{% hint style="warning" %}
The [ContributionScores extension](https://www.mediawiki.org/wiki/Extension:Contribution_Scores) must be installed and enabled on the wiki.
{% endhint %}

Edit leaderboards showcase two numbers: score numbers and edit numbers:

* The first number is a score, which is crafted by the extension under the formula $$unique pages edited + 2 × √(total edits − unique pages edited)$$ .
* The second number with the :pencil2: emoji showcases number of edits (revisions) counted for the selected period.

<figure><img src="../.gitbook/assets/image (11).png" alt="" width="313"><figcaption><p>Edit leaderboard for Fischipedia under the Goggobite<br>Stacked Cousin's persona. In this case, Krophyr<br>has a score of 159 with 220 edits during this period.</p></figcaption></figure>

To use this feature, there are multiple ways:

* Use `/contribs wiki:<wiki>` with the required `wiki` parameter
  * Add `category` for `Last 7 days`, `Last 30 days` or `All time`
  * Add `ephemeral` to keep the reply private.
* Use inline `[[Special:ContributionScores]]` syntax. At the moment, it only supports the 7 days category unlike the slash command.

## Configuration

Server admins have the ability to change the emoji shown for the score number. The emoji is only visual: the scores themselves come from the wiki's ContributionScores extension.

To find it in the admin panel, open **More features bundled here... → Contribs** (while the contribution score feature is enabled).

### Fields

| Field              | Type            | What to put in it                                                                                      |
| ------------------ | --------------- | ------------------------------------------------------------------------------------------------------ |
| **Score emoji ID** | text (emoji ID) | A custom emoji mention such as `<:star:123456789012345678>` or its numeric ID. Empty uses the default. |

### Example

```
<:star:123456789012345678>
```

The bare ID `123456789012345678` works too.

## Enabling the feature

Enable **Contribution score leaderboard** in `/panel` → **Customise features**, and enable the `/contribs` command in **Commands**. The wiki must have the ContributionScores extension.
