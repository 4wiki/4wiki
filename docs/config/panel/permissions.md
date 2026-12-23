# Permissions

Controls who may use interwiki links such as `[[mh:meta:Main Page]]` or
`[[wikipedia:Chicken]]`. Only members with one of the selected roles can use
them. With no roles selected, everyone can.

To find it in the admin panel, open **Miscellaneous bot settings... → Permissions**.

## Fields

| Field | Type | What to put in it |
| --- | --- | --- |
| **Roles that can use interwiki** | multiselect (role select) | Up to 25 roles allowed to use interwiki links. Leave it empty for `@everyone`. |

## Example

Select `@Wiki editors` and `@Moderators` to limit interwiki links to those
roles. Select `@everyone`, or nothing, to allow everyone.

Selecting `@everyone` stores an empty list, so the decision survives export and
import.
