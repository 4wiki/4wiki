# Interwiki

Interwiki links point at another wiki with a prefix, for example `[[wikipedia:Chicken]]` or `[[mh:meta:Main Page]]`.&#x20;

## Interwiki permissions

This page controls who may use them: only members with one of the selected roles can, and with no roles selected everyone can.

To find it in the admin panel, open **Miscellaneous bot settings... → Permissions**.

### Fields

| Field                            | Type                      | What to put in it                                                              |
| -------------------------------- | ------------------------- | ------------------------------------------------------------------------------ |
| **Roles that can use interwiki** | multiselect (role select) | Up to 25 roles allowed to use interwiki links. Leave it empty for `@everyone`. |

### Example

Select `@Wiki editors` and `@Moderators` to limit interwiki links to those roles. Select `@everyone`, or nothing, to allow everyone.

Selecting `@everyone` stores an empty list, so the decision survives export and import.
