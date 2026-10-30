---
status: accepted
date: Oct 28, 2026
---

# Shop hours and events come from shops or confirmed drafts

Shops carry weekly hours, weekly events and a "checked on" date, from the shops or from web-search drafts Ronny confirms, never from reading shop websites

**Why:** “One-off and irregular shop dates, which go stale too fast for the M1 file-and-PR process.” ([issue #15](https://github.com/healingpro/localcardboard/issues/15))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Google Places API. Results can't be stored (only place IDs may be kept); hours are in the Place Details Enterprise tier, 1,000 free requests a month; results may only be shown on a Google map ([policies](https://developers.google.com/maps/documentation/places/web-service/policies), checked Oct 28, 2026)
- Rejected: Reading shop websites. No scraping of any shop website, even with permission; several shops' terms ban it outright
