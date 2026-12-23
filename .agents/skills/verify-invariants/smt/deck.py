"""Proofs about the deck check for every amount and time, which no test can try one by one.

Each claim is a hand translation of the code it names. The test named beside it runs the real
code against the same formula. A `mutant` claim is wrong on purpose and must have a
counterexample.

Run from the repository root with a Python that has z3-solver. Exits 1 on any surprise.
"""

import re
import sys

from z3 import (
    RNE, RTZ, And, BitVec, BitVecVal, Bool, BoolVal, Float64, If, Implies, Int, Ints, Not, Or, Real,
    Reals, Solver, ToReal, ToInt, ULE, fpToFPUnsigned, fpToUBV, sat, unsat,
)

API = "apps/api/src/"
failed = []


def constant(path, name, before=""):
    """The whole number a constant is set to, so a changed limit is proved again."""
    text = open(API + path, encoding="utf-8").read()
    found = re.search(rf"^(?:export )?const {name} = {before}([\d_]+);", text, re.MULTILINE)
    if not found:
        sys.exit(f"{API}{path} no longer sets {name} to {before}a plain number")
    return int(found.group(1).replace("_", ""))


def check(law):
    solver = Solver()
    solver.set("timeout", 60_000)
    solver.add(Not(law))
    return solver.check(), solver


def prove(claim, law):
    result, solver = check(law)
    if result == unsat:
        print(f"proved {claim}")
        return
    failed.append(claim)
    print(f"FAILED {claim}: {solver.model() if result == sat else result}")


def mutant(claim, law):
    result, _ = check(law)
    if result == sat:
        print(f"caught {claim}")
        return
    failed.append(claim)
    print(f"MISSED {claim}: {result}")


# moneyFromCents, lib/money.ts. Real code: test/proofs/deck-cover.test.ts.
cents, more = Ints("cents more")
whole, rest = cents / 100, cents % 100
prove(
    "a total's text holds its exact cents, as dollars and two digits",
    Implies(cents >= 0, And(whole >= 0, 0 <= rest, rest <= 99, whole * 100 + rest == cents)),
)
prove(
    "two different totals never read the same",
    Implies(
        And(cents >= 0, more >= 0, whole == more / 100, rest == more % 100), cents == more
    ),
)
mutant("tenths of a dollar", Implies(cents >= 0, (cents / 10) * 100 + cents % 100 == cents))

# (shop_price * 100)::float8, db/stock.ts cardsStockJson. numeric(10,2) holds up to
# 99,999,999.99. Real code: test/proofs/deck-cards.test.ts.
price = BitVec("price", 64)
double = fpToFPUnsigned(RNE(), price, Float64())
exact = fpToUBV(RTZ(), double, price.sort()) == price
prove(
    "every shop price in cents survives being read as a double",
    Implies(ULE(price, BitVecVal(9_999_999_999, 64)), exact),
)
mutant("so does any 60-bit number", Implies(ULE(price, BitVecVal(2**60, 64)), exact))


# cheapestFirst, needsNamingAPrintingFirst and byCover, lib/deck/cover.ts. A comparator is a
# number: below 0, a goes first. Real code: test/proofs/deck-cover.test.ts.
def first(*terms):
    """JavaScript's a || b || c over numbers."""
    value = terms[-1]
    for term in reversed(terms[:-1]):
        value = If(term != 0, term, value)
    return value


def is_preorder(compare, a, b, c):
    return And(
        compare(a, a) == 0,
        (compare(a, b) < 0) == (compare(b, a) > 0),
        (compare(a, b) == 0) == (compare(b, a) == 0),
        Implies(And(compare(a, b) <= 0, compare(b, c) <= 0), compare(a, c) <= 0),
    )


def listing(name):
    return Bool(f"{name}_unpriced"), Int(f"{name}_price")


def cheapest_first(a, b):
    unpriced = lambda line: If(line[0], 1, 0)
    cost = lambda line: If(line[0], 0, line[1])
    return first(unpriced(a) - unpriced(b), cost(a) - cost(b))


lines = [listing(name) for name in "abc"]
prove("listings have one cheapest-first order, ties aside", is_preorder(cheapest_first, *lines))
needs = [Bool(f"{name}_names_none") for name in "abc"]
prove(
    "entries naming a printing go first",
    is_preorder(lambda a, b: If(a, 1, 0) - If(b, 1, 0), *needs),
)


def shop(name):
    return Int(f"{name}_covered"), Real(f"{name}_miles"), Int(f"{name}_slug")


def by_cover(a, b):
    slug = If(a[2] < b[2], -1, 1)
    return first(ToReal(b[0] - a[0]), a[1] - b[1], ToReal(slug))


a, b, c = shops = [shop(name) for name in "abc"]
different = And(a[2] != b[2], b[2] != c[2], a[2] != c[2])
prove(
    "shops with different slugs have exactly one order",
    Implies(
        different,
        And(
            by_cover(a, b) != 0,
            (by_cover(a, b) < 0) == (by_cover(b, a) > 0),
            Implies(And(by_cover(a, b) < 0, by_cover(b, c) < 0), by_cover(a, c) < 0),
        ),
    ),
)
mutant("shops with one slug do too", (by_cover(a, b) < 0) == (by_cover(b, a) > 0))

# The Moxfield reservation, lib/moxfield/pace.ts and gate.ts. `claimed` is the database clock
# in the claim's UPDATE. The gate sends only if the claim returned within MAX_WAIT_MS of the
# call's start, which came before the UPDATE. Another process claims once the lease has run
# out. Real code: test/proofs/deck-moxfield.test.ts, and tla/DeckGate.tla for the orders.
LEASE = constant("lib/moxfield/pace.ts", "LEASE_MS")
MAX_WAIT = constant("lib/moxfield/gate.ts", "MAX_WAIT_MS")
GAP = constant("lib/moxfield/gate.ts", "GAP_MS")
TIMEOUT = constant("lib/http-client/moxfield.ts", "TIMEOUT_MS")
began, claimed, sent, ended, next_sent = Reals("began claimed sent ended next_sent")


def reservation(lease=LEASE, max_wait=MAX_WAIT):
    return And(
        began <= claimed, claimed <= sent, sent <= began + max_wait,
        sent <= ended, ended <= sent + TIMEOUT, next_sent >= claimed + lease,
    )


# The agreed most is one request a second (docs/agents/data-sources.md). The claims after these
# two would hold for a shorter gap, and say nothing if a request could outlast its reservation.
prove("the gap is at least a second", BoolVal(GAP >= 1_000))
prove("a reservation outlasts its request and the gap", BoolVal(LEASE - TIMEOUT - GAP > 0))
prove(
    f"a sender that never reports back holds the next request off for {LEASE - MAX_WAIT} ms",
    Implies(reservation(), And(next_sent - sent >= LEASE - MAX_WAIT, next_sent - sent >= 1_000)),
)
prove(
    f"and until its own ended, if its claim came back within {LEASE - TIMEOUT} ms",
    Implies(And(reservation(), sent - claimed <= LEASE - TIMEOUT), next_sent >= ended),
)
prove(
    f"and for the full gap, if it came back within {LEASE - TIMEOUT - GAP} ms",
    Implies(And(reservation(), sent - claimed <= LEASE - TIMEOUT - GAP), next_sent >= ended + GAP),
)
mutant("until its own ended, however slow the claim", Implies(reservation(), next_sent >= ended))
mutant(
    "a wait as long as the reservation",
    Implies(reservation(max_wait=LEASE), next_sent - sent >= 1_000),
)

first_claim, second_claim = Reals("first_claim second_claim")
prove(
    "a claim made once an unfinished one ran out never shares its lease",
    Implies(second_claim >= first_claim + LEASE, second_claim + LEASE != first_claim + LEASE),
)

# msUntil in lib/moxfield/pace.ts: greatest(0, ceil((time - clock) * 1000)).
until, read_at, locked_at = Reals("until read_at locked_at")


def ceil(value):
    return -ToInt(-value)


def wait_ms(clock, rounded=ceil):
    left = rounded((until - clock) * 1_000)
    return If(left > 0, left, 0)


prove(
    "a wait worked out before the row lock is never too short",
    Implies(read_at <= locked_at, wait_ms(read_at) >= wait_ms(locked_at)),
)
prove("no wait means the time has passed", Implies(wait_ms(read_at) == 0, until <= read_at))
mutant("rounding down too", Implies(wait_ms(read_at, ToInt) == 0, until <= read_at))

# takeCopies in lib/moxfield/read-deck.ts, one step of its loop. `seen` and `kept` are the
# copies so far. Real code: test/proofs/deck-reader.test.ts.
copies, left, quantity, seen, kept = Ints("copies left quantity seen kept")
taken = If(left < quantity, left, quantity)


def taking(left, seen, kept):
    return And(0 <= left, 0 <= kept, kept == seen - (copies - left), Implies(left > 0, kept == 0))


prove("taking copies starts right", Implies(copies >= 0, taking(copies, 0, 0)))
prove(
    "each step takes what it can and keeps whole entries",
    Implies(
        And(taking(left, seen, kept), quantity >= 1),
        And(
            taking(left - taken, seen + quantity, kept + (quantity - taken)),
            Implies(quantity > taken, quantity - taken >= 1),
        ),
    ),
)
prove(
    "so a companion's copies come off once, and never below none",
    Implies(taking(left, seen, kept), kept == If(seen > copies, seen - copies, 0)),
)
mutant(
    "dropping whole entries",
    Implies(And(taking(left, seen, kept), quantity >= 1), taking(left - taken, seen + quantity, kept)),
)

# The early refusal in blocksOf, lib/deck/read-paste.ts. Each companion line lets
# withoutRepeatedCompanions drop one sideboard line. Real code: test/proofs/deck-reader.test.ts.
MAX_ENTRIES = constant("lib/deck/deck-list.ts", "MAX_ENTRIES")
MAX_CARDS = MAX_ENTRIES * constant(
    "lib/deck/read-paste.ts", "MAX_CARDS_WITH_COMPANION_REPEATS", r"MAX_ENTRIES \* "
)
cards, companions, sideboard, dropped = Ints("cards companions sideboard dropped")
fits = And(
    companions >= 0, sideboard >= 0, companions + sideboard <= cards,
    dropped >= 0, dropped <= companions, dropped <= sideboard,
)
prove(
    f"more than {MAX_CARDS} card lines never fit {MAX_ENTRIES} entries",
    Implies(And(fits, cards > MAX_CARDS), cards - dropped > MAX_ENTRIES),
)
mutant(
    f"nor does {MAX_CARDS}",
    Implies(And(fits, cards >= MAX_CARDS), cards - dropped > MAX_ENTRIES),
)

sys.exit(1 if failed else 0)
