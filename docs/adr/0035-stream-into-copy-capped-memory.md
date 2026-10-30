---
status: accepted
date: Oct 28, 2026
---

# Imports stream into COPY with capped memory

Imports stream large files from disk into `COPY`, apply changes in one transaction, and run with capped memory (for Scryfall: a 256 MB heap, and Node's young generation held to two 4 MB halves)

**Why:**

- “Node lets its short-lived "young generation" grow with the heap limit, and the heap cap doesn't cover it. It's made of two halves (semi-spaces). Capping each at 4 MB brought the peak to 161 MB, download included, at the same speed (about 15 seconds).” ([`SPEC.md` as of 5f14bad, “What gets built”](https://github.com/healingpro/localcardboard/blob/5f14bad/SPEC.md#what-gets-built))
- “The first real run peaked at **257 MB**, just over the cap.” ([PR #17](https://github.com/healingpro/localcardboard/pull/17))
- “Keeping memory use low on a 4 GB server” ([issue #9](https://github.com/healingpro/localcardboard/issues/9))
- “**4 GB may be tight** with Postgres, Next.js and imports resident.” ([`docs/architecture.md`, “10. Risks and technical debt”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#10-risks-and-technical-debt))
- “The whole text is longer than Node's maximum string length (536,870,888, `buffer.constants.MAX_STRING_LENGTH`), so it cannot be read as one string.” ([`docs/research/scryfall-card-data.md`, “1. Bulk data files”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#1-bulk-data-files))
