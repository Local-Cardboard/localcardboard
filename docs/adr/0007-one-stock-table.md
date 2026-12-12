# Put stock from every source behind one interface

**Partly shipped.** The [stock module](../../src/db/stock.ts) stores arrivals and exposes `cardStock` to [tests](../../test/stock.test.ts). The [public card route](../api/cards.md) shows printings and market prices. It still needs local copies.

Each stock import writes to one table of stock lines matched to Scryfall printings. Search reads a summary by printing and shop, and the planned card page will read stock through the same module. A new import route can then serve both without changing either reader.
