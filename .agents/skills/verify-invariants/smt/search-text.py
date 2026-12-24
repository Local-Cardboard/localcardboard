"""Z3 proofs about reading a search and a deck list, for inputs of any length.

Claims, and the code each stands for (apps/api/src):
- number cuts: where the reader ends a number word's value (leadingValue in
  lib/search/words.ts), over LEADING_NUMBER, LEADING_SIDE, NUMBER, ZERO and PLUS_SIGNED in
  lib/search/stats.ts. The languages below are those expressions, read with their "i" flags.
- number range: isOutOfRange in lib/search/stats.ts, over the rationals.
- leaf keys: termKey in db/search/daemon-ops.ts, whose fields hold no NUL because readSearch
  refuses one.
- deck limit: MAX_CARDS_WITH_COMPANION_REPEATS in lib/deck/read-paste.ts.
- card names: readCardLine in lib/deck/read-paste.ts, whose four cuts each end a name where
  the spaces before an opening mark start.

Each claim has a broken version that must have a counterexample. The languages are also
compared with the real functions on random values. The other models are checked against the
code by the exhaustive runs in apps/api/test/proofs/search-text*.test.ts.

Run from the repo root: python .agents/skills/verify-invariants/smt/search-text.py
"""

import json
import random
import re
import subprocess
import sys
from pathlib import Path

from z3 import (
    And,
    Array,
    BoolSort,
    Concat,
    ForAll,
    Implies,
    InRe,
    Int,
    Ints,
    IntSort,
    Not,
    Option,
    Or,
    Plus,
    Range,
    Re,
    Real,
    Select,
    Solver,
    Star,
    String,
    StringVal,
    ToReal,
    Union,
    sat,
    unsat,
)

API = Path(__file__).resolve().parents[4] / "apps" / "api"
failures = 0


def check(name, facts, claim, holds=True):
    global failures
    solver = Solver()
    solver.set("timeout", 120_000)
    solver.add(*facts, Not(claim))
    result = solver.check()
    if result == (unsat if holds else sat):
        print(f"proved {name}" if holds else f"broken as it should be: {name}")
        return
    failures += 1
    print(f"FAILED {name}: {result}")
    if result == sat:
        print(solver.model())


# One definition of each language, as Python's re and as Z3's.
def chars(text):
    both = sorted(set(text.lower() + text.upper()))
    return "[" + re.escape("".join(both)) + "]", Union(*[Re(c) for c in both])


def text(word):
    parts = [chars(c) for c in word]
    zed = parts[0][1] if len(parts) == 1 else Concat(*[z for _, z in parts])
    return "".join(p for p, _ in parts), zed


def either(*parts):
    return "(?:" + "|".join(p for p, _ in parts) + ")", Union(*[z for _, z in parts])


def seq(*parts):
    return "".join(p for p, _ in parts), Concat(*[z for _, z in parts])


def many(part, kind):
    build = {"*": Star, "+": Plus, "?": Option}[kind]
    return f"(?:{part[0]}){kind}", build(part[1])


digit = ("[0-9]", Range("0", "9"))
dot = ("\\.", Re("."))
minus = many(("-", Re("-")), "?")
digits = many(digit, "+")
digit_or_dot = either(digit, dot)
rest_of_run = many(digit_or_dot, "*")

SIDES = "pow power tou toughness pt powtou loy loyalty mv manavalue cmc".split()
side = either(*[text(word) for word in SIDES])
lone = chars("*xyz")
run = seq(minus, many(digit_or_dot, "+"))
# NUMBER without its lookahead: a dot no digit follows stands for 0.
number = seq(
    minus,
    either(seq(digits, many(seq(dot, many(digit, "*")), "?")), seq(dot, digits), dot),
    rest_of_run,
)
zero = either(lone, dot)
accepted = either(zero, number, side)
plus_signed = seq(("\\+", Re("+")), either(digit_or_dot, lone))


def prove_cuts():
    value, cut, left, longer = String("value"), String("cut"), String("left"), String("longer")

    def is_in(what, language):
        return InRe(what, language[1])

    starts_run = InRe(left, Concat(digit_or_dot[1], Star(Range(chr(0), chr(0x2FFFF)))))
    split = value == cut + left
    # A number's run ends where no digit or dot follows. LEADING_NUMBER tries it first.
    by_run = And(split, is_in(cut, run), Not(starts_run))
    by_lone = And(split, is_in(cut, lone))
    any_text = Star(Range(chr(0), chr(0x2FFFF)))
    has_number = InRe(value, Concat(Union(run[1], lone[1]), any_text))
    longest = And(
        *[
            Implies(
                InRe(value, Concat(text(word)[1], any_text)),
                InRe(cut, Concat(*[Range(chr(0), chr(0x2FFFF))] * len(word), any_text)),
            )
            for word in SIDES
        ]
    )
    by_side = And(split, is_in(cut, side), Not(has_number), longest)

    for name, how in [("a number", by_run), ("a lone sign", by_lone), ("a stat", by_side)]:
        check(f"a value cut after {name} is one the number reader takes", [how], is_in(cut, accepted))
        check(f"a value cut after {name} has no plus sign", [how], Not(InRe(value, Concat(plus_signed[1], any_text))))
        check(f"a value the number reader takes is cut whole after {name}", [how, is_in(value, accepted)], left == StringVal(""))
        check(f"a cut after {name} is never empty", [how], cut != StringVal(""))
    # So cutting again changes nothing, by the first and third claims with left = "".
    check(
        "every value the number reader takes is cut",
        [is_in(value, accepted)],
        InRe(value, Union(Concat(Union(run[1], lone[1]), any_text), side[1])),
    )
    check(
        "a stat cut by its shortest spelling",
        [split, is_in(cut, side), is_in(value, accepted)],
        left == StringVal(""),
        holds=False,
    )
    check(
        "a run cut before its last digit",
        [split, is_in(cut, run), is_in(value, accepted)],
        left == StringVal(""),
        holds=False,
    )
    check(
        "a number of digits alone",
        [by_run],
        is_in(cut, seq(minus, digits)),
        holds=False,
    )

    # The number handed on, NUMBER's first two groups or 0, is one Postgres's numeric and the
    # daemon's ExactNumber::parse take: digits with a dot anywhere among them or at an end.
    handed_on = seq(minus, either(seq(digits, many(seq(dot, many(digit, "*")), "?")), seq(dot, digits)))
    read = seq(minus, either(seq(digits, many(seq(dot, many(digit, "*")), "?")), seq(many(digit, "*"), dot, digits)))
    check("each number handed on is one both engines read", [is_in(value, handed_on)], is_in(value, read))
    check("a number with a bare dot", [is_in(value, seq(minus, number))], is_in(value, read), holds=False)


def prove_range():
    size, limit = Ints("size limit")
    fraction = Real("fraction")
    facts = [size >= 0, limit == 2_461_449_600, 0 <= fraction, fraction < 1]
    exact = ToReal(size) + fraction > ToReal(limit)
    check("a number is out of range by its whole part, or at the limit by its fraction", facts, exact == Or(size > limit, And(size == limit, fraction > 0)))
    check("a range read from the whole part alone", facts, exact == (size > limit), holds=False)
    check("a range that leaves out the limit", facts, exact == (size >= limit), holds=False)
    # A fraction is above 0 where a digit of it is, one digit at a time.
    before, last = Ints("before last")
    more = 10 * before + last
    grows = [before >= 0, 0 <= last, last <= 9]
    check("a run of digits is above 0 where one of them is", grows, (more > 0) == Or(before > 0, last > 0))


def prove_keys():
    a, b, c, d = String("a"), String("b"), String("c"), String("d")
    nul = StringVal(chr(0))
    no_nul = Star(Range(chr(1), chr(0x2FFFF)))
    same = a + nul + b == c + nul + d
    # termKey joins six fields. The rest of a key stands for b and d, so this one step, taken
    # for each field in turn, settles them all.
    check("a key's first field, and the rest, are read back", [InRe(a, no_nul), InRe(c, no_nul), same], And(a == c, b == d))
    check("a key whose fields hold a NUL", [same], And(a == c, b == d), holds=False)


def prove_deck_limit():
    kept, removed, companions, most = Ints("kept removed companions most")
    facts = [
        most == 1_000,
        0 <= removed,
        removed <= companions,  # Each line taken out uses up one companion line,
        companions <= kept,  # and no companion line is taken out.
        kept <= most,
    ]
    check("a deck within the limit is never refused for its companion's repeats", facts, kept + removed <= 2 * most)
    check("a limit of the entries kept alone", facts, kept + removed <= most, holds=False)


def prove_names():
    space = Array("space", IntSort(), BoolSort())
    end, cut, opened, k = Ints("end cut opened k")
    named = lambda at: And(at >= 1, Not(Select(space, at - 1)))
    # startOfSpaceBefore(opened): the spaces just before it are left out, and no more.
    walked = And(
        0 <= cut,
        cut <= opened,
        ForAll([k], Implies(And(cut <= k, k < opened), Select(space, k))),
        Or(cut == 0, Not(Select(space, cut - 1))),
    )
    # A trimmed line's greedy \\s+ leaves a first character that is no space.
    first = Not(Select(space, 0))
    check("a name keeps a character and ends in no space, after each cut", [first, named(end), 1 <= opened, opened < end, walked], named(cut))
    check("a cut that may open at the line's start", [first, named(end), 0 <= opened, opened < end, walked], named(cut), holds=False)
    check("a line that may start with a space", [named(end), 1 <= opened, opened < end, walked], named(cut), holds=False)


def compare_with_the_code():
    """Runs the real functions on random values and compares them with the languages above."""
    chooser = random.Random(20_261_223)
    pieces = [*"0123456789", *"..--++**xXyYzZ", *SIDES, "POW", "Tou", "x", "a", " ", "é", "e", "\n"]
    values = ["".join(chooser.choices(pieces, k=chooser.randint(1, 5))) for _ in range(200_000)]
    code = """
      import { leadingValue } from "@/lib/search/words";
      import { PLUS_SIGNED, readNumberValue } from "@/lib/search/stats";
      const values = JSON.parse(await Bun.stdin.text());
      console.log(JSON.stringify(values.map((value) =>
        [leadingValue(value) ?? null, readNumberValue(value).ok, PLUS_SIGNED.test(value)])));
    """
    real = subprocess.run(
        ["bun", "-e", code], input=json.dumps(values), capture_output=True, text=True, cwd=API, check=True
    )
    by_length = either(*[text(word) for word in sorted(SIDES, key=len, reverse=True)])
    number_first = re.compile(f"{run[0]}|{lone[0]}", re.ASCII)
    differ = []
    for value, (leading, is_read, is_plus) in zip(values, json.loads(real.stdout), strict=True):
        found = number_first.match(value) or re.match(by_length[0], value)
        model = [
            found.group() if found else None,
            re.fullmatch(accepted[0], value) is not None,
            re.match(plus_signed[0], value) is not None,
        ]
        if model != [leading, is_read, is_plus]:
            differ.append((value, model, [leading, is_read, is_plus]))
    global failures
    if differ:
        failures += 1
        print(f"FAILED the languages read as the code does: {differ[:5]}")
    else:
        print(f"the languages read {len(values)} random values as the code does")


prove_cuts()
prove_range()
prove_keys()
prove_deck_limit()
prove_names()
compare_with_the_code()
sys.exit(1 if failures else 0)
