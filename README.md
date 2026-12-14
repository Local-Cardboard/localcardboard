# Local Cardboard

Local Cardboard helps Magic players find a card in stock at a local game shop and sends them to the shop to buy it. The pilot covers Tulsa. Scryfall supplies card data and MTGJSON supplies market prices. Shops choose how to share their stock.

This repository holds the backend. The player-facing UI lives in a separate repository.

- [Decisions by task](docs/adr/README.md) links each choice to its reasons, current status and evidence.
- [Architecture](docs/architecture.md) lists the live routes and how they get their data. The [player API contract](docs/api/README.md) types every reply for the web app. [Card details](docs/api/cards.md) show printings, market prices and local copies.
- [Agent guide](AGENTS.md) covers setup and points to the guides for each task.
- [Dev card assets](docs/agents/dev-assets.md) shows how to fetch a printing, its faces, pictures, market prices and rulings for a frontend preview.
- [December 11 backend review](docs/backend-review.md) follows a player from a card name to a shop and shows where the trip breaks down.
