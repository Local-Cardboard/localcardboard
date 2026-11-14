---
status: superseded by 0083
date: Nov 12, 2026
---

# Each model has one job, and our own reviews run on Sol

When tickets are built, Fable orchestrates and writes no ticket code beyond small review fixes; Opus 5.5 builds; a separate tester that didn't write the code runs the suite and tries the ticket's examples for real; Codex's Sol (`gpt-6.1-sol`, on high at most) only reviews: the ticket list once per milestone, each ticket before its PR opens, and one second opinion when work is stuck. Antigravity's Gemini 4 Hydrogen reads each code ticket once beside Sol before its PR opens, from #320 on, and decides nothing: no fix rounds, no last word, and no merge waits on it. Antigravity's other models hold a council seat and nothing else, and a council runs only when Ronny says "council". Sol has the last word on a finding Claude turns down: Claude fixes it or makes it a ticket. The table, the stuck ladder and the council's rules are in `docs/agents/models.md`; what Sol does in a review is in `docs/agents/sol-review.md`, and what Hydrogen does in `docs/agents/hydrogen-review.md`.

**Why:**

- Ronny, Nov 12, 2026 (#302, spec #311): Claude was reviewing Claude's code, and on Nov 11 a correct finding was turned down without being checked. He wants a reviewer without Claude's bias to have the last word on a turned-down bug.
- Cost. He brought a picture of a cost-efficient agent tree and revised it: the most expensive model orchestrates, Opus builds, cheaper models read and test. Sol stays on the $20 Codex plan, so it reviews and never builds, and no Codex credits are bought when it runs out: the review then runs on a fresh Claude thread and the PR says so.
- A tester that didn't write the code makes "done" mean seen working, not "the builder's tests pass".
- The roles lived in one memory file, and Codex and Antigravity read no file of ours. In the repo they hold in a session with no memory of Nov 12 (`AGENTS.md` for the reviewers).

**Considered options:**

- Rejected: Claude keeps reviewing its own tickets with a fresh thread. Cheaper in Codex quota, but the same model's blind spots; it stays as the fallback when Sol is at its limit.
- Rejected: Sol or Antigravity build tickets. The $20 plans don't have the room.
- Rejected: a council on every ticket PR. Three deep reviews a ticket is what the two fix rounds exist to avoid; Ronny can still say "council" on one.

**Changes:**

- Nov 12, 2026 (#342, Ronny in chat): Gemini 4 Hydrogen was released that day, and Ronny added it to our reviews beside Sol. It reads each code ticket once before its PR opens, on Antigravity at thinking level high. Fix rounds stay with Sol alone, Sol keeps the last word on a finding Claude turns down, and no merge waits on Hydrogen: if it is out of quota or can't be reached, the PR goes on with Sol alone and says so. Why one read and no wait: a second model finds the most on the first read, and Google publishes no number for the plan's allowance, with users reporting lockouts of several days (`docs/research/codex-and-antigravity.md`). The council's Antigravity seat is unchanged. Its brief is `docs/agents/hydrogen-review.md`.
- Nov 13, 2026, replaced by decision 83 (Ronny, plan #402, spec #404): Opus builds screens, motion, SQL and search grammar, Sol builds tools, scripts and well-tested backend, and Astra only hard or ambiguous tickets; the other vendor reviews each ticket, and a builder that fails twice gets one Astra opinion. Antigravity (Hydrogen, Argon) is no longer used.
