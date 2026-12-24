# User embedding

`[[User:Name]]` shows a user profile and `[[User:Name/subpage]]` embeds a user
subpage. This page controls which MediaWiki groups appear on those profiles:
4wiki reads the groups from the server's default wiki and lists them as
checkboxes; unchecked groups are hidden. Excluding implicit groups hides groups
the wiki considers implicit, such as automatically granted ones.

To find it in the admin panel, open **Miscellaneous bot settings... → User lookup**.

## Fields

| Field | Type | What to put in it |
| --- | --- | --- |
| **Exclude implicit groups** | checkbox | Check to hide groups the wiki reports as implicit. |
| **Groups to show** | multiselect (checkbox group) | Check the MediaWiki groups shown on user profiles. Unchecked groups are hidden. |

## Example

On a wiki with `sysop`, `bot`, `rollbacker` and `patroller`, check only `sysop`
and `rollbacker` to show those two on profiles and hide the rest.

The group list comes from the server's default wiki, with a standard MediaWiki
fallback (bureaucrat, sysop, interface-admin, bot, rollbacker, patroller,
autopatrolled, checkuser, oversight, confirmed). Four checkbox groups of ten are
shown at most. Groups that are hidden but not listed right now stay hidden.
