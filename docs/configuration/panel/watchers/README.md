# Watchers

The watchers mirror changes from wikis and social accounts into Discord
channels. None of them has a slash command: enable the feature in `/panel` →
**Customise features** (or set `FEATURES.<name>` in `config.js`), then open its
editor under **More features bundled here...**.

| Page | Feature to enable | What it watches |
| --- | --- | --- |
| [Talk watcher](talk-watcher.md) | **Talk page watcher** | New talk-page topics. |
| [Deletion watcher](deletion-watcher.md) | **Deletion watcher** | New deletion candidates. |
| [Twitter watcher](twitter-watcher.md) | **Twitter watcher** | Twitter/X posts. |

Every watcher saves for this server only. Some only run in specific servers;
each page says where.
