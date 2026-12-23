# Local Cardboard

Local Cardboard helps Magic players find cards in stock nearby, compare shop prices and buy at the shop. The local pilot is in development. Live stock feeds are planned.

## License and contributions

Copyright © 2026 Local Cardboard LLC. All rights reserved.

Local Cardboard is proprietary software. The source is public for viewing. No open-source license is granted. See the [license notice](LICENSE).

We do not accept external contributions, pull requests or feature requests. Please [report security vulnerabilities privately](SECURITY.md).

## Development setup

Use Node 26 and Bun 1.5.0. For manual setup, run `bun install --frozen-lockfile` at the root. Commit the single root lockfile when dependencies change.
Deployment hosts also need the full install for `tsx` and `drizzle-kit`.

| Workspace | What belongs here |
| --- | --- |
| [apps/api](apps/api/package.json) | Player API, database, migrations, imports, Rust search daemon and backend tests |
| [apps/web](apps/web/package.json) | Player website and its tests |
| [packages/contracts](packages/contracts/index.ts) | Shared reply types from `@localcardboard/contracts` |

Run repository checks, Git hooks and deployment scripts from the root. Both apps can run their own scripts from their workspace directories.

## Player frontend

The [search page](apps/web/app/page.tsx) defaults to mock data. Try `lightning` to see both sample cards. All web commands work without PostgreSQL or an API server.

To use a running player API, put its origin in `~/.config/localcardboard/api-base-url` and restart the frontend. The file holds only the address, for example `http://127.0.0.1:3000` for a local API. Every worktree on the machine uses it. An `API_BASE_URL` environment variable takes precedence. The frontend server fetches the first page of results, and card details when a player opens a result. Leave database credentials on the API host.

With an origin configured, the homepage opens in live mode. Use **Switch to mock data** to work offline or **Switch to live API** to reconnect. The URL keeps the selected mode and search text. A failed live request shows an error and keeps the switch available.

| From the repository root | What it does |
| --- | --- |
| `npm run web:dev` | Start development at http://127.0.0.1:3001 |
| `npm run web:lint` | Check code, formatting and unused files and dependencies |
| `npm run web:typecheck` | Check routes, TypeScript and shared contract usage |
| `npm run web:test` | Run Vitest in the web workspace |
| `npm run web:theme` | Regenerate the theme after editing [DESIGN.md](apps/web/DESIGN.md) |
| `npm run web:build` | Build the production frontend |
| `npm run web:start` | Serve that build at http://127.0.0.1:3001 |

Inside `apps/web`, use the same script names without `web:`, for example `npm test`. Put web tests in `apps/web/test/**/*.test.{ts,tsx}`.

## Backend

From the root or `apps/api`, run `npm run dev` for the API on http://127.0.0.1:3000. Use `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` for checks. Root lint and typecheck also cover repository tools. Read the [test database rules](docs/agents/testing.md#running-tests) before running tests.

Backend commands run in `apps/api`, including when started from the root. For example, `npm test -- test/contract.test.ts` runs [the contract tests](apps/api/test/contract.test.ts). Use absolute paths for files outside the workspace. Move local Next.js environment files to `apps/api` when upgrading a checkout. See the [settings template](apps/api/.env.example).

- [Install and launch a verification copy](.agents/skills/verify-localcardboard/SKILL.md#launch). See [task guides](AGENTS.md), [testing](docs/agents/testing.md) and [player journey verification](.agents/skills/verify-localcardboard/SKILL.md).
- See [local development](docs/agents/local-dev.md) for shared services and [card assets](docs/agents/dev-assets.md) for frontend previews.
- Follow the [routes and data flow](docs/architecture.md#3-system-overview). The [player API guide](docs/api/README.md) explains the [JSON reply types](docs/api/contract.ts), [card details and shop offers](docs/api/cards.md).
