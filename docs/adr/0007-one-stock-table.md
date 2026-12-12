# Put stock from every source behind one interface

**Shipped.** The [stock module](../../src/db/stock.ts) stores arrivals. Both [card routes](../api/cards.md) show the selected printing's stock by shop. The [card route](../api/cards.md#open-a-picture-or-a-shop-price) checks the current copies behind a shop price with the original search filters.

Each stock import writes to one table of stock lines matched to Scryfall printings. Search reads a summary by printing and shop, and the card page reads stock through the same module. A new import route can then serve both without changing either reader.
