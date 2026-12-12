# Put stock from every source behind one interface

**Partly shipped.** The [stock module](../../src/db/stock.ts) stores arrivals. Both [card routes](../api/cards.md) show the selected printing's stock by shop. Opening a search price with its original copy filters is still planned.

Each stock import writes to one table of stock lines matched to Scryfall printings. Search reads a summary by printing and shop, and the card page reads stock through the same module. A new import route can then serve both without changing either reader.
