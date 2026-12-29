"""Claims about the imports and the Moxfield slot that hold for unbounded numbers.

Run with Z3's Python: prints `proved <claim>` for each claim and `caught <mutant>` for each
broken version, and exits 1 if any of them misbehaves.

- Prices: a stored market price is never replaced or re-dated by an older one, and a price
  and its date come from one build. Stands for the three statements of applyPrices in
  apps/api/src/db/prices.ts, for one printing and finish. The real SQL runs every order of
  the two prices and dates in apps/api/test/proofs/imports-postgres.test.ts.
- Brake: comparing with the doubles 0.01 and 0.05 trips exactly when more than 1 in 100 or 1
  in 20 would go, for up to 2^45 stored. Stands for `trips` in
  apps/api/src/lib/safety-brake.ts. The real function runs both sides of each limit in
  apps/api/test/proofs/imports.test.ts.
- Moxfield slot: two calls start at least a second apart, whichever servers send them, unless
  a server stops for over five seconds just before it sends. Stands for claimMoxfieldSlot and
  finishMoxfieldSlot in apps/api/src/lib/moxfield/pace.ts, and claimSlot in gate.ts.
- Pause after a 429: the shared pause is as long as the client that got the 429 waits. Stands
  for createHttpClient in apps/api/src/lib/http-client/index.ts and pause in scryfall-pace.ts.

The last two read their times from the sources, so a change to one is checked.
"""

import re
import sys
from fractions import Fraction
from pathlib import Path

from z3 import And, Bool, If, Implies, Ints, Not, Or, Q, Real, Solver, ToReal, sat, unsat

failures = 0


def holds(assumptions, claim):
    solver = Solver()
    solver.set("timeout", 60_000)
    solver.add(*assumptions, Not(claim))
    return solver.check(), solver


def prove(name, assumptions, claim):
    global failures
    result, solver = holds(assumptions, claim)
    if result == unsat:
        print(f"proved {name}")
    else:
        failures += 1
        print(f"FAILED {name}: {solver.model() if result == sat else result}")


def must_fail(name, assumptions, claim):
    global failures
    result, solver = holds(assumptions, claim)
    if result == sat:
        print(f"caught {name}: {solver.model()}")
    else:
        failures += 1
        print(f"MISSED {name}: {result}")


# Prices. A row is (stored, price in cents, day). A build has one price and day for it, and
# may have none that applies: a finish the printing lacks, or faces that disagree.
stored, applies = Bool("stored"), Bool("applies")
price, day, new_price, new_day = Ints("price day new_price new_day")


def apply_prices(changed_when, redated_when, change_dates=True):
    """The row after `changed`, `redated` and `added`, in the order applyPrices runs them."""
    changed = And(stored, applies, changed_when(price, day))
    price1 = If(changed, new_price, price)
    day1 = If(And(changed, change_dates), new_day, day)
    redated = And(stored, applies, redated_when(price1, day1))
    day2 = If(redated, new_day, day1)
    added = And(applies, Not(stored))
    after = Or(stored, added)
    return after, If(added, new_price, price1), If(added, new_day, day2), changed, redated, added


def newer(p, d):
    return And(p != new_price, d <= new_day)


def same_price(p, d):
    return And(p == new_price, d < new_day)


def price_claims(run):
    after, price2, day2, changed, redated, added = run
    return {
        "a stored price is never re-dated to an earlier day": Implies(stored, day2 >= day),
        "a new price brings its own build's day, never an earlier one": Implies(
            And(stored, price2 != price), And(price2 == new_price, day2 == new_day, new_day >= day)
        ),
        "a new day brings that build's price": Implies(
            And(after, Or(Not(stored), day2 != day)), And(price2 == new_price, day2 == new_day)
        ),
        "a row is counted once": Not(
            Or(And(changed, redated), And(changed, added), And(redated, added))
        ),
        "a price no build applies to stays": Implies(
            And(stored, Not(applies)), And(price2 == price, day2 == day)
        ),
    }


for claim, formula in price_claims(apply_prices(newer, same_price)).items():
    prove(f"prices: {claim}", [], formula)

loaded = apply_prices(newer, same_price)
prove(
    "prices: the same build again changes nothing",
    [stored, price == new_price, day == new_day],
    Not(Or(loaded[3], loaded[4], loaded[5])),
)
must_fail(
    "prices: an update without the date test",
    [],
    price_claims(apply_prices(lambda p, d: p != new_price, same_price))[
        "a new price brings its own build's day, never an earlier one"
    ],
)
must_fail(
    "prices: a re-date without the date test",
    [],
    price_claims(apply_prices(newer, lambda p, d: p == new_price))[
        "a stored price is never re-dated to an earlier day"
    ],
)
must_fail(
    "prices: a new price that keeps the old day",
    [],
    price_claims(apply_prices(newer, lambda p, d: And(same_price(p, d), p == price), False))[
        "a new price brings its own build's day, never an earlier one"
    ],
)


# The brake. A product of a whole number and a double is rounded to the nearest double. That
# keeps it on its side of every whole number up to 2^53, as doubles hold those exactly, and
# within 2^-53 of its size. The claim needs nothing else of floating point.
would_go, out_of = Ints("would_go out_of")
product = Real("product")
MOST = 2**45


def brake(share, parts, trips=lambda: ToReal(would_go) > product):
    exact = ToReal(out_of) * Q(*Fraction(share).as_integer_ratio())
    rounded = And(
        Implies(ToReal(would_go) <= exact, ToReal(would_go) <= product),
        Implies(ToReal(would_go) >= exact, ToReal(would_go) >= product),
        product - exact <= exact * Q(1, 2**53),
        exact - product <= exact * Q(1, 2**53),
    )
    counts = And(0 <= would_go, would_go <= 2**53, 0 <= out_of, out_of <= MOST)
    return [counts, rounded], trips() == (would_go * parts > out_of)


for share, parts in ((0.01, 100), (0.05, 20)):
    prove(f"brake: {share} trips when more than 1 in {parts} would go", *brake(share, parts))
must_fail("brake: 0.0099999 for 1 in 100", *brake(0.0099999, 100))
must_fail("brake: >= in place of >", *brake(0.01, 100, lambda: ToReal(would_go) >= product))


# Times in milliseconds, read from the sources.
root = Path(__file__).resolve().parents[4] / "apps/api/src/lib"


def constant(file, name):
    found = re.search(rf"^(?:export )?const {name} = ([\d_]+);", (root / file).read_text(), re.M)
    if not found:
        sys.exit(f"{file} has no {name}")
    return int(found.group(1).replace("_", ""))


# The Moxfield slot, from the moment of one server's claim. It sends only if MAX_CLAIM hasn't
# passed since it asked for the claim, which was before the claim. `stopped` is how long the
# process stops between that check and the request. The next claim, by any server, waits for
# the lease, or for GAP after the call is recorded as finished.
TIMEOUT = constant("http-client/moxfield.ts", "TIMEOUT_MS")
LEASE = constant("moxfield/pace.ts", "LEASE_MS")
MAX_CLAIM = constant("moxfield/gate.ts", "MAX_CLAIM_MS")
GAP = constant("moxfield/gate.ts", "GAP_MS")
SECOND = 1000
SPARE = LEASE - MAX_CLAIM - SECOND
APART = LEASE - MAX_CLAIM - TIMEOUT

sent, stopped, ended, finished, next_sent = Ints("sent stopped ended finished next_sent")
slot = [
    0 <= sent,
    0 <= stopped,
    sent <= MAX_CLAIM + stopped,
    sent <= ended,
    ended <= sent + TIMEOUT,
    ended <= finished,
    Or(next_sent >= LEASE, next_sent >= finished + GAP),
]
prove(
    f"moxfield: calls start a second apart if no server stops for over {SPARE} ms",
    [*slot, stopped <= SPARE],
    next_sent - sent >= SECOND,
)
must_fail(
    f"moxfield: a stop of {SPARE + 1} ms",
    [*slot, stopped <= SPARE + 1],
    next_sent - sent >= SECOND,
)
prove(
    f"moxfield: calls never overlap if no server stops for over {APART} ms",
    [*slot, stopped <= APART],
    next_sent >= ended,
)
must_fail(
    f"moxfield: nor after a stop of {APART + 1} ms",
    [*slot, stopped <= APART + 1],
    next_sent >= ended,
)


# The pause after a 429. A client that is asked to wait for longer than MAX_RETRY_AFTER gives
# up instead, and pauses the others for LONGEST_PAUSE.
MAX_RETRY_AFTER = constant("http-client/index.ts", "MAX_RETRY_AFTER_MS")
LOCKOUT = constant("http-client/index.ts", "RATE_LIMIT_LOCKOUT_MS")
LONGEST_PAUSE = constant("http-client/scryfall-pace.ts", "LONGEST_PAUSE_MS")

asked = Ints("asked")[0]
own_wait = If(asked > LOCKOUT, asked, LOCKOUT)


def shared_pause(longest):
    return If(own_wait < longest, own_wait, longest)


prove(
    f"pause: every client waits as long as the one that got a 429, up to {MAX_RETRY_AFTER} ms",
    [0 <= asked, asked <= MAX_RETRY_AFTER],
    shared_pause(LONGEST_PAUSE) == own_wait,
)
must_fail(
    "pause: the longest shared pause is a millisecond shorter",
    [0 <= asked, asked <= MAX_RETRY_AFTER],
    shared_pause(MAX_RETRY_AFTER - 1) == own_wait,
)

sys.exit(1 if failures else 0)
