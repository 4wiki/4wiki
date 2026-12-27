---
hidden: false
tags:
  - tag: experimental
    primary: true
---

# Contribution heatmaps

{% include "../.gitbook/includes/experimental-feature-callout.md" %}

Contribution heatmaps show a user's daily editing activity from MediaWiki contribution data. They are enabled by default and can be controlled per server from `/panel` → **Features**.

Use `/heatmap` with a wiki and username to open a heatmap. The command also accepts an optional `ephemeral` setting to make the response visible only to you. Inline `[[heatmap:Username]]` syntax opens a heatmap for a user.

`/editcount` requires EditCountNeue and does not fall back to a heatmap. Heatmaps use MediaWiki's standard `list=usercontribs` API and do not require EditCountNeue or the ContributionScores extension. All activity grouping and period boundaries use UTC.

## Display

The heatmap plots daily activity and includes an intensity legend, total edits, active days, average edits per active day, and peak daily edits.

Available periods are **30 days** (default), **90 days**, **6 months**, **1 year** (365 days), and **All time**. Themes are **Light** and **Dark**, with Dark as the default. There is no timezone setting or editing-streak display.

## Configuration

Configure heatmaps from `/panel` → **Features** and `/panel` → **Miscellaneous bot settings...** → **Heatmaps**. Heatmap settings include:

| Setting | Default | Description |
| ------- | ------- | ----------- |
| **Enable heatmaps** | On | Turns heatmap access on or off. |
| **Default period** | 30 days | The period initially shown for a heatmap. |
| **Default theme** | Dark | The initial light or dark appearance. |
| **Cross-wiki support** | On | Enables heatmap support across wikis. |
| **Namespace filtering** | Off | Filters contributions by namespace when enabled. |
| **Maximum history** | 5,000 revisions | Caps the revisions used to build a heatmap. Set a value from 100 to 20,000. |
| **Sample server profile picture for palette** | Off | Uses the bot's server profile picture to sample an accent color. If the picture is unavailable, the palette falls back to green. |
| **Background color** | Empty | Sets a custom background color. Leave it empty to use an automatic accent-tinted background. |

The maximum history can truncate older activity, especially for longer periods. Results can also be limited by MediaWiki API limits or rights, wiki availability, and the configured cap.
