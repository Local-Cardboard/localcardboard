# Database and imports

- Read [decisions](../adr/) 33, 34, 35, 36 and 39, and Scryfall's HTTP 429 rule in [data sources](data-sources.md), before changing an import. Cite any decision the code departs from.
- Each import's rules (what it skips, what counts as an odd record, its safety brake, when it fails) are in its usage comment in `src/imports/` and its test. Read both before changing an import, and keep the usage comment true.
- Never label the live database as a development one.
