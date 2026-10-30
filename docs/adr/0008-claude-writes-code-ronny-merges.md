---
status: accepted
date: Oct 27, 2026
---

# Claude writes the code; Ronny approves merges

Claude writes all code, one milestone per branch, Ronny approves merges; CI on GitHub Actions

**Why:** a reason was recorded only for running CI on GitHub Actions; none for the rest.

- “GitHub Actions runs tests, builds the site, and deploys to Vultr, keeping memory-heavy Next.js builds off the 4 GB server.” ([`docs/architecture.md`, “6. Cross-cutting concerns”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#6-cross-cutting-concerns))
