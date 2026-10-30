---
status: accepted
date: Oct 28, 2026
---

# Shop map points are looked up once and saved

Shop map points are looked up once (Census geocoder, or placed by hand) and saved in the file; nothing is geocoded at run time

**Why:** the quotes below explain why points may be placed by hand; why nothing is geocoded at run time is under Considered options.

- “They replaced the Census points, which sat 22–600 m off the buildings because the Census estimates a point along the street from house-number ranges.” ([`SPEC.md` as of d5ec891, “Map points”](https://github.com/healingpro/localcardboard/blob/d5ec891/SPEC.md#map-points))
- “replacing the Census estimates (which were 22–600 m off)” ([PR #16](https://github.com/healingpro/localcardboard/pull/16))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Geocoding at run time. Same answer every time; adds an outside dependency, rate limits and keys for nothing
