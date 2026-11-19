---
status: accepted
date: Nov 18, 2026
---

# Greptile reviews a PR that changes product code once, when asked

A PR that changes product code (`drizzle`, or anything in `src` outside `src/dev` and `src/tools`) gets one Greptile review when it is ready, asked at Apex, Greptile's deepest tier (10 credits), by commenting `@greptileai review this at apex` on the PR. A PR that changes only docs or dev tooling is not sent. Greptile never reviews by itself (`.greptile/config.json` keeps `autoReview: []`). This is decided again when the free credits end: the startup offer runs six months from sign-up, and each credit costs $1 after.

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

- Nov 18, 2026 (Ronny, the same day): the review is asked at Apex. This is his choice, not something the audit measured. Most of the audit's findings came from reviews at Plus (3 credits), the tier the removed ADR 78 set: on #173, #188 and #267 Greptile had already reviewed at Plus before Apex was asked, and found 4 of those PRs' 7 product-code bugs and 32 of #267's 38 bugs. The Apex request on each came after, and 3 more product-code bugs and 6 more on #267 followed it. Each PR's summary still showed "Review tier: plus" after the request, so GitHub does not show whether those later reviews ran at Apex; the tier on the next review asked this way will. At about 30 to 40 product-code PRs a month (an estimate), Apex costs 300 to 400 of the 500 credits, in place of the 100 to 150 estimated above, which was for Plus. Credits left over expire, and when they run out reviews pause and nothing is charged. A request that names no tier gets the default set on Greptile's dashboard.
