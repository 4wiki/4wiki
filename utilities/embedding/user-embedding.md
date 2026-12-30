# User embedding

4wiki has its own way of showcasing user profiles on wikis.&#x20;

To use this feature, there are multiple ways:

* Use the slash command `/user wiki:<wiki> username:<user>` with the required `wiki` (if there are multiple wikis) and `username` parameters
* Use inline `[[User:Name]]` syntax
  * User subpages like `[[User:Name/subpage]]` will embed like a proper [page embed](page-embedding.md#embed-a-subpage).

When the wiki API provides a registration timestamp, the profile also shows the registration date and the user's account age using Discord timestamps.

<figure><img src="../../.gitbook/assets/image (13).png" alt="" width="380"><figcaption><p>Basic profile being displayed under Goggofang persona.</p></figcaption></figure>

## Displaying socials

For 4wiki to display socials, it uses the UserProfileV2 extension to fetch Discord, Twitter, GitHub, and YouTube socials. It is then displayed in a dropdown menu with the User talk and Block buttons.

<figure><img src="../../.gitbook/assets/image (14).png" alt="" width="179"><figcaption><p>A user with Twitter, Roblox,<br>and YouTube linked.</p></figcaption></figure>

{% hint style="warning" %}
The **UserProfileV2 extension** must be installed and enabled on the wiki.
{% endhint %}

Typically, users without linking their Discord profile in their wiki page will show a plain hyperlink to their user page. In order for the bot to add a mention to their profile, `$wgUserProfileV2ProfileFields` must include `'profile-discord'`.

<figure><img src="../../.gitbook/assets/image (12).png" alt=""><figcaption><p>Profile with Discord ping being displayed under Goggofang persona.</p></figcaption></figure>

## Edit counts

The [EditCountNeue extension](https://www.mediawiki.org/wiki/Extension:EditCountNeue/en) provides per-namespace edit counts. This command requires EditCountNeue to be enabled in the server and installed on the selected wiki.

To enable this feature, enable **EditCountNeue** under `/panel` → \*\*Features\`.&#x20;

To use this feature, there are multiple ways:

* Use the `/editcount wiki:<wiki> username:<user>` with the required `wiki` (if there are multiple wikis) and `username` parameters
  * There is also an optional `ephemeral` setting to make the response visible only to you.&#x20;
* Use inline `[[Special:EditCount/Username]]` syntax
  * `[[Special:EditCount]]` displays instructions because the special page needs a username.

This shows a count table with each namespace's edits and percentage of the total, plus a **View page** button.&#x20;

<figure><img src="../../.gitbook/assets/image (24).png" alt="" width="541"><figcaption></figcaption></figure>

When [contribution heatmaps](../contribution-heatmaps.md) are enabled, the result includes a button to open the user's heatmap. Anyone permitted to use `/editcount` can view the username they supply.

## User groups

4wiki lists all user groups by a user in the profile subtitle under their name. To exclude user groups, find it in the admin panel under **Miscellaneous bot settings... → User lookup**.

4wiki reads the groups from the server's default wiki and lists them as checkboxes; unchecked groups are hidden. Excluding implicit groups hides groups the wiki considers implicit, such as automatically granted ones.

### Fields

| Field                       | Type                         | What to put in it                                                               |
| --------------------------- | ---------------------------- | ------------------------------------------------------------------------------- |
| **Exclude implicit groups** | checkbox                     | Check to hide groups the wiki reports as implicit.                              |
| **Groups to show**          | multiselect (checkbox group) | Check the MediaWiki groups shown on user profiles. Unchecked groups are hidden. |

## Example

On a wiki with `sysop`, `bot`, `rollbacker` and `patroller`, check only `sysop` and `rollbacker` to show those two on profiles and hide the rest.

The group list comes from the server's default wiki, with a standard MediaWiki fallback (bureaucrat, sysop, interface-admin, bot, rollbacker, patroller, autopatrolled, checkuser, oversight, confirmed). Four checkbox groups of ten are shown at most. Groups that are hidden but not listed right now stay hidden.

{% columns %}
{% column %}
Server configuration

<figure><img src="../../.gitbook/assets/image (15).png" alt=""><figcaption></figcaption></figure>
{% endcolumn %}

{% column %}
Wiki display

<figure><img src="../../.gitbook/assets/image (16).png" alt=""><figcaption></figcaption></figure>

4wiki display

<figure><img src="../../.gitbook/assets/image (17).png" alt=""><figcaption></figcaption></figure>
{% endcolumn %}
{% endcolumns %}
