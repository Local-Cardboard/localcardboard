# Local Cardboard glossary

Use **player** for the person looking for cards and **shop** for a local game shop they can visit.

## Cards

A **card** is the game piece a player knows, such as Lightning Bolt. A **printing** is a version of a card in a set, with a collector number and its own **Scryfall ID**. A **copy** is one physical card.

The **oracle ID** identifies a card across printings. It serves as the **card key**. A printing without one uses its Scryfall ID instead.

A **reversible card** has a complete card on each side. Only these printings may lack a top-level oracle ID on import. In that case we use the oracle ID shared by both faces, if any. A double-faced card has two faces of one card.

A **shown printing** is eligible for display. It has no Scryfall **content warning** and isn't **missing**. We mark printings, sets and symbols missing when Scryfall drops them. We keep hidden printings so stock can still refer to them.

- A **set** has a Scryfall ID. Its code can be reused. Tokens, promos and Commander decks can have sets of their own.
- A **set group** joins a set with related products released alongside it. A **block** groups sets in a storyline, such as Zendikar, Worldwake and Rise of the Eldrazi.
- A **card symbol** appears in a mana cost or rules text. Even `{T}` counts. A **set symbol** identifies the set beside the type line.
- A **finish** is nonfoil, foil or etched. Special foils such as surge and textured count as foil. MTGJSON calls nonfoil `normal`.
- **Condition** describes wear, such as Near Mint or Lightly Played. **Language** records what is printed on the copy. Copies in different languages can share a printing. Alternate art can have its own printing.

## Stock

A **stock line** groups one shop's copies of one printing with the same finish, condition and language. Two Near Mint copies and one Lightly Played copy need two lines.

**In stock** means a positive quantity or an in-stock flag without a count. With `inStock: true`, `quantity: null` means at least one. Zero or an out-of-stock flag means none reported.

A **stock arrival** is a complete list accepted for one shop from one **source**, such as the shop's file feed. For a file, arrival time is its [modified time](docs/agents/database.md#shops-and-stock). A newer list withdraws omitted lines that source still owns. An empty list withdraws all its remaining lines. The same source can't change the list at the same arrival time.

When sources list the same line, the latest listing wins. Ties go to the first source in byte order. Never add counts across sources. A withdrawal doesn't hand the line back to an earlier source. Compare [late arrivals](apps/api/test/stock.test.ts) with the last listing time, even after withdrawal.

**Last updated** dates the arrival behind that line, even if the quantity and price stayed the same. Loading or reading it later doesn't make it fresher.

[**Stock coverage**](docs/api/README.md#page-through-results) says how many counted shops have ever sent an accepted list, regardless of age or matches. A first empty list counts. A refused first list leaves the shop's `noStockYet` flag set. Distinguish no counted shops (`no-shops`) from shops with no reports (`unknown`).

The **inventory route** is how a shop agrees to share stock from its **inventory system**, such as Square or a spreadsheet. It starts at `none`. **Store access** uses a read-only API key. A **scheduled export** comes automatically. The shop sends a **spreadsheet export** itself. [Never scrape a storefront](docs/agents/data-sources.md#shops-and-images).

## Prices

A **shop price** is what a shop asks per copy on a stock line. A **market price** is TCGplayer's reference price from MTGJSON for a printing and finish. We keep the latest market price and its date, even when the next feed omits it. Name the price you mean. Either can be unknown. Never treat a missing price as zero.

A **TCGplayer product ID** is distinct from a set number. An etched finish can have its own ID. Some older printings share one with a foil twin, so it needn't identify a single printing.

## Search

**Search syntax** is the Scryfall syntax we support, plus local words. In the **term** `t:creature`, the **search word** is `t`. For `is:`, `has:` and `not:`, include the value, as in `is:foil`. A **keyword** is a Magic ability such as flying.

A **nickname** is a search word such as `is:fetchland`. We define membership locally because Scryfall doesn't publish every rule or list.

A **search area** is a place and distance, separate from the search text. A **counted shop** is a listed shop inside that area. Without an area all listed shops count.

By default each result needs a **fitting copy**. One copy at a counted shop must meet all required copy filters. The **representative printing** supplies the picture. A shop's lowest matching price can belong to [another printing](docs/api/cards.md#open-a-picture-or-a-shop-price).

**Display options** control order (`order:`, `direction:`), printing choice (`prefer:`), grouping and which results qualify.

- Search groups by card key by default (`unique:cards`). `unique:prints` separates printings.
- `unique:art` groups by illustration IDs, including whether the back repeats the front. Printings without art IDs form one group. The group's price can come from another card.
- **Extras** include tokens, emblems and art-series cards. Search normally omits them unless the [query calls for them](apps/api/src/db/search/extras.ts). Un-set cards aren't automatically extras. Both `include:extras` and `unique:art` admit extras.
- `include:unstocked` also shows matches without a reported fitting copy. A term like `shop:` still needs a copy.

A Scryfall **function tag** describes what a card does. An **art tag** describes a picture. A **tagging** links a tag to a card by oracle ID or to artwork by illustration ID.

A **tag name** can be a short name, display name or alias. Names can change, so we disable a **hidden tag** by its stable ID. Its own names and taggings stop counting. A broader tag still reaches its narrower **child tags** through a hidden tag.

## Decks

A **deck list** gives cards, quantities and sections such as commander, main deck and sideboard. A player submits pasted text or a Moxfield link to **check a deck** against stock. `shopsLeftOut` counts shops the check didn't reach. An in-stock line without a count covers one copy. `mayHaveMore` flags a possible undercount. Unpriced copies help cover the deck but stay out of the priced subtotal.

Byte-for-byte identical submissions can [share a check](apps/api/src/lib/deck/same-submission.ts) in one server process, even across players. For up to two seconds after completion, the process can hold a salted request digest and a reply containing deck entries in memory. A repeat can reuse that reply without another Moxfield read. The API never holds a 503 for reuse or saves decks or links to disk. [Retry rules](docs/api/README.md#wait-and-resend) still apply.

## Shops

A **slug** is a shop's permanent short name, usually its name and city, such as `board-wipe-owasso`. Keep it through renames and moves. Hide a shop by setting **listed** to false. Never delete it. Omitting it from an import leaves it unchanged.

A **schedule** combines opening hours and **weekly events**, recurring Magic sessions. A **format** is a way of playing Magic, such as Commander or Draft.

- **Open now** uses the shop's local time. Overnight hours extend into the next morning. Missing hours mean unknown.
- **Events this week** covers today and the next six days in the shop's time zone, in date order. Events earlier today still count.

## Imports

An **import run** processes one source. One command can run several imports. The log distinguishes success, unchanged input and failure.

An **odd record** is an entry the importer skips and reports. A readable ID can protect the stored row from being marked missing. Too many odd records can signal a format change and stop the run.

A **safety brake** blocks a suspect import, for example when the number of prices drops sharply or too many prices lack a matching printing. Check the cause before overriding it.
