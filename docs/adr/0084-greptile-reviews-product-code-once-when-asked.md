---
status: accepted
date: Nov 18, 2026
---

# Greptile reviews a PR that changes product code once, when asked

A PR that changes product code (`drizzle`, or anything in `src` outside `src/tools`) gets one Greptile review when it is ready, asked at Plus, Greptile's middle tier (3 credits), by commenting `@greptileai review this at plus` on the PR. A PR that changes only docs or dev tooling is not sent. Greptile never reviews by itself (`.greptile/config.json` keeps `autoReview: []`). Until the month's free credits reset on Dec 1, 2026, no PR asks for a review (LCB-129). This is decided again when the free credits end: the startup offer runs six months from sign-up, and each credit costs $1 after.

**Why:**

- Ronny, Nov 18, 2026, after an audit of every Greptile comment on our PRs: keep Greptile and change how it is asked. Since #465 removed the workflow docs, nothing said when to ask it, so it was off in practice.
- The audit read the 154 inline comments Greptile left on 47 PRs from Nov 3 to 18, 2026, and sorted each thread by the comment and our written reply. 119 were true and fixed (77%), 5 true and put off, 17 turned down as not worth acting on (11%), 2 wrong (1%), and 11 never answered.
- 95 of the 119 fixed were bugs in behaviour, and 31 of those were shown by a failing test or a measurement before the fix. 80 of the 95 were raised by no other reviewer on GitHub. On the PRs CodeRabbit also read, 29 of its 44 were Greptile's alone. Claude and Codex reviewed in threads, not on GitHub, so their overlap is not counted.
- Only 9 of the 95 were in product code, and no other reviewer raised any of them. Seven came from #173 (search: "did you mean" wrote `lightning boltt:instant`, and `fire // ice` found no card) and #188 (stock and imports: an import silently dropped the first printings, and two stock writes for one shop could mix); the other two were in the search bar's components (#267, #403). The other 86 were in dev tooling: 37 on the motion inspector's PR alone (#267), and 38 in files since deleted (the old workflow's hooks and PR scripts). Product code is where a missed bug reaches a player, and where Greptile found what nothing else did.
- Its P1 label tells us nothing: 74% of P1 findings were true, against 83% of P2.
- Credits: about 480 went from Nov 3 to 13 under the earlier rules (542 left on Nov 3, 63 on Nov 13; 43 of them expired unspent on Nov 5), roughly 4 credits for each true finding. One review on each product-code PR is expected to cost about 100 to 150 of the 500 a month (an estimate, not measured).

**Considered options:**

- Rejected: dropping Greptile. On product code it caught 9 bugs that no other reviewer raised, and it costs nothing while the free credits last.
- Rejected: reviewing every PR by itself when it opens. At about 125 to 180 merged PRs a month that is 125 to 180 credits at the 1-credit tier or 375 to 540 at the 3-credit tier, and most of those PRs are docs or tooling, where its findings matter least.
- Rejected: reviewing every push, the rule in the removed ADR 78. It spent 33 credits in two hours on Nov 11, 2026.

**Changes:**

- Nov 18, 2026 (Ronny, the same day): the review is asked at Plus, and the comment names the tier, so it holds while the dashboard's default is Plus or lower (a request can raise the tier above the default, not lower it). Plus is the tier the audit measured: the removed ADR 78 set it, and Greptile's Plus reviews found 4 of the 7 product-code bugs on #173 and #188, and 32 of #267's 38 bugs, before anything else was asked. This is the tier behind the estimate of 100 to 150 credits a month above; 30 to 40 product-code PRs at 3 credits is 90 to 120. Rejected: Apex (10 credits) on every product-code PR, 300 to 400 credits a month at about 30 to 40 such PRs. Apex was asked once on each of those three PRs after the Plus reviews, and 3 more product-code bugs on #173 and #188 and 6 more bugs on #267 followed, but each PR's summary still showed "Review tier: plus", so nothing shows those later reviews ran at Apex, or that the tier and not a second read found them. Rejected: Base (1 credit), the dashboard's default until today. No review of product code is known to have run at it.
- Nov 23, 2026, in #543: the boundary no longer names `src/dev`. #522 deleted that folder with the motion inspector on Nov 21, 2026, and changed `AGENTS.md`'s rule but not this file. No file moves in or out of product code.
- Nov 28, 2026 (Ronny, LCB-129): reviews are paused while the free credits are spent. Greptile answered the request on #527 on Nov 23 with "Your organization has run out of review credits". No request since then has had any answer, #528's that same day and #717's on Nov 27 included. Threads waited for a review that never came until Ronny stopped them, 8 times in T3's thread records. No PR asks for a review until the credits reset on Dec 1, 2026. Before the first request after that, check that they are back: LCB-129 stays open until a request gets an answer again.
