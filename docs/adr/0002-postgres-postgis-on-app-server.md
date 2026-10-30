---
status: accepted
date: Oct 27, 2026
---

# PostgreSQL with PostGIS on the app server

PostgreSQL with PostGIS, self-hosted on the app server for the pilot

**Why:** the considered options below say why each one lost; nothing else was recorded in the repo or its PRs.

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: SQLite. One writer at a time, so imports would block the site; weaker location search
- Rejected: Notion as a database. Rate limits, no real search
- Rejected: Vultr managed Postgres (for database hosting). $30/mo for 2 GB, $50 with standby. Worth it once customers depend on uptime, not for the pilot
