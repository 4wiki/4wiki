---
tags:
  - tag: roblox
    primary: true
  - experimental
---

# Speedrun

The `/speedrun` command shows leaderboards for specific Roblox games. It was made with the intention for the speedrunning community for these games:

* untitled tag game
* untitled farming game
* SUPER BLOX 64!
* Superstar Racers
* A Block's Journey

Each request returns the top 10 runs for the chosen game, category or level, with the run times and the players, plus a **View list** button that opens the full leaderboard on speedrun.com. Each run links to its speedrun.com page.

`/speedrun` has one subcommand per game:&#x20;

* `/speedrun sb64` (SUPER BLOX 64),&#x20;
* `/speedrun sr` (Superstar Racers),&#x20;
* `/speedrun abj` (A Block's Journey),&#x20;
* `/speedrun utg` (untitled tag game),&#x20;
* `/speedrun ufg` (untitled farming game).&#x20;

A game that is disabled for the server has no subcommand.

## Using the command

Every subcommand accepts `ephemeral` to keep the reply private.

### SUPER BLOX 64

`/speedrun sb64 category:<category>` shows the SUPER BLOX 64 leaderboard for the category.&#x20;

* Add `character` to filter by Bloxxer or Bloxera.
* Add `glitches` to show or hide glitches.

### Superstar Racers

`/speedrun sr filter:<filter> version:<version>` shows the Superstar Racers leaderboard.&#x20;

* `filter` picks Full game, Full game with lobby or Individual map
* `version` picks Pre-Recode (V10), Legacy Recode (V12) or Recode (V13).&#x20;
* `level` is only available with the Individual map filter.&#x20;
* `events` filters by Raised Speed Cap, Low Gravity or Raised Speed Cap + Low Gravity.

### A Block's Journey

`/speedrun abj category:<category>` shows the A Block's Journey leaderboard for the category (All Orbs, Maxwell's, Ink Forest or Gearshock Beach).

### Untitled Tag Game

`/speedrun utg category:<category>` shows the untitled tag game leaderboard for the category (First to the Token or Nothing Left Behind Part 1).

* Add `subcategory` for Runthrough, Intended Route or No Limits.

### Untitled Farming Game

`/speedrun ufg category:<category>` shows the untitled farming game leaderboard (Beat untitled farming% or Any%).

## Configuration

To find it in the admin panel, open **More features bundled here... → Speedrun configuration**.

Enable `/speedrun` in `/panel` → **Commands**. The **Games shown in /speedrun** checkboxes pick which games get a subcommand. The **Button emoji ID** field sets a custom emoji for the View list button; empty uses the default.
