# Contribution leaderboards

Sets the emoji shown next to contribution scores in `/contribs` leaderboards.
The emoji is only visual: the scores themselves come from the wiki's
ContributionScores extension.

{% hint style="warning" %}
The [ContributionScores extension](https://www.mediawiki.org/wiki/Extension:Contribution_Scores) must be installed and enabled on the wiki.
{% endhint %}

To find it in the admin panel, open **More features bundled here... → Contribs** (while the contribution score feature is enabled).

## Fields

| Field | Type | What to put in it |
| --- | --- | --- |
| **Score emoji ID** | text (emoji ID) | A custom emoji mention such as `<:star:123456789012345678>` or its numeric ID. Empty uses the default. |

## Example

```text
<:star:123456789012345678>
```

The bare ID `123456789012345678` works too.

## Enabling the feature

Enable **Contribution score leaderboard** in `/panel` → **Customise features**,
and enable the `/contribs` command in **Commands**. The wiki must have the
ContributionScores extension.

## Using the command

`/contribs wiki:<wiki>` shows the scores. Add `category` for `Last 7 days`,
`Last 30 days` or `All time`, and `ephemeral` to keep the reply private.
