# Contribution heatmaps

Contribution heatmaps show a user's daily editing activity from MediaWiki contribution data.

<figure><img src="../.gitbook/assets/image (22).png" alt=""><figcaption><p>Contribution activity for Splatched in Fischipedia</p></figcaption></figure>

They are enabled by default and can be controlled per server from `/panel` → **Features** → **Enable heatmaps**.

To use this feature, there are multiple ways:

* Use `/heatmap` with a wiki and username
  * In a server, the command also accepts an optional `ephemeral` setting to make the response visible only to you.
* Use inline `[[heatmap:Username]]` syntax

`/heatmap` and `[[heatmap:Username]]` uses MediaWiki's standard `list=usercontribs` API.

When heatmaps are enabled, `/editcount` embeds include a heatmap button. Activity grouping and period boundaries use UTC.

## Display

The heatmap plots daily activity and includes an intensity legend, total edits, active days, average edits per active day, and peak daily edits.

Available periods are **30 days** (default), **90 days**, **6 months**, **1 year** (365 days), and **All time**. The display uses a dark theme. When the configured history limit is reached, the heatmap notes that earlier activity may be missing; the all-time display is also limited to 100 years.

<figure><img src="../.gitbook/assets/image (23).png" alt="" width="325"><figcaption></figcaption></figure>

## Configuration

Enable or disable heatmaps from `/panel` → **Features**. Configure display defaults from `/panel` → **Miscellaneous bot settings...** → **Heatmaps**:

| Setting                               | Default     | Description                                                                                 |
| ------------------------------------- | ----------- | ------------------------------------------------------------------------------------------- |
| **Default period**                    | 30 days     | The period initially shown for a heatmap.                                                   |
| **Allow namespace filtering**         | Off         | Adds a selector to filter activity by one or more namespaces.                               |
| **Follow bot profile picture accent** | Off         | Tints the heatmap cells and automatic background to match the bot's server profile picture. |
| **Background color**                  | Empty       | Sets a custom background color. Leave it empty to use the automatic background.             |
| **Maximum history**                   | 8,000 edits | Caps the edits included in a heatmap. Set a value from 100 to 20,000.                       |

The history limit can omit earlier activity, especially for longer periods. Results can also be limited by MediaWiki API limits or rights, wiki availability, and the configured cap.
