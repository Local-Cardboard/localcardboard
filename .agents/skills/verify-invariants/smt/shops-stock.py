"""Proves the order that settles two deliveries and the arithmetic of a price in cents.

Claims:
  - `takesOver` (apps/api/src/db/stock.ts) is a strict total order on a delivery's time and
    source, for every time and any way to order the sources. So of any two deliveries one
    takes over, and which one never depends on a third;
  - a listing goes to the greatest claim on it, whichever delivery is written first, for
    any number of deliveries: a write replaces the claim only with a greater one;
  - a price's cents (`(line.shop_price * 100)::float8`) are exact for every price
    numeric(10, 2) can hold, and `moneyFromCents` (apps/api/src/lib/money.ts) writes the
    dollars and cents they came from.

These are translated by hand. The real code runs against the same laws in
apps/api/test/proofs/shops-stock-deliveries.test.ts and
apps/api/test/proofs/shops-stock-prices.test.ts. Each claim must also fail for a broken
version, so the claims say something.

Run with `python3 shops-stock.py` where `z3-solver` is installed. It exits with 1 if a
claim doesn't hold or a broken version passes.
"""

import sys

from z3 import (
    And,
    BitVec,
    Const,
    DeclareSort,
    Float32,
    Float64,
    ForAll,
    Function,
    If,
    Implies,
    Ints,
    BoolSort,
    Not,
    Or,
    RNE,
    Solver,
    Xor,
    fpSignedToFP,
    fpToSBV,
    RTZ,
    sat,
    unsat,
)

Source = DeclareSort("Source")
before = Function("before", Source, Source, BoolSort())
p, q, r = (Const(name, Source) for name in "pqr")
# Byte order (COLLATE "C") is a strict total order on text. Nothing else about it is used.
byte_order = [
    ForAll([p], Not(before(p, p))),
    ForAll([p, q, r], Implies(And(before(p, q), before(q, r)), before(p, r))),
    ForAll([p, q], Or(p == q, before(p, q), before(q, p))),
]

t1, t2, t3 = Ints("t1 t2 t3")
s1, s2, s3 = (Const(name, Source) for name in ("s1", "s2", "s3"))


def takes_over(time, source, held_time, held_source):
    return Or(time > held_time, And(time == held_time, before(source, held_source)))


def ignores_the_source(time, source, held_time, held_source):
    return time > held_time


def lets_a_tie_through(time, source, held_time, held_source):
    return time >= held_time


def order_laws(takes):
    same = And(t1 == t2, s1 == s2)
    return {
        "a delivery doesn't take over itself": Not(takes(t1, s1, t1, s1)),
        "taking over is transitive": Implies(
            And(takes(t1, s1, t2, s2), takes(t2, s2, t3, s3)), takes(t1, s1, t3, s3)
        ),
        "one of any two deliveries takes over": Implies(
            Not(same), Xor(takes(t1, s1, t2, s2), takes(t2, s2, t1, s1))
        ),
    }


def winner_laws(takes):
    """`(t3, s3)` is the claim a listing has. The other two are written in either order."""

    def write(held, new):
        wins = takes(new[0], new[1], held[0], held[1])
        return If(wins, new[0], held[0]), If(wins, new[1], held[1])

    held, one, two = (t3, s3), (t1, s1), (t2, s2)
    a = write(write(held, one), two)
    b = write(write(held, two), one)
    return {
        "a listing's claim doesn't depend on the order of two writes": And(
            a[0] == b[0], a[1] == b[1]
        ),
        "a listing's claim only grows": And(
            *(
                Or(And(a[0] == t, a[1] == s), takes(a[0], a[1], t, s))
                for t, s in (held, one, two)
            )
        ),
    }


MOST = 9_999_999_999
cents = BitVec("cents", 64)
whole, rest, n = Ints("whole rest n")


def float_laws(kind):
    """The number a price in cents becomes, read back as a whole number."""
    held = fpSignedToFP(RNE(), cents, kind)
    return {
        "a price's cents are exact as a float": Implies(
            And(cents >= 1, cents <= MOST), fpToSBV(RTZ(), held, cents.sort()) == cents
        )
    }


def money_laws(per_dollar):
    """`whole / 100n` and `whole % 100n`, written as dollars, a point and two digits."""
    dollars, left = n / per_dollar, n % per_dollar
    return {
        "a price's text gives back its cents, in two digits": Implies(
            And(n >= 1, n <= MOST),
            And(dollars * 100 + left == n, 0 <= left, left < 100, 0 <= dollars, dollars < 10**8),
        ),
        "two prices with one text are one price": Implies(
            And(n >= 0, whole >= 0, n / 100 == whole / 100, n % 100 == whole % 100), n == whole
        ),
    }


def holds(claim):
    solver = Solver()
    solver.set("timeout", 60_000)
    solver.add(*byte_order, Not(claim))
    return solver.check()


failed = False
claims = {
    **order_laws(takes_over),
    **winner_laws(takes_over),
    **float_laws(Float64()),
    **money_laws(100),
}
for name, claim in claims.items():
    result = holds(claim)
    print(f"{'proved' if result == unsat else 'FAILED'} {name}")
    failed |= result != unsat

# A broken version of each part must break a claim.
broken = {
    "a rule that ignores the source": {
        **order_laws(ignores_the_source),
        **winner_laws(ignores_the_source),
    },
    "a rule that lets a tie through": {
        **order_laws(lets_a_tie_through),
        **winner_laws(lets_a_tie_through),
    },
    "cents in a 32-bit float": float_laws(Float32()),
    "a dollar of 128 cents": money_laws(128),
}
for name, mutant in broken.items():
    caught = [claim for claim, formula in mutant.items() if holds(formula) == sat]
    print(f"{'caught' if caught else 'MISSED'} {name}")
    failed |= not caught

sys.exit(failed)
