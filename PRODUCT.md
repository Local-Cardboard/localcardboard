# Product

<!-- impeccable:product-schema 1 -->

Product truth for Impeccable. Built Nov 7, 2026 from `DESIGN.md`, `README.md`, `docs/architecture.md` and `GLOSSARY.md`, then confirmed by Ronny. `DESIGN.md` is the design brief and wins wherever the two differ; this file never restates its look.

## Platform

web

## Users

- **Any Magic: The Gathering player.** The pilot is Tulsa; the design must work anywhere without changes. Most type a card name; some type Scryfall syntax (`t:legendary c:g`).
- **On a phone, often in a hurry:** at a game night ("who has a Sol Ring?"), in the car, or already standing in a shop. One hand, short attention.
- **Sometimes building a deck at home** with a list in hand.
- **Shops** are the second audience: they send their stock through a route they agreed to, and get the foot traffic. They don't use the player screens to do their job.

## Product Purpose

Shows Magic players which local game shops have a card in stock, then sends them to the shop to buy it. Success: a player finds who nearby has the card, at what price and condition, and goes to that shop, in person or on the shop's own site. Every purchase happens at the shop; the site sells nothing.

Ranked tasks:

1. Find a card and see who has it (search → results → card view: which shops, how far, the shop's price; market price shown quietly as a reference).
2. Go buy it: every stock line offers our shop page and "buy on their site" where the shop's system gives a link.
3. Read the card: rules, legality, other printings, including which printings nearby shops have.
4. Check a deck list against the shops.
5. Look at a shop: hours, address, contact.
6. Browse trending, under the search bar on the home page.

## Positioning

Real stock from local shops, sent by the shops themselves through routes they agreed to, searchable with the same search language as Scryfall. The local stock is the product; card data alone is Scryfall's. Free, and no account needed to search.

## Operating Context

- Players arrive knowing Scryfall: its search bar, card grid and card page are the patterns they expect. A one-card search goes straight to that card's view.
- They use map apps' distance / open now / Directions pattern for places.
- Mid-range phones on 4G; results usable within about 2s.
- Stock freshness depends on each shop's route, so stock always carries how old it is.

## Capabilities and Constraints

- **Data sources:** card data, search syntax and card images from Scryfall; TCGplayer's Market Price from MTGJSON; stock only through routes each shop agreed to (Shopify, Square, Lightspeed, TCGplayer Pro, spreadsheets). Never scraped.
- **Scryfall images:** never cropped, altered, blurred or watermarked; artist and copyright stay visible. No texture or effect on card art.
- **Prices:** wherever prices appear, MTGJSON and TCGplayer are credited.
- **No paywall on card data,** and searching never needs an account. Player accounts are allowed only to keep things (such as a list) across devices; nothing is locked behind one.
- **Location** is used for one search and never saved.
- **A shop's place in results is never for sale.** Shops are ordered by distance or price only.
- **Words:** player (not user), shop (not store or LGS), card (the game piece) vs printing (one version), stock line, condition, finish. Full list in `GLOSSARY.md`.
- **Phone only** until the whole phone flow is approved; laptop layouts come after.
- **Dark only** at launch. Grayscale in mockups until Sev's palette arrives.
- **First feature:** find a card (search page → results → card view → shop page), all the way through, before any other flow.
- **Undecided:** the card view's form (lean: a sheet over the grid with its own web address); tinting a card's page from its art; type, spacing and gray systems (#229); voice and wording (its own ticket); player-account wording (#212).

## Brand Commitments

- **Name:** Local Cardboard. Sev makes the logo, mascot, wordmark and brand colours; the full package isn't delivered yet. A hand-cut black-and-white working logo exists.
- **Ronny designs the screens.** He leads the look; work starts from his sketch or his marks on references, and grows one small piece at a time in Paper.
- **`DESIGN.md` is Ronny's hand-written brief** (personality, principles, ethics lines, site-wide patterns, failure checklist, known hard content). Impeccable reads it and never writes, regenerates, refreshes, merges into or replaces it. Its systems sections are filled by hand in "Type, spacing and gray systems" (#229). Any system Impeccable records goes in `.impeccable/design.json` or a surface brief, never `DESIGN.md`.
- **Voice:** plain, short and friendly; no exclamation marks on data.

## Evidence on Hand

- **Card data:** the full Scryfall catalogue in the local database, and real Scryfall card images (public HTTPS, shown at real proportions).
- **Shops:** 16 Tulsa-area shops today; the longest name is 29 characters.
- **Not yet:** real stock from any shop (stock import is a later milestone), Sev's brand package, testimonials, shop quotes or player numbers. Mockups label invented stock as sample data and never invent quotes, counts or claims.
- **Worst-case content** every screen is tried with: `DESIGN.md` § Known hard content.

## Product Principles

1. **Answer first:** who has the card nearby, and the price, before art, rules or related cards.
2. **Speed over effect:** nothing delays results or stutters on a mid-range phone.
3. **Familiar patterns, our own finish:** Scryfall's and map apps' patterns for core tasks; character lives in type, detail and print textures.
4. **Every state designed:** loading, empty, error and huge states, the same everywhere.
5. **Honest over urgent:** no invented scarcity, countdowns, infinite scroll or default-on opt-ins.

## Accessibility & Inclusion

- **WCAG 2.2 AA** for every screen (Ronny, Nov 7, 2026): 4.5:1 contrast for body text, 3:1 for large text, controls and focus rings, plus its keyboard and focus rules. Print textures never lower text contrast.
- Tap targets at least 44px; inputs at least 16px; zoom never disabled.
- Reduced motion respected: ambient texture motion stays still.
- Nothing works only on hover.
