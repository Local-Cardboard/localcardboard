---
status: accepted
date: Oct 27, 2026
---

# One Vultr server in Dallas behind Cloudflare

One Vultr High Performance server in Dallas (2 vCPU / 4 GB) with automatic backups; Cloudflare free plan in front

**Why:** “Nationwide coverage doesn't change the design: Dallas with Cloudflare serves the US” ([`docs/architecture.md`, “11. Cost and scale-up path”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#11-cost-and-scale-up-path))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Vercel. Free plan bans commercial use; Pro is $20/mo per developer plus uncapped usage; function time limits break large imports; no database included ([pricing](https://vercel.com/pricing), [fair use](https://vercel.com/docs/limits/fair-use-guidelines))
- Rejected: 1 vCPU / 2 GB ($14.40 with backups) as the server size. Too tight to run Next.js, Postgres and imports together
- Rejected: Other regions than Dallas. Central, so one server answers most of the US quickly; Cloudflare caches the rest

**Changes:**

- Nov 21, 2026 (Ronny, after the search-speed hillclimb in #514): the server's size is open. 2 vCPU / 4 GB was the Oct 27 plan; the size is chosen when the server is built, from what search and the imports need, and Ronny is willing to pay for a larger one. One Vultr server in Dallas behind Cloudflare stands.
