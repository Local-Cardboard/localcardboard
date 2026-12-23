"""Proofs for the time a deck check has left when its stock read starts (#1167).

Claims, for every length of each part, in ms. They stand for createDeckAdmission and
checkSubmission in apps/api/src/lib/deck/deck-endpoint.ts, wait in src/db/request-line.ts and
LIMIT_MS in src/lib/deck/submission-claims.ts, all under apps/api:
  line     Both waits in line end within 4 s together, and only a deck that waits after its
           upload counts the upload in them.
  apart    The upload and Moxfield's time cost the check nothing.
  plain    A check without an ID starts with over 1 s, less the site's own work on the deck.
  waited   So does a link with an ID that waits in line after its Moxfield read.

The parts of a request are added up as clock readings, as the code does. The sum is a
translation by hand. apps/api/test/proofs/pr1167-submissions-plays.test.ts, "the time a deck
check has left", runs the real code on random lengths and compares it with the same sum. Each
broken version below must have a counterexample.

Run from the repo root: "$Z3PY" .agents/skills/verify-invariants/smt/pr1167-submissions.py
"""

import sys

from z3 import And, Bool, If, Implies, Not, Real, Solver, sat, unsat

BUDGET = 5_000
MAX_WAIT = 4_000
CLAIM_LIMIT = 1_000
failures = 0


def report(ok, text):
    global failures
    failures += not ok
    print(text if ok else f"FAILED {text}")


def check(name, claim, given, expected):
    solver = Solver()
    solver.set(timeout=60_000)
    solver.add(*given)
    if solver.check() != sat:
        return report(False, f"{name}: no request meets its conditions")
    solver.add(Not(claim))
    found = solver.check()
    word = "proved" if expected == unsat else "refuted broken"
    report(found == expected, f"{word} {name}" if found == expected else f"{name}: {found}")


class Request:
    """One deck, with the clock read where the code reads it."""

    def __init__(self, tag, count_moxfield=False, exclude_upload_in_line=False):
        part = lambda name: Real(f"{tag}_{name}")
        self.first, self.upload, self.work, self.claim, self.moxfield, self.second = parts = [
            part(name) for name in ("first", "upload", "work", "claim", "moxfield", "second")
        ]
        self.link, self.has_id = Bool(f"{tag}_link"), Bool(f"{tag}_id")
        self.waits_first, self.waits_second = Bool(f"{tag}_w1"), Bool(f"{tag}_w2")
        excluded = If(And(self.link, not count_moxfield), self.moxfield, 0)

        # waitBeforeReading, readJsonBody and the parse. A link's claim and its Moxfield read
        # come before the second wait, and a list's claim after it.
        read = self.first + self.upload + self.work
        before = read + If(self.link, self.claim + self.moxfield, 0)
        placed = before + self.second
        start = placed + If(self.link, 0, self.claim)
        extra = self.upload if exclude_upload_in_line else 0
        # RequestLine.wait admits only before its end.
        self.given = [
            *[each >= 0 for each in parts],
            Implies(self.waits_first, self.first < MAX_WAIT),
            Implies(Not(self.waits_first), self.first == 0),
            Implies(self.waits_second, placed < excluded + MAX_WAIT + extra),
            Implies(Not(self.waits_second), self.second == 0),
            self.claim < CLAIM_LIMIT,
            Implies(Not(self.has_id), self.claim == 0),
            Implies(Not(self.link), self.moxfield == 0),
        ]
        # timeLeftMs
        self.left = excluded + self.upload + BUDGET - start


one = Request("a")
in_line = one.first + one.second
line = And(in_line < MAX_WAIT, Implies(one.waits_second, in_line + one.upload < MAX_WAIT))
check("line", line, one.given, unsat)
loose = Request("a", exclude_upload_in_line=True)
check("line, if an upload didn't count toward the wait", loose.first + loose.second + loose.upload < MAX_WAIT,
      [*loose.given, loose.waits_second], sat)

two = Request("b")
same = [
    one.first == two.first,
    one.second == two.second,
    one.work == two.work,
    one.claim == two.claim,
    one.link == two.link,
]
check("apart", one.left == two.left, [*one.given, *two.given, *same], unsat)
counted = Request("a", count_moxfield=True)
check("apart, if Moxfield's time were counted", counted.left == two.left,
      [*counted.given, *two.given, *[a == b for a, b in (
          (counted.first, two.first), (counted.second, two.second), (counted.work, two.work),
          (counted.claim, two.claim), (counted.link, two.link))]], sat)

a_second = one.left > BUDGET - MAX_WAIT - one.work
check("plain", a_second, [*one.given, Not(one.has_id)], unsat)
check("plain, for a deck with an ID", a_second, [*one.given, one.has_id], sat)
check("waited", a_second, [*one.given, one.link, one.waits_second], unsat)
check("waited, for a list", a_second, [*one.given, Not(one.link), one.waits_second], sat)

sys.exit(1 if failures else 0)
