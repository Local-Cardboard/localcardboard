"""Claims: the card names' order is a total order, its strings compare as their UTF-8 bytes do,
a search area's radius is always a number of metres above 0, cn: compares collector numbers in
the search daemon as in Postgres, though the daemon keeps their digits as a float64, and a
listing with a count is in stock exactly when that count is above 0.

Bounds: none. Counts, ranks and places are any numbers, texts are any texts Postgres can store,
miles are any float64 and collector numbers have any digits. A typed number is any the reader
takes, so at most LARGEST_NUMBER (apps/api/src/lib/search/stats.ts) either side of 0. A count
is any whole number.

Stands for namedOrder, nullsLast, byCodePoint and codeUnitRank in
apps/api/src/lib/search/suggest-keys.ts, isDistance and metres in apps/api/src/db/geography.ts,
p_collector_value and ExactNumber's cmp_f64 in apps/api/searchd/src (builder/printings.rs and
query/decimal.rs), and stock_line_quantity in apps/api/src/db/schema.ts.
apps/api/test/proofs/schema-writes.test.ts and searchd's db::proofs run the same laws on the
code.

Run: $Z3PY schema.py, which prints `proved <claim>` a line and exits 1 if a claim fails or a
broken version passes. With --code it also compares the comparator here with the real one on
random names, which needs Node.
"""

import json
import random
import subprocess
import sys
from pathlib import Path

from z3 import (
    RNE, UGE, UGT, ULE, ULT, And, BitVec, BitVecVal, Bool, BoolVal, Const, DeclareSort, Extract,
    Float64, ForAll, FPVal, Function, If, Implies, Int, IntSort, IntVal, Not, Or, Real, RealSort, RealVal,
    Solver, ToReal, ZeroExt, fpGEQ, fpGT, fpIsInf, fpIsNaN, fpMul, sat, unsat,
)

failed = False


def check(claim, law, *given, holds=True):
    """Proves `law` from `given`, or with holds=False finds the counterexample it must have."""
    global failed
    solver = Solver()
    solver.set("timeout", 120_000)
    solver.add(*given, Not(law))
    found = solver.check()
    if found == (unsat if holds else sat):
        print(f"{'proved' if holds else 'refuted, as it should be:'} {claim}")
    else:
        failed = True
        print(f"FAILED {claim}: {found}")
        if found == sat:
            print(solver.model())


# --- The order of card names -------------------------------------------------------------------

Text = DeclareSort("Text")
# byCodePoint's order of two texts, which the claims below prove is their bytes' order.
before = Function("before", Text, Text, IntSort())
s, t, u = (Const(name, Text) for name in "stu")
TEXTS_ARE_ORDERED = [
    ForAll([s, t], (before(s, t) == 0) == (s == t)),
    ForAll([s, t], (before(s, t) < 0) == (before(t, s) > 0)),
    ForAll([s, t, u], Implies(And(before(s, t) < 0, before(t, u) < 0), before(s, u) < 0)),
]


class Row:
    def __init__(self, name):
        self.alias = Bool(f"{name}_alias")
        self.no_prior, self.prior = Bool(f"{name}_no_prior"), Real(f"{name}_prior")
        self.length = Int(f"{name}_length")
        self.name, self.card = Const(f"{name}_name", Text), Const(f"{name}_card", Text)
        self.kind = Int(f"{name}_kind")
        self.no_place, self.place = Bool(f"{name}_no_place"), Int(f"{name}_place")
        self.id = Int(f"{name}_id")


def nulls_last(a_null, a, b_null, b):
    flag = lambda null: If(null, 1, 0)
    return If(Or(a_null, b_null), flag(a_null) - flag(b_null), a - b)


def named_order(a, b, last=lambda a, b: a.id - b.id, nulls=nulls_last):
    parts = [
        If(a.alias, 1, 0) - If(b.alias, 1, 0),
        nulls(a.no_prior, a.prior, b.no_prior, b.prior),
        a.length - b.length,
        before(a.name, b.name),
        before(a.card, b.card),
        a.kind - b.kind,
        nulls(a.no_place, a.place, b.no_place, b.place),
        last(a, b),
    ]
    result = parts[-1]
    for part in reversed(parts[:-1]):
        result = If(part != 0, part, result)
    return result


def order_laws(order):
    a, b, c = Row("a"), Row("b"), Row("c")
    return {
        "two rows never tie": Implies(a.id != b.id, order(a, b) != 0),
        "swapping two rows swaps their order": (order(a, b) < 0) == (order(b, a) > 0),
        "the order of three rows never goes round": Implies(
            And(order(a, b) < 0, order(b, c) < 0), order(a, c) < 0
        ),
    }


for claim, law in order_laws(named_order).items():
    check(f"card names: {claim}", law, *TEXTS_ARE_ORDERED)
no_row_id = order_laws(lambda a, b: named_order(a, b, last=lambda a, b: IntVal(0)))
check("card names without row IDs never tie", no_row_id["two rows never tie"],
      *TEXTS_ARE_ORDERED, holds=False)


def null_ties_all(a_null, a, b_null, b):
    return If(Or(a_null, b_null), 0, a - b)


tied = order_laws(lambda a, b: named_order(a, b, nulls=null_ties_all))
check("the order of three rows never goes round when a null ties with every number",
      tied["the order of three rows never goes round"], *TEXTS_ARE_ORDERED, holds=False)

# --- Texts compare as their UTF-8 bytes --------------------------------------------------------
# Two texts first differ at one character. Both encodings are alike up to there, and the claims
# say that character decides the order alike in UTF-16 units and in UTF-8 bytes, before either
# character's encoding ends. A text that is the other's start is shorter in both.


def utf16(c):
    """A character's UTF-16 units: how many, and each as 16 bits."""
    rest = c - 0x10000
    high = 0xD800 + Extract(15, 0, rest >> 10)
    low = 0xDC00 + Extract(15, 0, rest & 0x3FF)
    short = ULT(c, 0x10000)
    return [(BoolVal(True), If(short, Extract(15, 0, c), high)), (Not(short), low)]


def utf8(c):
    """A character's UTF-8 bytes, each with whether the character has that many."""
    part = lambda mark, shift, bits: BitVecVal(mark, 8) | Extract(
        7, 0, (c >> shift) & ((1 << bits) - 1)
    )
    one, two, three = ULT(c, 0x80), ULT(c, 0x800), ULT(c, 0x10000)
    return [
        (BoolVal(True), If(one, part(0, 0, 7), If(two, part(0xC0, 6, 5),
                        If(three, part(0xE0, 12, 4), part(0xF0, 18, 3))))),
        (Not(one), If(two, part(0x80, 0, 6), If(three, part(0x80, 6, 6), part(0x80, 12, 6)))),
        (Not(two), If(three, part(0x80, 0, 6), part(0x80, 6, 6))),
        (Not(three), part(0x80, 0, 6)),
    ]


def code_unit_rank(unit):
    wide = ZeroExt(16, unit)
    return If(ULT(unit, 0xD800), wide, If(UGE(unit, 0xE000), wide - 0x800, wide + 0x2000))


def first_difference(a, b, rank):
    """Whether two encodings differ where both have a part, and whether a's is lower there."""
    differs, lower = BoolVal(False), BoolVal(False)
    for (has_a, in_a), (has_b, in_b) in reversed(list(zip(a, b))):
        here = And(has_a, has_b, in_a != in_b)
        differs = Or(here, differs)
        lower = If(here, ULT(rank(in_a), rank(in_b)), lower)
    return differs, lower


x, y = BitVec("x", 32), BitVec("y", 32)
CHARACTERS = [
    And(ULE(c, 0x10FFFF), Or(ULT(c, 0xD800), UGT(c, 0xDFFF))) for c in (x, y)
] + [x != y]
for units, encode, rank in (
    ("UTF-16 units, ranked as byCodePoint ranks them,", utf16, code_unit_rank),
    ("UTF-8 bytes", utf8, lambda byte: byte),
):
    differs, lower = first_difference(encode(x), encode(y), rank)
    check(f"two characters' {units} differ before either ends", differs, *CHARACTERS)
    check(f"two characters' {units} order as their code points", lower == ULT(x, y), *CHARACTERS)
_, lower = first_difference(utf16(x), utf16(y), lambda unit: unit)
check("two characters' UTF-16 units, unranked, order as their code points",
      lower == ULT(x, y), *CHARACTERS, holds=False)

# --- A search area's radius --------------------------------------------------------------------

m = Const("miles", Float64())
METRES_PER_MILE = 1609.344
metres = fpMul(RNE(), m, FPVal(METRES_PER_MILE, Float64()))
zero = FPVal(0, Float64())
finite = lambda n: And(Not(fpIsInf(n)), Not(fpIsNaN(n)))
is_distance = And(finite(m), fpGT(m, zero), finite(metres))
check("a radius taken is finite metres above 0", And(finite(metres), fpGT(metres, zero)),
      is_distance)
check("a radius taken is never fewer metres than miles", fpGEQ(metres, m), is_distance)
check("a radius with metres not checked is finite", finite(metres), finite(m), fpGT(m, zero),
      holds=False)
check("a radius with its sign not checked is above 0", fpGT(metres, zero), finite(m),
      finite(metres), holds=False)

# --- Collector numbers --------------------------------------------------------------------------
# What reading a number as the nearest float64 promises (IEEE 754, and Rust's str::parse): it
# keeps the order of any two numbers, and leaves a whole number up to 2^53 as it is.

nearest = Function("nearest", RealSort(), RealSort())
p, q = Real("p"), Real("q")
whole = Int("whole")
EXACT = 2**53
NEAREST_FLOAT = [
    ForAll([p, q], Implies(p <= q, nearest(p) <= nearest(q))),
    ForAll([p], nearest(nearest(p)) == nearest(p)),
    ForAll([whole], Implies(And(whole >= -EXACT, whole <= EXACT),
                            nearest(ToReal(whole)) == ToReal(whole))),
]
LARGEST_NUMBER = 2_461_449_600
stored, typed = Int("stored"), Real("typed")
sign = lambda n: If(n > 0, 1, If(n < 0, -1, 0))


def cmp_f64(value, number, bias=lambda number: sign(number - nearest(number))):
    """ExactNumber::cmp_f64: the two floats' order, or on a tie which side the number is on."""
    return If(value == nearest(number), -bias(number), sign(value - nearest(number)))


compares = lambda **how: cmp_f64(nearest(ToReal(stored)), typed, **how) == sign(ToReal(stored) - typed)
taken = And(stored >= 0, typed <= LARGEST_NUMBER, typed >= -LARGEST_NUMBER)
check("a collector number compares with a typed number as it is written", compares(), taken,
      *NEAREST_FLOAT)


# With no limit on the typed number the law breaks just past 2^53, where both round alike.
first_lost = EXACT + 1
assert float(first_lost) == EXACT
LOST = [nearest(ToReal(IntVal(first_lost))) == EXACT, stored == first_lost]
check("a collector number compares with any typed number as it is written", compares(),
      *LOST, typed == first_lost, holds=False)
check("a tie settled without the side the typed number is on compares as it is written",
      compares(bias=lambda number: 0), stored == 1, typed == RealVal("1.00000000000000000001"),
      nearest(typed) == 1, holds=False)

# --- Listings ----------------------------------------------------------------------------------
# Postgres's conditions are true, false or null, held here as 1, -1 and 0, and a CHECK refuses
# a row only on false. in_stock is NOT NULL.

no_count, count, in_stock = Bool("no_count"), Int("count"), Bool("in_stock")
known = lambda condition, null=no_count: If(null, 0, If(condition, 1, -1))
least = lambda a, b: If(a < b, a, b)
most = lambda a, b: If(a > b, a, b)
stock_line_quantity = lambda is_null: most(
    is_null, least(known(count >= 0), known(in_stock == (count > 0)))
)
right = Implies(Not(no_count), And(count >= 0, in_stock == (count > 0)))
check("a listing with a count is in stock when that is above 0", right,
      stock_line_quantity(known(no_count, BoolVal(False))) >= 0)
check("a listing with a count keeps its in-stock flag right with only the count checked", right,
      known(count >= 0) >= 0, holds=False)

# --- The comparator above against the code -----------------------------------------------------


def compare_with_code():
    """Sorts random names here and with the real indexRows, which must agree on every place."""
    app = Path(__file__).resolve().parents[4] / "apps/api"
    rng = random.Random(1)
    texts = ["", "a", "ab", "b", "\ud7ff", "\ue000", "\uffff", "\U00010000", "\U0010ffff", "a\ue000"]
    lists = [
        [
            {
                "cardKey": rng.choice(texts), "name": rng.choice(texts), "face": "", "folded": "a",
                "spaced": "a", "nameMatched": "", "prior": rng.choice([None, 1, 2, 1.5]),
                "basicLand": False, "rowKind": rng.randrange(4),
                "facePlace": rng.choice([None, 1, 2]), "isFront": True, "sets": 1,
                "gameChanger": False,
            }
            for _ in range(rng.randrange(2, 40))
        ]
        for _ in range(2000)
    ]
    script = f"""
      const {{ indexRows }} = await import({json.dumps(str(app / "src/lib/search/suggest-keys.ts"))});
      const lists = JSON.parse(await new Response(process.stdin).text());
      console.log(JSON.stringify(lists.map((list) =>
        indexRows(list).map(({{ namedRank, prior }}) => [namedRank, prior]))));"""
    ran = subprocess.run(["node", "--input-type=module", "-e", script], check=True, text=True,
                         input=json.dumps(lists), stdout=subprocess.PIPE)
    places = 0
    nulls = lambda value: (value is None, value or 0)
    for rows, real in zip(lists, json.loads(ran.stdout), strict=True):
        # indexRows works the prior out itself, so both sides order by the one it gives.
        key = lambda i: (rows[i]["rowKind"] >= 2, nulls(real[i][1]), len(rows[i]["name"]),
                         rows[i]["name"].encode(), rows[i]["cardKey"].encode(),
                         rows[i]["rowKind"], nulls(rows[i]["facePlace"]), i)
        for rank, i in enumerate(sorted(range(len(rows)), key=key)):
            assert real[i][0] == rank, (rows, real)
            places += 1
    print(f"the code agrees on {places} places in {len(lists)} lists")


if "--code" in sys.argv:
    compare_with_code()
sys.exit(failed)
