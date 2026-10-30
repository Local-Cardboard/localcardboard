---
status: accepted
date: Oct 2026
---

# Drizzle over Prisma

Drizzle over Prisma for database access

**Why:** “Thin typed layer over SQL, chosen because it stays close to raw SQL for PostGIS and the search parser” ([`docs/architecture.md`, “Containers”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#containers))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Prisma. Heavier and further from SQL; Drizzle suits PostGIS and the search parser
