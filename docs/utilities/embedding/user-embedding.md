# User embedding

4wiki has its own way of showcasing user profiles on wikis. To output a user page, use the syntax `[[User:Name]]` . User subpages like `[[User:Name/subpage]]` will embed like a proper [page embed](page-embedding.md#embed-a-subpage).

<figure><img src="../../.gitbook/assets/image (13).png" alt="" width="380"><figcaption><p>Basic profile being displayed under Goggofang persona.</p></figcaption></figure>

## Displaying socials

For 4wiki to display socials, it uses the UserProfileV2 extension to fetch Discord, Twitter, GitHub, and YouTube socials. It is then displayed in a dropdown menu with the User talk and Block buttons.

<figure><img src="../../.gitbook/assets/image (14).png" alt="" width="179"><figcaption><p>A user with Twitter, Roblox,<br>and YouTube linked.</p></figcaption></figure>

{% hint style="warning" %}
The **UserProfileV2 extension** must be installed and enabled on the wiki.
{% endhint %}

Typically, users without linking their Discord profile in their wiki page will show a plain hyperlink to their user page. In order for the bot to add a mention to their profile, `$wgUserProfileV2ProfileFields` must include `'profile-discord'`.

<figure><img src="../../.gitbook/assets/image (12).png" alt=""><figcaption><p>Profile with Discord ping being displayed under Goggofang persona.</p></figcaption></figure>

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
