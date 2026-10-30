---
status: accepted
date: Oct 28, 2026
---

# Our User-Agent on every Scryfall and MTGJSON request

Every Scryfall and MTGJSON request sends `LocalCardboard/<version> (+https://localcardboard.com; contact@localcardboard.com)`, with the version bumped each milestone (MTGJSON added in M3), and its last number bumped for any fix that changes how we talk to Scryfall or MTGJSON

**Why:**

- “Your `User-Agent` header must be accurate to your usage context.” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “**User-Agent rules are now enforced on file and image downloads**, not only the API. The name must be unique to our software, never a generic `node`.” ([`SPEC.md` as of 5f14bad, “What changed at Scryfall since the architecture was written”](https://github.com/healingpro/localcardboard/blob/5f14bad/SPEC.md#what-changed-at-scryfall-since-the-architecture-was-written))
- “We need to be able to identify anyone downloading files and contact them if needed” ([`docs/research/scryfall-card-data.md`, “1. Bulk data files”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#1-bulk-data-files))
- “Incrementing the version when you make notable changes and fixes is recommended” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “Version 0.3.1, so our User-Agent shows this fix.” ([PR #24](https://github.com/healingpro/localcardboard/pull/24))

**Changes:**

- Oct 29, 2026, widened, as Scryfall recommends: added "and its last number bumped for any fix that changes how we talk to Scryfall or MTGJSON"
