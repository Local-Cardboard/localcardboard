# Commander popularity: sources beyond Scryfall's EDHREC rank (issue #208)

Checked on 2026-11-05. Every page was read that day: the pages on scryfall.com with `curl` sending our User-Agent (`LocalCardboard/0.5.0 (+https://localcardboard.com; contact@localcardboard.com)`) and an Accept header, the Scryfall API docs through Context7 (`/websites/scryfall_api`), the rest with `curl` and our User-Agent. No undocumented data endpoint was called. Nothing here is a decision. Map: #205.

## Summary for Ronny

We want to know how often a card is chosen as the commander. We found no source we are allowed to use that says so.

1. **Scryfall's "EDHREC rank" does not say it.** Scryfall's docs describe it only as "This card's overall rank/popularity on EDHREC". It is one rank per card across all decks, so cards played in the 99 (Syr Konrad, Etali, Ragavan) rank high. Scryfall does not say how often it changes.
2. **EDHREC has the data we want, but its terms forbid us taking it.** Its terms of service ban "automated agents or scripts" that "generate automated searches, requests, or queries", ban copying or downloading any part of the site, and ban building "a similar or competitive website". It has no API, data download or partner offer that we found. Its robots.txt would allow a crawler, but the terms say no, and our rule is that terms decide.
3. **The only open door is to ask EDHREC.** Their contact is contact@edhrec.com. Asking is an outside-rule question, so it is Ronny's call.
4. **No other source gives commander-choice counts.** MTGJSON only copies the same EDHREC rank (and a "saltiness" score) Scryfall has. Commander Spellbook is a combo database. Moxfield and Archidekt hold the decks but publish no data offering we found.
5. **What we can do from data we already hold:** keep the Scryfall rank, restrict to cards that can be a commander (`is:commander`), and treat rank as a rough guess of popularity. It will keep ranking cards by how often they are in the 99. A list of "popular commanders" built this way will be wrong in the way the ticket noticed.

## 1. Scryfall `edhrec_rank`

**What the docs say.** The Cards docs (https://scryfall.com/docs/api/cards, fetched 2026-11-05) list: "`edhrec_rank` | Integer | Nullable | This card's overall rank/popularity on EDHREC. Not all cards are ranked." The syntax guide (https://scryfall.com/docs/syntax, fetched 2026-11-05): "You can filter cards by their EDHREC ranking using `edhrecrank` or `edhrec` along with a numeric expression ... These rankings start from 1 and increase with decreasing popularity, and excludes basic lands." The example given is `edhrecrank<=100 sort:edhrec`, "The Top 100 cards by EDHREC Ranking (excluding basics)". The search API lists `order=edhrec`: "Sort cards by their EDHREC ranking: lowest → highest".

**What it measures.** Scryfall documents only "overall rank/popularity on EDHREC". It does not say what "popularity" counts, what period it covers, or whether it is the whole of EDHREC or per commander. Nothing in the docs ties it to the choice of commander. (That it counts decks that play the card is the ticket's reading, not a Scryfall statement; the observed top legendary creatures, cards played in the 99, fit it.)

**How often it updates.** Not documented. The only cadence Scryfall states is for bulk files (https://scryfall.com/docs/api/bulk-data, fetched 2026-11-05): "Scryfall provides daily exports of our card data" and "Bulk data is only collected once every 12-24 hours." When the rank is refreshed from EDHREC is unknown.

**Usable by us.** Yes; we already hold it (every printing, `docs/research/scryfall-card-data.md`; 104,541 printings have one). Its limit is what it measures.

## 2. EDHREC itself

**What it gives.** The FAQ (https://edhrec.com/faq, fetched 2026-11-05): "EDHREC is a deck analysis tool for the Commander format ... EDHREC computes decklist statistics from popular deck-building websites". The site has a "Top Commanders" page, which would answer our question, for people reading it in a browser. Update frequency: not stated in the terms, FAQ or contact page.

**API, data download or partner statement.** None found. The FAQ, contact page (https://edhrec.com/contact: "Use the form below, or email us at contact@edhrec.com") and terms mention none. A web search found only third-party scrapers (paid Apify actors) built on unofficial JSON endpoints, and one reseller's claim; these are not EDHREC statements and say nothing about permission.

**robots.txt** (https://edhrec.com/robots.txt, fetched 2026-11-05) is `User-agent: *` with only `Disallow:` lines for `/articles/embed/`, `/articles/preview` and `/deckpreview/`, and sitemaps including `https://edhrec.com/sitemaps/commanders.xml`. It does not forbid crawling commander pages. Robots.txt is not permission; the terms govern.

**Terms of Service** (https://edhrec.com/terms, effective August 06, 2024, fetched 2026-11-05; the site is "owned and operated by Space Cow Media"):

- "Company grants you a non-transferable, non-exclusive, revocable, limited license to access the Site solely for your own personal, noncommercial use."
- "(a) you shall not sell, rent, lease, transfer, assign, distribute, host, or otherwise commercially exploit the Site; (b) you shall not change, make derivative works of, disassemble, reverse compile or reverse engineer any part of the Site; (c) you shall not access the Site in order to build a similar or competitive website; and (d) except as expressly stated herein, no part of the Site may be copied, reproduced, distributed, republished, downloaded, displayed, posted or transmitted in any form or by any means".
- "you agree not to: ... (vi) use software or automated agents or scripts to produce multiple accounts on the Site, or to generate automated searches, requests, or queries to the Site."

**Usable by us.** Not as things stand. Reading its pages by script is an "automated request"; copying its lists is "copied ... republished"; our site is a different product from a deck tool, so (c) is a lesser risk, but (a), (d) and (vi) apply. Doing it would also be scraping a site, which our hard rules forbid. Only written permission from EDHREC would change that.

## 3. MTGJSON

`edhrecRank` ("The card rank on EDHRec", v4.5.0) and `edhrecSaltiness` ("The card saltiness score on EDHRec", v5.2.1) are fields on Card (Atomic) and Card (Set) (https://mtgjson.com/data-models/card/card-atomic/ and `.../card-set/`, fetched 2026-11-05). So MTGJSON carries the same single overall rank as Scryfall, not commander counts. Saltiness comes from EDHREC's annual survey (EDHREC FAQ: "Salt Scores are based on an annual survey of commander players"); it measures how annoying a card is, not how often it is a commander. License (https://mtgjson.com/license/, fetched 2026-11-05): MIT-style, "Permission is hereby granted, free of charge ... to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies". Our pricing credit rule is in `docs/research/mtgjson-prices.md`. Usable, but adds nothing beyond Scryfall's rank. Whether MTGJSON's EDHREC fields were granted by EDHREC is not stated.

## 4. Commander Spellbook

A combo database (https://github.com/SpaceCowMedia/commander-spellbook-backend README, fetched 2026-11-05: "a combo database, wiki and engine ... A Django backend that exposes the data via a REST API"). The API root `https://backend.commanderspellbook.com/` lists `variants`, `features`, `cards`, `templates`, `salt-votes`, `properties`, `find-my-combos`, `estimate-bracket` and others. None of them is a commander-choice count. The backend code is MIT-licensed (LICENSE, "Copyright (c) 2023 Commander-Spellbook"); that licenses the code, and I found no statement on the data or API terms of use (the legal page URLs tried, `/terms-of-service` and `/api`, returned 404; `robots.txt` is `Allow: /`). It shares an owner with EDHREC (both footers list Space Cow Media). Not a source for this question.

## 5. Moxfield and Archidekt

- **Moxfield**: robots.txt (fetched 2026-11-05) disallows `/search/*`, `/account/*`, `/collection/*`, `/binders/*`. Its terms page is a script-rendered app and returned no readable text to `curl`; I found no official API or data statement (one search result, a reseller, claims none exists; unverified). Not usable.
- **Archidekt** (Space Cow Media): terms (https://archidekt.com/terms, fetched 2026-11-05) repeat EDHREC's wording: "use software or automated agents or scripts ... to generate automated searches, requests, or queries to the Site". robots.txt disallows only `/login?`, `/partialCompare`, `/playtester-v2/`, `/sandbox?`. No data offering found. Not usable.

## 6. Scryfall's other data

Scryfall's card fields: `edhrec_rank`, `penny_rank`, `game_changer`, `legalities.commander`, and the `is:commander` search word (the cards that can be a commander). None counts how often a card leads a deck. Scryfall's `related_uris.edhrec` link points to the card's EDHREC page (links only, `docs/research/scryfall-card-data.md`).

## Choices left for us

- **Ask EDHREC.** An email to contact@edhrec.com about a data feed or permission. Not an ADR matter; Ronny decides (outside rule).
- **Settle for a proxy.** Use `is:commander` plus `edhrec_rank`, and for the rotating list drop cards with a very low rank (the staples like Sol Ring, which can't be commanders anyway, so `is:commander` already removes them). Its error: it ranks cards by decks that play them, so commanders that are also staples in the 99 (Syr Konrad, Etali, Ragavan) rank first.
- **Another proxy, not researched here**: Scryfall's Game Changer flag (`game_changer`) to skip power staples.

## Uncertain

- What exactly Scryfall's rank counts (all decks, the 99 only, a time window) and when Scryfall refreshes it: Scryfall's docs are silent. Measuring would need two dated bulk files; not done.
- Whether EDHREC offers a private data feed or would give written permission: unknown until someone asks. No official statement found by staff.
- Whether EDHREC's unofficial JSON endpoints are tolerated: no statement found, and I called none. The terms say no automated requests.
- Moxfield's terms: the page needs a browser to render, so unread.
- Commander Spellbook's terms for its API and data: the legal page was not found.
- Whether MTGJSON's EDHREC fields are used with EDHREC's consent.
- Terms may change; EDHREC's are dated August 06, 2024 and fetched Nov 5, 2026.
