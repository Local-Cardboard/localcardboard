---
status: accepted
date: Oct 28, 2026
---

# Our User-Agent on every Scryfall and MTGJSON request

Every Scryfall and MTGJSON request sends `LocalCardboard/<version> (+https://localcardboard.com; contact@localcardboard.com)`, with the version bumped by each milestone that changes something running in production: the site, the imports or the database (MTGJSON added in M3). A milestone's last PR bumps it if any of the milestone's PRs changed code the production build or an import runs, or added a migration, unless its import changes are ones nothing Scryfall or MTGJSON can notice; otherwise the version stays and that PR's body says "no version bump: tools only" (or, for such import changes, "no version bump: nothing Scryfall or MTGJSON can see changed"). Its last number is bumped for any fix that changes how we talk to Scryfall or MTGJSON

**Why:**

- “Your `User-Agent` header must be accurate to your usage context.” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “**User-Agent rules are now enforced on file and image downloads**, not only the API. The name must be unique to our software, never a generic `node`.” ([`SPEC.md` as of 5f14bad, “What changed at Scryfall since the architecture was written”](https://github.com/healingpro/localcardboard/blob/5f14bad/SPEC.md#what-changed-at-scryfall-since-the-architecture-was-written))
- “We need to be able to identify anyone downloading files and contact them if needed” ([`docs/research/scryfall-card-data.md`, “1. Bulk data files”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#1-bulk-data-files))
- “Incrementing the version when you make notable changes and fixes is recommended” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “Version 0.3.1, so our User-Agent shows this fix.” ([PR #24](https://github.com/healingpro/localcardboard/pull/24))

**Changes:**

- Oct 29, 2026, widened, as Scryfall recommends: added "and its last number bumped for any fix that changes how we talk to Scryfall or MTGJSON"
- Nov 12, 2026, narrowed (Ronny, [#305](https://github.com/Local-Cardboard/localcardboard/issues/305)): the version goes up only when a milestone changes what runs in production, not at every milestone. The version is part of the name we send Scryfall and MTGJSON, and Scryfall asks that it be accurate and go up on "notable changes and fixes"; a number that moves when nothing they could notice has changed tells them nothing. A tool-only milestone (docs, CI, agent scripts, dev-only pages) leaves it alone: M13 stays at 0.5.0 and M5 ships as 0.6.0
- Nov 14, 2026, narrowed (Ronny, [#419](https://github.com/Local-Cardboard/localcardboard/issues/419)): a milestone that changes import code but nothing Scryfall or MTGJSON can notice leaves the version alone, for the same reason as Nov 12: a number that moves when nothing they could notice has changed tells them nothing. M17 changed how the imports read and save their files but sends the same requests for the same files, so it stays at 0.5.0 and M5 still ships as 0.6.0
