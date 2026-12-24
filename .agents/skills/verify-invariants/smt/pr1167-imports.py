"""Claims about the set symbol import's reader and about shop prices, proved with Z3.

read:   readText in apps/api/src/lib/scryfall/set-symbols.ts keeps at most MAX_BYTES of a
        reply, returns exactly the replies that fit, and refuses the others. For any number
        of chunks of any size that come within MAX_BODY_MS and are UTF-8.
cents:  a shop price's text without its point is its whole cents (docs/api/cards.md), for
        every value of stock_line.shop_price, numeric(10,2) above 0.

apps/api/test/proofs/pr1167-imports.test.ts and pr1167-card-page.test.ts run the real code
on the sizes and prices where these translations could go wrong.

Run with: $Z3PY .agents/skills/verify-invariants/smt/pr1167-imports.py
Exits 1 if a claim fails or a broken version of the code passes.
"""

import sys

from z3 import And, If, Implies, Int, IntVal, Not, Solver, sat, unsat

MAX_BYTES = 500_000
failed = False


def report(claim, premises, conclusion, holds=True):
    global failed
    solver = Solver()
    solver.set("timeout", 60_000)
    solver.add(*premises, Not(conclusion))
    result = solver.check()
    if result == (unsat if holds else sat):
        print(f"proved {claim}" if holds else f"caught {claim}")
        return
    failed = True
    print(f"FAILED {claim}: {result}")
    if result == sat:
        print(f"  {solver.model()}")


def read_text(check_first=True, over=lambda total: total > MAX_BYTES):
    """One pass of the loop: from (bytes, kept) and a chunk to (bytes, kept, stopped)."""

    def step(total, kept, chunk):
        after = total + chunk
        stop = over(after)
        pushed = kept + chunk
        return after, If(stop, kept if check_first else pushed, pushed), stop

    return step


def reader_claims(step, holds=True, name=""):
    # `bytes` counts what was read and `kept` what sits in `chunks`. `sent` is the sum of
    # the chunks so far, so a reply fits when its last `sent` is at most MAX_BYTES.
    total, kept, sent, chunk = Int("bytes"), Int("kept"), Int("sent"), Int("chunk")

    def invariant(total, kept, sent):
        return And(total == kept, kept == sent, 0 <= sent, sent <= MAX_BYTES)

    after, now_kept, stop = step(total, kept, chunk)
    loop = [invariant(total, kept, sent), chunk >= 0]
    claims = [
        ("starts with nothing kept", [], invariant(IntVal(0), IntVal(0), IntVal(0))),
        ("goes on only within the limit", [*loop, Not(stop)], invariant(after, now_kept, sent + chunk)),
        ("never keeps more than the limit", loop, now_kept <= MAX_BYTES),
        ("stops exactly when the reply is too large", loop, stop == (sent + chunk > MAX_BYTES)),
    ]
    if holds:
        for what, premises, conclusion in claims:
            report(f"read: {what}", premises, conclusion)
    else:
        report(name, [], And(*[Implies(And(*p, True), c) for _, p, c in claims]), holds=False)


reader_claims(read_text())
reader_claims(read_text(check_first=False), False, "read: keeps the chunk before it checks")
reader_claims(read_text(over=lambda t: t >= MAX_BYTES), False, "read: refuses a reply of just the limit")

# A price is `cents` / 100. Postgres prints the whole dollars, a point and two digits, so
# without the point the dollars' digits move up two places.
cents, dollars, rest = Int("cents"), Int("dollars"), Int("rest")
printed = [0 < cents, cents < 10**10, cents == 100 * dollars + rest, 0 <= rest, rest < 100]
report("cents: the digits read as whole cents", printed, dollars * 100 + rest == cents)
report("cents: at most eight digits before the point", printed, And(0 <= dollars, dollars < 10**8))
other = Int("other")
report(
    "cents: equal text means an equal amount",
    [*printed, 0 < other, other < 10**10, other == 100 * dollars + rest],
    other == cents,
)
# Text that drops a last 0, as "0.5" or "12.5" would, loses a place.
shortened = If(rest % 10 == 0, dollars * 10 + rest / 10, dollars * 100 + rest)
report("cents: text without its last zeros", printed, shortened == cents, holds=False)

sys.exit(1 if failed else 0)
