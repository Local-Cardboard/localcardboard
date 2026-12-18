# Local Cardboard

Local Cardboard helps Magic players find cards in stock nearby, compare shop prices and buy at the shop. The Tulsa pilot is in development. Live stock feeds are planned.

This repository holds the API, database schema, imports and search daemon. The [player web app](https://github.com/Local-Cardboard/localcardboard-web) lives separately.

- Start with [installation and task guides](AGENTS.md), [testing](docs/agents/testing.md) or [player journey verification](.agents/skills/verify-localcardboard/SKILL.md).
- See [local development](docs/agents/local-dev.md) for shared services and [card assets](docs/agents/dev-assets.md) for frontend previews.
- Follow the [routes and data flow](docs/architecture.md#3-system-overview). The [player API guide](docs/api/README.md) explains the [JSON reply types](docs/api/contract.ts), [card details and shop offers](docs/api/cards.md).

December 2026 reviews cover the [card-to-shop journey](docs/backend-review.md) and [backend architecture](docs/audit/backend-architecture-audit.md).
