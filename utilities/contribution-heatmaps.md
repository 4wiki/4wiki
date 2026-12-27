---
hidden: true
tags:
  - tag: experimental
    primary: true
---

# Contribution heatmaps

{% include "../.gitbook/includes/experimental-feature-callout.md" %}

Contribution heatmaps show a user's daily editing activity from MediaWiki contribution data. They are off by default and are configured per server in `/panel` → **Miscellaneous bot settings...** → **Heatmaps**.

Anyone permitted to use `/editcount` can view the username they supply. When heatmaps are enabled and the wiki is eligible under the server's cross-wiki setting, `[[Special:EditCount/Username]]` renders the heatmap graph directly. The default wiki remains eligible when cross-wiki support is off. If EditCountNeue is available, the graph includes the edit-count card too, with a back control. If heatmaps are off or the wiki is ineligible, the inline special page keeps its existing EditCountNeue card behavior.

The `/editcount` command also adds a **User's heatmap** button when EditCountNeue is available and the wiki is eligible. If heatmaps are enabled and the wiki is eligible, `/editcount` displays the heatmap directly whenever EditCountNeue availability is not confirmed true, including when the availability check is unavailable.

Heatmaps use MediaWiki's standard `list=usercontribs` API. They do not require EditCountNeue or the ContributionScores extension. All activity grouping and period boundaries use UTC.

## Display

The heatmap plots daily activity and includes an intensity legend, total edits, active days, average edits per active day, and peak daily edits.

Available periods are **30 days** (default), **90 days**, **6 months**, **1 year** (365 days), and **All time**. Themes are **Light** and **Dark**, with Dark as the default. There is no timezone setting or editing-streak display.

## Configuration

Open `/panel` → **Miscellaneous bot settings...** → **Heatmaps**. The modal controls:

| Setting | Default | Description |
| ------- | ------- | ----------- |
| **Enable heatmaps** | Off | Turns on heatmap access from `/editcount`. |
| **Default period** | 30 days | The period initially shown for a heatmap. |
| **Default theme** | Dark | The initial light or dark appearance. |
| **Cross-wiki support** | On | Enables heatmap support across wikis. |
| **Namespace filtering** | Off | Filters contributions by namespace when enabled. |
| **Maximum history** | 5,000 revisions | Caps the revisions used to build a heatmap. Set a value from 100 to 20,000. |
| **Sample server profile picture for palette** | Off | Uses the bot's server profile picture to sample an accent color. If the picture is unavailable, the palette falls back to green. |

The maximum history can truncate older activity, especially for longer periods. Results can also be limited by MediaWiki API limits or rights, wiki availability, and the configured cap.
