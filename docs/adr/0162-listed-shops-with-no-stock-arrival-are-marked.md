# Mark listed shops whose stock we do not have yet

See replacement in decision [142](0142-a-sources-latest-stock-is-the-one-that-arrived-last.md), last updated in decision [80](0080-last-updated-is-when-the-shops-stock-arrived.md) and file dates in decision [163](0163-a-stock-arrivals-time-is-its-files-modified-time.md).

A stock arrival is one shop's stock from one stock source that we took, with its stock lines, even none, and the time it reached us. A listed shop with no stock arrival on record carries the mark `noStockYet` in `/api/shops` and in the deck check's ranked shops. The deck command says of such a shop that we do not have its stock yet, and counts it in no "cover none" line. The mark reads only the stock arrivals, never the shop's inventory route. A refused arrival is not recorded, so a shop whose first arrival was refused keeps the mark. An arrival with no stock lines is recorded, so that shop loses the mark. Ronny chose this on Dec 9, 2026.

## Considered Options

- **Read the inventory route.** Every shop's inventory route is `none` today. A route says how stock will reach us, not that it did.
- **Mark a shop with no stock lines.** A shop that sent us stock with no lines told us it has none, which is not the same as never sending any.
- **Count such a shop among those that cover none.** A player reads that as "has none of these cards", which we can't know yet.

## Consequences

- A shop keeps the mark until its first stock arrival is taken.
- Search answers carry no mark. Search shows only shops with a card in stock, and a marked shop has no stock lines.
- Each answer reads the stock arrivals in the same statement as its shops, so the mark always agrees with the stock read beside it.
- Every shop on a development database has a made-up stock arrival, so nothing is marked there until a shop's stock rows are deleted.
