# Look up a typed city or ZIP area locally

Players can choose a place without sharing their device's position. Send the text in a POST body because even a development server trace can keep a URL. Keep no query or reply. Only the chosen coordinates and distance go on to the existing routes ([decision 73](0073-search-text-holds-the-search.md)).

The US Census Bureau's [2024 national Gazetteer files](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html) supply 32,333 places and 33,791 [ZIP Code Tabulation Areas](https://www.census.gov/programs-surveys/geography/guidance/geo-areas/zctas.html). Each point represents a whole area. The ZIP file gives no state. Use the ZIP itself as its label.

The [file](../../data/places.tsv) takes about 2 MB. Load it once per server process so a keystroke needs no database connection or outside request. To rebuild it, run `node --import tsx src/tools/gazetteer.ts` with `unzip` installed. The [tool](../../src/tools/gazetteer.ts) checks both downloads by SHA-256. Review a new edition's columns, name endings and [terms](../../data/source-terms.json) before changing the year and hashes. Run the [route tests](../../test/places-endpoint.test.ts) and check the [shop list](../../test/shops-endpoint.test.ts) from a chosen point.
