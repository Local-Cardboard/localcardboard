"""Proofs of the daemon client's time arithmetic, for any time left and any delay.

Claims, and the code each stands for (all in apps/api/src/db):
  split      A request's wait and the daemon's own limit are above 0, and the limit ends first,
             so a daemon that gives up says so before the client stops listening.
             search/daemon-client.ts send
  halves     With the Postgres fallback, each call that ends within its wait leaves at least half
             of what was left. A search makes up to five calls, so several slow ones in a row
             can leave Postgres less than half of the player's time. send and withTables
  grace      Without the fallback, no call ends later than the deadline and its grace.
  polling    The wait for a pending stock publication ends within 1,250 ms, one recheck and one
             read of each generation, leaves Postgres its share less one recheck and one read,
             and rechecks at most 63 times in 5 s. search/daemon-client.ts publishedGeneration
  sharing    A player sharing another's lookup always waits for more than 0 ms, as long as the
             search limit is over the 4 s a player can wait in line.
             search/search-endpoint.ts waitForSearch and answerBy

Times are real numbers, where the code has doubles. Each claim is one step of an induction over
calls or rechecks. Before proving, the script runs this translation beside the real client on
random times. Every claim has a broken version that must fail.

Run from the repo root: "$Z3PY" .agents/skills/verify-invariants/smt/daemon-client.py
"""

import json
import random
import subprocess
import sys
from pathlib import Path

from z3 import And, If, Not, Real, Reals, Solver, sat, unsat

ROOT = Path(__file__).resolve().parents[4]
GRACE, SUGGEST_GRACE = 1_000, 50
WAIT, RECHECK = 1_250, 40
SEARCH_LIMIT, LINE_WAIT = 5_000, 4_000
failures = 0


def report(ok, text):
    global failures
    failures += not ok
    print(text if ok else f"FAILED {text}")


def holds(name, claim, given):
    solver = Solver()
    solver.add(*given)
    if solver.check() != sat:
        return report(False, f"empty {name}: no times meet its conditions")
    solver.add(Not(claim))
    found = solver.check()
    report(found == unsat, f"proved {name}" if found == unsat else f"{name}: {found}")


def breaks(name, claim, given):
    solver = Solver()
    solver.add(*given, Not(claim))
    found = solver.check()
    report(found == sat, f"broken as expected {name}" if found == sat else f"missed {name}: {found}")


def split(left, fallback, grace, smaller=min):
    """The client's wait and the daemon's limit for a request with `left` ms to go."""
    if not fallback:
        return left + grace, left
    wait = left / 2
    return wait, wait - smaller(GRACE, wait / 5)


def polls(limit, reads):
    """When publishedGeneration gives up, and its reads, on one generation that stays pending."""
    now, until, count = 0, None, 0
    while True:
        now += reads[count]
        count += 1
        if limit - now < 2 * WAIT or (until is not None and now >= until):
            return now, count
        if until is None:
            until = now + WAIT
        now += RECHECK


def same_as_the_code():
    rng = random.Random(1093)
    lefts = [rng.uniform(0.01, 6_000) for _ in range(500)]
    asked = [(left, rng.random() < 0.5, rng.choice([GRACE, SUGGEST_GRACE])) for left in lefts]
    waits = [
        (rng.choice([2_500, 2_501, 3_000, 5_000, rng.uniform(100, 9_000)]),
         [rng.choice([0, 1, 7, rng.uniform(0, 400)]) for _ in range(200)])
        for _ in range(300)
    ]
    script = """
      const timers = require("node:timers/promises");
      let now = 0;
      timers.setTimeout = async (ms) => void (now += ms);
      performance.now = () => now;
      const { publishedGeneration, SearchDaemon } = await import(process.argv[1] + "/daemon-client.ts");
      const { MESSAGES } = await import(process.argv[1] + "/daemon-connection.ts");
      const { asked, waits } = JSON.parse(await Bun.stdin.text());
      const daemon = new SearchDaemon("@none");
      let sent;
      daemon.connection.call = async ({ timeLimitMs }, waitMs) => {
        sent = [waitMs, timeLimitMs];
        return { ok: true, messages: MESSAGES };
      };
      const splits = [];
      for (const [left, fallback, grace] of asked) {
        now = 0;
        await daemon.send({ op: "ping" }, left, fallback, undefined, grace);
        splits.push(sent);
      }
      const row = { revision: 2n, publishedRevision: 1n, fullRevision: 0n, generation: "a" };
      const polls = [];
      for (const [limit, reads] of waits) {
        now = 0;
        let count = 0;
        const from = async () => ((now += reads[count++]), [row]);
        const tx = { execute: async () => [], select: () => ({ from }) };
        const db = { transaction: (work) => work(tx) };
        const generation = await publishedGeneration(db, limit, true);
        polls.push([now, count, generation ?? null]);
      }
      console.log(JSON.stringify({ splits, polls }));
    """
    ran = subprocess.run(
        ["bun", "-e", script, str(ROOT / "apps/api/src/db/search")],
        input=json.dumps({"asked": asked, "waits": waits}),
        capture_output=True, text=True, check=True, cwd=ROOT / "apps/api",
    )
    real = json.loads(ran.stdout)
    close = lambda a, b: all(abs(x - y) < 1e-6 for x, y in zip(a, b))
    apart = [one for one, sent in zip(asked, real["splits"]) if not close(split(*one), sent)]
    report(not apart, f"{len(asked)} requests are split as the code splits them")
    apart = [
        (limit, polls(limit, reads), done)
        for (limit, reads), done in zip(waits, real["polls"])
        if not close(polls(limit, reads), done[:2]) or done[2] is not None
    ]
    report(not apart, f"{len(waits)} waits end when the code's do")


same_as_the_code()

least = lambda a, b: If(a < b, a, b)
left, used, share, whole = Reals("left used share whole")
wait, limit = split(left, True, GRACE, least)
holds("split: the daemon gives up first, with the fallback", And(limit > 0, limit < wait), [left > 0])
wait_alone, limit_alone = split(left, False, SUGGEST_GRACE)
holds("split: the daemon gives up first, without it",
      And(limit_alone > 0, limit_alone < wait_alone), [left > 0])
breaks("split: the daemon has all the player's time", limit >= left, [left > 0])

within = [whole > 0, share > 0, left >= whole * share, used >= 0, used <= wait]
holds("halves: a call leaves at least half", left - used >= whole * share / 2, within)
holds("halves: some time is always left", left - used > 0, within)
used_next = Real("used_next")
breaks("halves: two calls leave at least half of it all", left - used - used_next >= whole / 2,
       [left == whole, whole > 0, used >= 0, used <= wait, used_next >= 0,
        used_next <= (left - used) / 2])

now, deadline, grace, end = Reals("now deadline grace end")
last = [now < deadline, grace >= 0, end <= now + split(deadline - now, False, grace)[0]]
holds("grace: a call ends by the deadline and its grace", end <= deadline + grace, last)
breaks("grace: a call ends by the deadline", end <= deadline, last)

# `first` is when a generation was first read pending. The last recheck wait began at `began`.
# The timer can fire late, and the read after it can take any time.
first, began, late, read, delays = Reals("first began late read delays")
back = began + RECHECK + late + read
polling = [first >= 0, began >= first, began < first + WAIT, late >= 0, read >= 0,
           deadline - began >= 2 * WAIT]
holds("polling: ends soon after 1,250 ms", back <= first + WAIT + RECHECK + late + read, polling)
holds("polling: leaves Postgres its share",
      deadline - back >= 2 * WAIT - RECHECK - late - read, polling)
breaks("polling: leaves Postgres all of its share", deadline - back >= 2 * WAIT, polling)
# Each wait lasts a recheck at least, so the n-th begins no sooner than (n - 1) rechecks in.
counted = [delays >= 1, began >= (delays - 1) * RECHECK, SEARCH_LIMIT - began >= 2 * WAIT]
holds("polling: rechecks at most 63 times", delays < 64, counted)
breaks("polling: rechecks at most 62 times", delays < 63, counted)

# A player let into the line was let in before `until`. The turn that lets them in can take a
# while before it starts to wait.
started, admitted, turn = Reals("started admitted turn")


def sharing(search_limit):
    until = started + min(LINE_WAIT, search_limit)
    return started + search_limit - (admitted + turn) > 0, [admitted < until, turn >= 0]


claim, given = sharing(SEARCH_LIMIT)
holds("sharing: waits for some time", claim,
      [*given, turn <= SEARCH_LIMIT - LINE_WAIT])
claim, given = sharing(LINE_WAIT)
breaks("sharing: with a search limit of 4 s", claim, [*given, turn <= 1])

sys.exit(1 if failures else 0)
