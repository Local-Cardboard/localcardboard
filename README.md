# Local Cardboard

Local Cardboard helps Magic players find cards in stock nearby, compare shop prices and buy at the shop. The local pilot is in development. Live stock feeds are planned.

## License and contributions

Copyright © 2026 Local Cardboard LLC. All rights reserved.

Local Cardboard is proprietary software. The source is public for viewing. No open-source license is granted. See the [license notice](LICENSE).

We do not accept external contributions, pull requests or feature requests. Please [report security vulnerabilities privately](SECURITY.md).

[Data credits and permissions](docs/architecture.md) · [Player API](docs/api/README.md) · [Shared types](packages/contracts/index.ts)

## Development setup

Run `bun install --frozen-lockfile` from the repository root with [Node](.nvmrc) and the Bun version in [package.json](package.json). `npm run` lists the commands.

Use `npm run dev` for the [API](apps/api/package.json) on port 3000. See the [settings template](apps/api/.env.example).

## Player frontend

The [search page](apps/web/app/page.tsx) defaults to mock data. Try `lightning` to see both sample cards. All web commands work without PostgreSQL or an API server.

To use a running player API, put its origin in `~/.config/localcardboard/api-base-url` and restart the frontend. The file holds only the address, for example `http://127.0.0.1:3000` for a local API. Every worktree on the machine uses it. An `API_BASE_URL` environment variable takes precedence. The frontend server fetches the first page of results, and card details when a player opens a result. Leave database credentials on the API host.

| From the repository root | What it does |
| --- | --- |
| `npm run web:dev` | Start development at http://127.0.0.1:3001 |
| `npm run web:theme` | Regenerate the theme after editing [DESIGN.md](apps/web/DESIGN.md) |

<!-- Temporary PR label synchronization test. -->
