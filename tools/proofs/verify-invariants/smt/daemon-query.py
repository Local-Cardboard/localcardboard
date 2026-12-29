"""Proves the binary search in `turns` (apps/api/searchd/src/query/eval.rs) for every i64.

Claims, for 64-bit numbers as Rust's `i64` holds them:
  - the middle lies from `from` up to, but not including, `to`, and no step overflows;
  - each step keeps the answer between the ends, and brings them closer;
  - when they meet, they meet at the first value that isn't below the edge, or at
    `i64::MAX` when there is none.
So the search ends on the edge wherever it starts and whatever the edge is.

This translates `turns` by hand. `turns_finds_an_edge_wherever_it_is` in
apps/api/searchd/src/query/eval/laws.rs runs the real one against the same answer. Each
claim must also fail for a broken step, so the claims say something.

Run with `python3 daemon-query.py` where `z3-solver` is installed. It exits with 1 if a
claim doesn't hold or a broken step passes.
"""

import sys

from z3 import (
    And,
    BitVec,
    BitVecVal,
    Extract,
    If,
    Implies,
    LShR,
    Not,
    SignExt,
    Solver,
    ULT,
    sat,
    unsat,
)

MOST = BitVecVal(2**63 - 1, 64)
least, start, end, edge = (BitVec(name, 64) for name in ("least", "from", "to", "edge"))


def smaller(a, b):
    return If(a < b, a, b)


def larger(a, b):
    return If(a > b, a, b)


# Where the search must end: the first value from `least` up that isn't below the edge.
answer = smaller(larger(least, edge), MOST)
between = And(least <= start, start <= end, start <= answer, answer <= end)


def middle(start, end):
    """`from + (from.abs_diff(to) / 2) as i64`. `abs_diff` gives a u64."""
    return start + LShR(end - start, 1)


def step(at, past=1):
    """The next ends, where `order(middle) < past` holds below the edge."""
    below = at < edge
    return If(below, at + past, start), If(below, end, at)


def claims(at, past=1):
    after_start, after_end = step(at, past)
    wide = SignExt(8, start) + SignExt(8, LShR(end - start, 1))
    return {
        "the middle lies between the ends": Implies(
            And(between, start < end), And(start <= at, at < end)
        ),
        "no step overflows": Implies(
            And(between, start < end),
            And(
                Extract(63, 0, wide) == start + LShR(end - start, 1),
                SignExt(8, start + LShR(end - start, 1)) == wide,
                at < MOST,
            ),
        ),
        "a step keeps the answer between the ends": Implies(
            And(between, start < end),
            And(
                least <= after_start,
                after_start <= after_end,
                after_start <= answer,
                answer <= after_end,
            ),
        ),
        "a step brings the ends closer": Implies(
            And(between, start < end), ULT(after_end - after_start, end - start)
        ),
        "the ends meet at the answer": Implies(And(between, start == end), start == answer),
        "the first ends hold the answer": Implies(
            And(start == least, end == MOST), between
        ),
    }


def holds(claim):
    solver = Solver()
    solver.set("timeout", 60_000)
    solver.add(Not(claim))
    return solver.check()


failed = False
for name, claim in claims(middle(start, end)).items():
    result = holds(claim)
    print(f"{'proved' if result == unsat else 'FAILED'} {name}")
    failed |= result != unsat

# Each broken step must break a claim: a middle that rounds up, one that halves the sum as
# signed numbers do, and a step past the edge's neighbour.
broken = {
    "rounds the middle up": claims(start + LShR(end - start + 1, 1)),
    "halves the sum of the ends": claims((start + end) >> 1),
    "skips a value": claims(middle(start, end), past=2),
}
for name, mutant in broken.items():
    caught = [claim for claim, formula in mutant.items() if holds(formula) == sat]
    print(f"{'caught' if caught else 'MISSED'} a search that {name}")
    failed |= not caught

sys.exit(failed)
