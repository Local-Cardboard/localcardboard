"""Laws of the Postgres search that no list of examples can finish.

Each claim is for searches, costs, orders and prices of any size. Each stands for code
that apps/api/test/proofs/search-sql*.test.ts also runs, on every small case:

- Truth: groupCondition, condition and copySide in apps/api/src/db/search/engine.ts, with
  NEEDS_A_COPY (word-group.ts) as NULL. A search is a tree, so what holds of each join and
  each minus sign holds of the whole search.
- Costs: compareCosts, hasAll and hasNoOthers in card-words.ts, on counts of symbols. Left
  out: a card with no cost, which has less than {0}.
- Orders: the ORDER BY lists of order.ts, representative.ts and printing-words.ts (firstWith).
  A list of keys is its first key, then the rest, so what holds of one step holds of a list.
- NUMBER_ON_LEFT in card-words.ts, the page's OFFSET in engine.ts, and the lowest shop
  prices of copies.ts.

Prints a line for each claim. Exits 1 when a claim fails, or when a broken version of the
code (a "must fail" line) passes.
"""

import sys

from z3 import (
    And, Bool, BoolSort, Const, Consts, DeclareSort, EnumSort, Exists, ForAll, Function, If,
    Implies, Int, IntSort, Not, Or, RealSort, Solver, Xor, sat, unsat,
)

failures = 0


def check(kind, name, claim, given=()):
    global failures
    solver = Solver()
    solver.set("timeout", 60_000)
    solver.add(*given, Not(claim))
    wanted = unsat if kind == "proved" else sat
    found = solver.check()
    if found == wanted:
        print(f"{kind} {name}")
    else:
        failures += 1
        print(f"FAILED ({found}) {kind} {name}")


def proved(name, claim, given=()):
    check("proved", name, claim, given)


def must_fail(name, claim, given=()):
    check("refuted", name, claim, given)


# --- Truth ------------------------------------------------------------------------------

Truth, (TRUE, FALSE, NULL) = EnumSort("Truth", ["TRUE", "FALSE", "NULL"])
a, b, c, d = Consts("a b c d", Truth)


def negated(x):
    return If(x == NULL, NULL, If(x == TRUE, FALSE, TRUE))


def both(x, y):
    return If(Or(x == FALSE, y == FALSE), FALSE, If(Or(x == NULL, y == NULL), NULL, TRUE))


def either(x, y):
    return If(Or(x == TRUE, y == TRUE), TRUE, If(Or(x == NULL, y == NULL), NULL, FALSE))


def settles(x, y):
    """x is y, or is still unknown: what a printing's side may say of a copy's."""
    return Or(x == NULL, x == y)


for name, join in (("and", both), ("or", either)):
    proved(
        f"a printing found without its shop's words is found whatever they say ({name})",
        Implies(And(settles(a, b), settles(c, d)), settles(join(a, c), join(b, d))),
    )
    proved(
        f"with no word unknown the search isn't either ({name})",
        Implies(And(a != NULL, c != NULL), join(a, c) != NULL),
    )
proved(
    "a printing found without its shop's words is found whatever they say (minus)",
    Implies(settles(a, b), settles(negated(a), negated(b))),
)
proved("a search and its negation split what neither leaves unknown",
       Implies(a != NULL, Xor(a == TRUE, negated(a) == TRUE)))
proved("minus before brackets turns and into or",
       And(negated(both(a, c)) == either(negated(a), negated(c)),
           negated(either(a, c)) == both(negated(a), negated(c))))
proved("a shop's word alone finds no printing, with a minus sign or without",
       And(NULL != TRUE, negated(NULL) != TRUE))
proved("beside a shop's word, or keeps what the rest finds and and finds nothing more",
       And(Implies(a == TRUE, either(a, NULL) == TRUE), both(a, NULL) != TRUE))
must_fail("a shop's word as FALSE on a printing's side", negated(FALSE) != TRUE)
must_fail("an or that is unknown when either word is",
          Implies(a == TRUE, If(Or(a == NULL, b == NULL), NULL, either(a, b)) == TRUE))

# --- Costs ------------------------------------------------------------------------------

Symbol = DeclareSort("Symbol")
symbol = Const("symbol", Symbol)
own, wanted = Function("own", Symbol, IntSort()), Function("wanted", Symbol, IntSort())
own_generic, wanted_generic = Int("own_generic"), Int("wanted_generic")
counts = [
    ForAll(symbol, And(own(symbol) >= 0, wanted(symbol) >= 0)),
    own_generic >= 0,
    wanted_generic >= 0,
]
asked = wanted(symbol) > 0
has_all = And(own_generic >= wanted_generic,
              ForAll(symbol, Implies(asked, own(symbol) >= wanted(symbol))))
no_more = And(own_generic <= wanted_generic,
              ForAll(symbol, Implies(asked, own(symbol) <= wanted(symbol))))
has_no_others = And(no_more, ForAll(symbol, Implies(Not(asked), own(symbol) == 0)))
same = And(has_all, has_no_others)

at_least = And(own_generic >= wanted_generic, ForAll(symbol, own(symbol) >= wanted(symbol)))
at_most = And(own_generic <= wanted_generic, ForAll(symbol, own(symbol) <= wanted(symbol)))
equal = And(own_generic == wanted_generic, ForAll(symbol, own(symbol) == wanted(symbol)))
proved("m>= finds the costs with at least these symbols", has_all == at_least, counts)
proved("m<= finds the costs with at most these symbols", has_no_others == at_most, counts)
proved("m= finds the same cost, whatever its symbols' order", same == equal, counts)
proved("m> and m< leave out the same cost and nothing else",
       And(And(has_all, Not(same)) == And(at_least, Not(equal)),
           And(has_no_others, Not(same)) == And(at_most, Not(equal))), counts)
must_fail("m<= that doesn't look for other symbols", no_more == at_most, counts)

# --- Orders -----------------------------------------------------------------------------

Row = DeclareSort("Row")
p, q, r = Consts("p q r", Row)
missing = Function("missing", Row, BoolSort())
key = Function("key", Row, RealSort())
rest = Function("rest", Row, Row, BoolSort())


def total(before):
    return And(
        ForAll([p], Not(before(p, p))),
        ForAll([p, q], Or(p == q, before(p, q), before(q, p))),
        ForAll([p, q, r], Implies(And(before(p, q), before(q, r)), before(p, r))),
    )


def turned(x, y):
    return rest(y, x)


def then_rest(downwards, missing_last, rest=rest):
    """`key [asc|desc] NULLS [LAST|FIRST], rest`, as Postgres sorts by it."""

    def before(x, y):
        known = And(Not(missing(x)), Not(missing(y)))
        smaller = key(x) > key(y) if downwards else key(x) < key(y)
        same_key = Or(And(missing(x), missing(y)), And(known, key(x) == key(y)))
        absent = missing(y) if missing_last else missing(x)
        present = Not(missing(x)) if missing_last else Not(missing(y))
        return Or(And(absent, present), And(known, smaller), And(same_key, rest(x, y)))

    return before


for downwards in (False, True):
    for missing_last in (False, True):
        way = f"{'desc' if downwards else 'asc'} NULLS {'LAST' if missing_last else 'FIRST'}"
        proved(f"a key before a total order makes a total order ({way})",
               total(then_rest(downwards, missing_last)), [total(rest)])

ties = And(
    ForAll([p], Not(rest(p, p))),
    ForAll([p, q, r], Implies(And(rest(p, q), rest(q, r)), rest(p, r))),
)
must_fail("an order whose last key can tie", total(then_rest(False, True)), [ties])

up, down = then_rest(False, True), then_rest(True, True)
no_ties = [ForAll([p, q], Implies(And(p != q, Not(missing(p)), Not(missing(q))), key(p) != key(q)))]
proved("desc is asc turned round when no key is missing",
       ForAll([p, q], Implies(p != q, down(p, q) == up(q, p))),
       [*no_ties, ForAll([p], Not(missing(p)))])
must_fail("desc is asc turned round when a key is missing",
          ForAll([p, q], Implies(p != q, down(p, q) == up(q, p))), [*no_ties, total(rest)])
# order.ts's "highest", for a collector number with no digits.
proved("desc NULLS FIRST is asc NULLS LAST turned round, whatever is missing",
       ForAll([p, q], then_rest(True, False, turned)(p, q) == up(q, p)))

# --- Numbers on the left ----------------------------------------------------------------

Number = DeclareSort("Number")
n, s, t = Consts("n s t", Number)
less = Function("less", Number, Number, BoolSort())
ordered = [
    ForAll([n], Not(less(n, n))),
    ForAll([n, s], Or(n == s, less(n, s), less(s, n))),
    ForAll([n, s, t], Implies(And(less(n, s), less(s, t)), less(n, t))),
]
compared = {
    "=": lambda x, y: x == y,
    "!=": lambda x, y: x != y,
    "<": less,
    "<=": lambda x, y: Or(less(x, y), x == y),
    ">": lambda x, y: less(y, x),
    ">=": lambda x, y: Or(less(y, x), x == y),
}
NUMBER_ON_LEFT = {"=": "=", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<="}
for comparison, turned_round in NUMBER_ON_LEFT.items():
    proved(f"number {turned_round} stat is stat {comparison} number",
           compared[turned_round](n, s) == compared[comparison](s, n), ordered)
must_fail("number < stat for stat >= number", compared["<"](n, s) == compared[">="](s, n), ordered)

# --- Pages ------------------------------------------------------------------------------

page, size, rounded = Int("page"), Int("size"), Int("rounded")
MOST_SAFE, MOST_CARDS, BIGINT = 2**53 - 1, 175, 2**63 - 1
offset = (page - 1) * size
# JavaScript multiplies as a double, so the product is off by one part in 2^53 at most.
asked_for = [1 <= page, page <= MOST_SAFE, 1 <= size,
             rounded * 2**53 <= offset * (2**53 + 1)]
proved("the offset of any page the site takes is a bigint",
       rounded <= BIGINT, [*asked_for, size <= MOST_CARDS])
must_fail("the offset of a page of up to 2,000 cards", rounded <= BIGINT,
          [*asked_for, size <= 2_000])

# --- Lowest prices ----------------------------------------------------------------------

Copy, Shop = DeclareSort("Copy"), DeclareSort("Shop")
copy, shop = Const("copy", Copy), Const("shop", Shop)
price, priced = Function("price", Copy, RealSort()), Function("priced", Copy, BoolSort())
held_by = Function("held_by", Copy, Shop)
lowest, has_lowest = Function("lowest", Shop, RealSort()), Function("has_lowest", Shop, BoolSort())
of_all, of_shops = Const("of_all", RealSort()), Const("of_shops", RealSort())


def is_least(value, thing, belongs, value_of):
    """`value` is min(value_of) over the things that belong, as SQL's min leaves out NULL."""
    return And(Exists(thing, And(belongs, value_of == value)),
               ForAll(thing, Implies(belongs, value <= value_of)))


each_shop = ForAll(shop, And(
    has_lowest(shop) == Exists(copy, And(held_by(copy) == shop, priced(copy))),
    Implies(has_lowest(shop),
            is_least(lowest(shop), copy, And(held_by(copy) == shop, priced(copy)), price(copy))),
))
both_ways = [
    each_shop,
    is_least(of_all, copy, priced(copy), price(copy)),
    is_least(of_shops, shop, has_lowest(shop), lowest(shop)),
]
proved("a result's lowest price is the lowest of its shops' lowest prices",
       of_all == of_shops, both_ways)
proved("a result has a lowest price exactly when a shop shows one",
       Exists(copy, priced(copy)) == Exists(shop, has_lowest(shop)), [each_shop])
must_fail("a lowest price that counts copies with no price",
          of_all == of_shops,
          [each_shop, is_least(of_all, copy, Or(priced(copy), Not(priced(copy))), price(copy)),
           is_least(of_shops, shop, has_lowest(shop), lowest(shop))])

sys.exit(1 if failures else 0)
