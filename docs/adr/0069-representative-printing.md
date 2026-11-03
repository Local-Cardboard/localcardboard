---
status: accepted
date: Oct 29, 2026
---

# How a card's representative printing is picked

A card's representative printing comes from its printings that match the search, narrowed to those a shop has a fitting copy of when there are any. `prefer:` picks when the search has it; otherwise the newest released printing with an ordinary frame (Scryfall's `is:default`), else the newest released; English first, unreleased previews only if nothing else matches. `prefer:oldest` and `prefer:newest` go by release date alone, whatever the language, and `newest` takes an unreleased preview too, as Scryfall's do (measured Nov 2, 2026, #136; an overnight guess for Ronny to confirm). `prefer:promo`, `default`, `atypical`, `ub` and `notub` put a printing of that kind first; then `promo` and `atypical` go by release date alone, as `newest` does, and `default`, `ub` and `notub` by the default pick, as Scryfall's do by its own (measured Nov 2, 2026, #137; an overnight guess for Ronny to confirm). `prefer:usd-low` and `usd-high` put the cheapest or dearest printing first by its one market price, as `usd` reads it, one with no market price last, then follow the default pick; `cheapest:usd` is no pick but, as on Scryfall, a test of the printing that finds only each card's cheapest printing (measured Nov 2, 2026, #144; an overnight guess for Ronny to confirm). `order:usd` without `prefer:` picks as `prefer:usd-low` does, as Scryfall's shows each card by its cheapest printing then (measured Nov 2, 2026, #145; an overnight guess for Ronny to confirm). We don't try to match Scryfall's own pick

**Why:** nothing recorded says why we don't try to match Scryfall's own pick.

- “As a player, I want each card shown by a printing that matches my search and that a shop in my area has a fitting copy of, so that the picture is the version I'd actually buy.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As a player, I want, without `prefer:`, the newest released printing with an ordinary frame, English first, and unreleased previews only when nothing else matches, so that the picture is the familiar version.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As a player, I want, without `prefer:`, the newest released printing with an ordinary frame, English first, and unreleased previews only when nothing else matches, so that the picture is the familiar version.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
