---
tags:
  - tag: selfhost
    primary: true
---

# Development

## Code layout

| Path                        | Contents                                                                         |
| --------------------------- | -------------------------------------------------------------------------------- |
| `index.js`, `initialise.js` | Entry point and startup.                                                         |
| `bot/`                      | Discord wiring: commands, interactions, message parser, panel, server, presence. |
| `bot/panel/`                | Components of the `/panel` interface.                                            |
| `functions/`                | Feature logic: pages, files, games, users, trackers, config, watchers.           |
| `functions/config/`         | Configuration loading and transfer.                                              |
| `functions/watchers/`       | Background watchers.                                                             |
| `integrations/`             | External services (`speedrun`, `twitter`).                                       |
| `exclusive/`                | Server-specific presets (`doorswiki`, `utgwiki`).                                |
| `monitor/`                  | Tracker state and helpers.                                                       |
| `test/`                     | Test suite.                                                                      |

## Running the bot

```bash
npm install
npm start
```

## Tests

The project uses Node's built-in test runner:

```bash
npm test
```

`npm test` runs `node --test`. Add or update tests in `test/` when changing bot behaviour, configuration handling or watchers.

## Style

Keep changes consistent with the surrounding code: CommonJS modules, small focused functions, and configuration read through `functions/config` rather than directly from `config.js`.
