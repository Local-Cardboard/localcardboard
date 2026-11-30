---
status: accepted
date: Nov 18, 2026
---

# Greptile reviews a PR that changes product code once, when asked

A ready PR that changes product code (`drizzle`, or anything in `src` outside `src/tools`) is eligible for one Greptile review at Plus (3 credits). Keep automatic reviews off in `.greptile/config.json` (`autoReview: []`). Follow the [December review procedure](#december-review-procedure) for limits and fallback.

**Why:**

- Ronny, Nov 18, 2026, after an audit of every Greptile comment on our PRs: keep Greptile and change how it is asked. Since #465 removed the workflow docs, nothing said when to ask it, so it was off in practice.
- The audit read the 154 inline comments Greptile left on 47 PRs from Nov 3 to 18, 2026, and sorted each thread by the comment and our written reply. 119 were true and fixed (77%), 5 true and put off, 17 turned down as not worth acting on (11%), 2 wrong (1%), and 11 never answered.
- 95 of the 119 fixed were bugs in behaviour, and 31 of those were shown by a failing test or a measurement before the fix. 80 of the 95 were raised by no other reviewer on GitHub. On the PRs CodeRabbit also read, 29 of its 44 were Greptile's alone. Claude and Codex reviewed in threads, not on GitHub, so their overlap is not counted.
- Only 9 of the 95 were in product code, and no other reviewer raised any of them. Seven came from #173 (search: "did you mean" wrote `lightning boltt:instant`, and `fire // ice` found no card) and #188 (stock and imports: an import silently dropped the first printings, and two stock writes for one shop could mix); the other two were in the search bar's components (#267, #403). The other 86 were in dev tooling: 37 on the motion inspector's PR alone (#267), and 38 in files since deleted (the old workflow's hooks and PR scripts). Product code is where a missed bug reaches a player, and where Greptile found what nothing else did.
- Its P1 label tells us nothing: 74% of P1 findings were true, against 83% of P2.
- The balance fell from 542 on Nov 3 to 63 on Nov 13. Of the 479-credit drop, 43 expired unused on Nov 5. That implies about 436 credits spent under the earlier rules if there were no other balance adjustments. The Nov 18 estimate for one Plus review per product-code PR was 100 to 150 credits a month.

**Considered options:**

- Rejected: dropping Greptile. On product code it caught 9 bugs that no other reviewer raised, and it costs nothing while the free credits last.
- Rejected: reviewing every PR by itself when it opens. At about 125 to 180 merged PRs a month that is 125 to 180 credits at the 1-credit tier or 375 to 540 at the 3-credit tier, and most of those PRs are docs or tooling, where its findings matter least.
- Rejected: reviewing every push, the rule in the removed ADR 78. It spent 33 credits in two hours on Nov 11, 2026.

**Changes:**

- Nov 18, 2026 (Ronny, the same day): the review is asked at Plus, and the comment names the tier, so it holds while the dashboard's default is Plus or lower (a request can raise the tier above the default, not lower it). Plus is the tier the audit measured: the removed ADR 78 set it, and Greptile's Plus reviews found 4 of the 7 product-code bugs on #173 and #188, and 32 of #267's 38 bugs, before anything else was asked. This is the tier behind the estimate of 100 to 150 credits a month above; 30 to 40 product-code PRs at 3 credits is 90 to 120. Rejected: Apex (10 credits) on every product-code PR, 300 to 400 credits a month at about 30 to 40 such PRs. Apex was asked once on each of those three PRs after the Plus reviews, and 3 more product-code bugs on #173 and #188 and 6 more bugs on #267 followed, but each PR's summary still showed "Review tier: plus", so nothing shows those later reviews ran at Apex, or that the tier and not a second read found them. Rejected: Base (1 credit), the dashboard's default until today. No review of product code is known to have run at it.
- Nov 23, 2026, in #543: the boundary no longer names `src/dev`. #522 deleted that folder with the motion inspector on Nov 21, 2026, and changed `AGENTS.md`'s rule but not this file. No file moves in or out of product code.
- Nov 28, 2026 (Ronny, LCB-129): reviews were paused until the next credit grant. Greptile answered the request on #527 on Nov 23 with "Your organization has run out of review credits". Subsequent requests went unanswered, including #528 on Nov 23 and #717 on Nov 27. T3 recorded eight times when Ronny stopped a thread waiting for Greptile.
- Nov 30, 2026 (Ronny): [LCB-129](https://linear.app/local-cardboard/issue/LCB-129/greptile-hasnt-answered-a-review-request-on-any-pr-since-at-least-717) closed after the dashboard showed 500 credits expiring Dec 30. GitHub shows 16 completed Plus reviews after the Nov 18 change, worth 48 credits. Of the other 62 requests, one received the credit refusal and 61 received no answer. The Nov 30 analytics export counts those 62 requests as review activity and contains no credit transactions. The 48 visible credits leave 15 of the Nov 13 balance unexplained, including any spend between the snapshot and the policy change. The December cap and fallback protect the remaining weeks and give agents a deadline to switch reviewers.

## December review procedure

Apply this budget from Dec 1, 2026 through the grant's expiry on Dec 30.

- **Routine cap.** In Chicago time, allow 75 credits (25 Plus requests) in each seven-day window starting Dec 1, 8, 15, and 22, 2026. Allow 18 credits (six requests) for Dec 29–30 before the dashboard's expiry cutoff. Unused weekly capacity expires at the end of each window. When requests compete for capacity, prioritize migrations and changes that could corrupt stock, imports, or search results.
- **Urgent-fix reserve.** Set aside 60 credits (20 Plus requests) for fixes for active outages, security issues, or data loss or corruption. Use this reserve when the routine cap is reached and the fix qualifies. The routine cap and reserve allow up to 378 credits out of the 500-credit grant.
- **Before asking.** Share one ledger across agents and have one coordinator record reservations so concurrent requests cannot overrun the cap. Count 3 credits per request, including pending requests, against its window or the reserve. Reconcile actual spend against completed reviews and the dashboard balance. Before the first request, confirm the balance and that the effective tier will be Plus. After reserving, comment `@greptileai review this at plus` once. Use the fallback if the budget, balance, effective tier, or reservation cannot be confirmed.
- **Fallback.** If there is no capacity for the request, use an independent reviewer. If Greptile has no completed review after 15 minutes, switch to an independent reviewer. In either case, record the reason on the PR and keep the green CI requirement on the current head. Send at most one request per PR, including after silence. On an explicit credit refusal, pause requests across all agents until the available balance is confirmed. After the December grant expires, use the fallback until the next budget is confirmed.
