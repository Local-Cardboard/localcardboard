# Publish each card import as one forward-moving snapshot

**Partly shipped.** The [import](../../src/imports/scryfall.ts) runs on a disposable database in [nightly CI](../../.github/workflows/nightly.yml). Production scheduling is planned.

Shops need new printings and identifiers as they appear, so the plan calls for a daily check of Scryfall. The importer applies a complete new snapshot atomically and skips files no newer than the latest successful load. Loading an older listing could otherwise mark newly added printings missing.
