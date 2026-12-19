# Local Cardboard

Local Cardboard helps Magic players find cards in stock nearby, compare shop prices and buy at the shop. The Tulsa pilot is in development. Live stock feeds are planned.

The backend stays at the repository root. The [player frontend](apps/web/package.json) uses [shared reply types](packages/contracts/index.ts) from `@localcardboard/contracts`.

## Player frontend

Use Node 24 and Bun 1.4.4. Run `bun install --frozen-lockfile` at the root. The [placeholder page](apps/web/app/page.tsx) uses made-up shops and prices. All web commands work without PostgreSQL or an API server.

| From the repository root | What it does |
| --- | --- |
| `npm run web:dev` | Start development at http://127.0.0.1:3001 |
| `npm run web:lint` | Check code, formatting and unused files and dependencies |
| `npm run web:typecheck` | Check routes, TypeScript and shared contract usage |
| `npm run web:test` | Run Vitest in the web workspace |
| `npm run web:build` | Build the production frontend |
| `npm run web:start` | Serve that build at http://127.0.0.1:3001 |

Inside `apps/web`, use the same script names without `web:`, for example `npm test`. Put web tests in `apps/web/test/**/*.test.{ts,tsx}`. Root `npm test` runs the backend suite under `test/`.

## Backend

- [Install and launch a verification copy](.agents/skills/verify-localcardboard/SKILL.md#launch). See [task guides](AGENTS.md), [testing](docs/agents/testing.md) and [player journey verification](.agents/skills/verify-localcardboard/SKILL.md).
- See [local development](docs/agents/local-dev.md) for shared services and [card assets](docs/agents/dev-assets.md) for frontend previews.
- Follow the [routes and data flow](docs/architecture.md#3-system-overview). The [player API guide](docs/api/README.md) explains the [JSON reply types](docs/api/contract.ts), [card details and shop offers](docs/api/cards.md).
