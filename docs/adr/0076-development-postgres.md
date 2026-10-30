---
status: accepted
date: Oct 29, 2026
---

# Postgres on the development machine

The development machine runs its own Postgres 18 + PostGIS 3.6, installed system-wide and reachable only from that machine. One database holds the full card file, prices and shops, loaded by the normal imports, for the search command and decision 67's side-by-side check. A separate database is for tests, which reset what they touch. Nothing there is backed up: it is rebuilt from the imports, and holds only development data (decision 66). Ronny chose this over Postgres in the account's home folder, PGlite saved to disk, or a CI run

**Why:** the quote below covers only the separate test database; why this setup was chosen over the others is under Considered options.

- “Tests reset the tables they touch, so point `DATABASE_URL` only at a throwaway database.” ([`CLAUDE.md`, “Commands”](https://github.com/healingpro/localcardboard/blob/136b21d/CLAUDE.md#commands))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Postgres in the account's home folder; PGlite saved to disk; a CI run. PGlite is untested at the full card file's size, and a CI run costs Actions minutes
