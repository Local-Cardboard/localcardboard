# Publish each card import as one forward-moving snapshot

Shops need new printings and identifiers as they appear, so the catalogue checks Scryfall daily. It applies a complete new snapshot atomically and skips files no newer than the latest successful load. Loading an older listing could otherwise mark newly added printings missing.
