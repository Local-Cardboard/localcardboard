"""Proofs for the name suggester's arithmetic, for texts of any length.

Claims, and the code each stands for:
  distance   Every path through the edit table that costs at most `most` stays inside the
             band, a row may stop the search early, stored costs fit 16 bits, and each letter
             missing from the other text costs at least 40.
             apps/api/src/lib/search/suggest-distance.ts and
             apps/api/searchd/src/suggest/distance.rs: fullWithinBand, boundedWithinBand,
             wholeTable, and foldedScore's letter test in suggest-rank.ts
  key        The hash kept in two 32-bit halves is FNV-1a over 64 bits.
             suggest-keys.ts keyHalves, keyRange, and suggest/keys.rs key
  pool       Adding the last-word bonus only near the 64th score loses none of the best 64.
             suggest-candidates.ts cut and pool, and suggest/lists.rs fuzzy_pool

Each is one step of an induction over the table's cells, the hash's bytes or the pool's
names, so it holds for every length. The steps are a translation by hand. Before proving,
the script runs that translation beside the real TypeScript on random texts, and each group
has a broken version that must fail. Rust's own numbers are compared with TypeScript's in
apps/api/test/proofs/suggest-twins.test.ts.

Run from the repo root: "$Z3PY" .agents/skills/verify-invariants/smt/suggest.py
"""

import json
import random
import subprocess
import sys
from pathlib import Path

from z3 import (
    And,
    BitVec,
    BitVecVal,
    Concat,
    If,
    Implies,
    Int,
    LShR,
    Not,
    Or,
    Solver,
    ZeroExt,
    sat,
    unsat,
)

ROOT = Path(__file__).resolve().parents[4]
INF = 20_000
MOST_NAME, MOST_TYPED = 63, 189
failures = 0
SWAPS = {}


def report(ok, text):
    global failures
    failures += not ok
    print(text if ok else f"FAILED {text}")


def holds(name, claim, given=()):
    """Proves the claim for every value the conditions allow."""
    solver = Solver()
    solver.set(timeout=60_000)
    solver.add(*given)
    if solver.check() != sat:
        return report(False, f"empty {name}: no values meet its conditions")
    solver.add(Not(claim))
    found = solver.check()
    if found == unsat:
        return report(True, f"proved {name}")
    report(False, f"{name}: {solver.model() if found == sat else found}")


def breaks(name, claim, given=()):
    """Checks that a broken version of a claim has a counterexample."""
    solver = Solver()
    solver.set(timeout=60_000)
    solver.add(*given, Not(claim))
    found = solver.check()
    if found == sat:
        return report(True, f"broken as expected {name}: {solver.model()}")
    report(False, f"missed {name}: {found}")


def longer(a, b):
    return If(a > b, a, b)


# The edit steps, as (rows down, columns right, least cost, most cost, letters of the typed
# text it can lose, letters of the name it can add). A step loses a letter kind only if the
# name lacks it. Dropping a repeated letter costs 40 and loses no kind.
STEPS = {
    "drop a letter": (1, 0, 100, 100, 1, 0),
    "drop a repeat": (1, 0, 40, 40, 0, 0),
    "add a letter": (0, 1, 100, 100, 0, 1),
    "add a repeat": (0, 1, 40, 40, 0, 0),
    "keep a letter": (1, 1, 0, 0, 0, 0),
    "change a letter": (1, 1, 40, 100, 1, 1),
    "swap two letters": (2, 2, 60, 60, 0, 0),
}


def distance():
    i, j, cost, step, most = (Int(name) for name in ("i", "j", "cost", "step", "most"))
    lost, gained = Int("lost"), Int("gained")
    for name, (down, right, low, high, loses, adds) in STEPS.items():
        given = [i >= 0, j >= 0, cost >= 0, low <= step, step <= high]
        ahead = i - j
        holds(
            f"{name}: 40 for each place off the diagonal",
            cost + step >= 40 * If(ahead + down - right >= 0, ahead + down - right, right - down - ahead),
            [*given, cost >= 40 * If(ahead >= 0, ahead, -ahead)],
        )
        holds(
            f"{name}: 40 for each letter missing",
            And(cost + step >= 40 * (lost + loses), cost + step >= 40 * (gained + adds)),
            [*given, lost >= 0, gained >= 0, cost >= 40 * lost, cost >= 40 * gained],
        )
    breaks(
        "a change for 35 with a letter missing",
        cost + 35 >= 40 * (lost + 1),
        [lost >= 0, cost >= 40 * lost],
    )

    # off: how far a cell is from the diagonal. end: how far the last cell is.
    off, end = Int("off"), Int("end")
    size = lambda x: If(x >= 0, x, -x)
    diff, budget = size(end), most / 40
    slack = (budget - diff) / 2
    low_margin = lambda slack: If(end > 0, diff + slack, slack)
    high_margin = lambda slack: If(end < 0, diff + slack, slack)
    fits = [most >= 0, 40 * (size(off) + size(end - off)) <= most]
    holds("a whole match over the budget by length alone is refused", diff <= budget, fits)
    holds(
        "a whole match within the budget stays in the band",
        And(off <= low_margin(slack), -off <= high_margin(slack)),
        fits,
    )
    breaks(
        "a band one place narrower",
        And(off <= low_margin(slack - 1), -off <= high_margin(slack - 1)),
        fits,
    )
    holds(
        "a match with a name's start within the budget stays in the band",
        size(off) <= most / 40 + 1,
        [most >= 0, 40 * size(off) <= most],
    )

    # A path reaches the last row through this row, or by a swap over it from the row before.
    row, before, left, through = Int("row"), Int("before"), Int("left"), Int("through")
    path = [left >= 0, Or(through >= row + left, through >= before + 60 + left)]
    holds("stopping early misses no match", Implies(And(row > most, before + 60 > most), through > most), path)
    breaks("stopping without the row before", Implies(row > most, through > most), path)

    # In the daemon's rows every stored cost, and every sum before the least is taken,
    # is at most INF and 100 for each row, whatever an earlier row left in a cell.
    above, corner, best = Int("above"), Int("corner"), Int("best")
    ceiling = INF + 100 * i
    held = [i >= 1, i <= MOST_TYPED, 0 <= above, above <= ceiling - 100, 0 <= corner]
    held += [corner <= ceiling - 100, 0 <= left, left <= ceiling, best <= above + 100, best >= 0]
    holds("a stored cost grows by at most 100 a row", best <= ceiling, held)
    holds("no sum passes 16 bits", And(above + 100 < 65_536, left + 100 < 65_536, corner + 100 < 65_536), held)
    n = Int("n")
    holds("the first row stays under INF", 100 * n < INF, [n >= 0, n <= MOST_NAME])
    holds(
        "a real cost is at most 100 for each letter of the longer text",
        And(100 * longer(i, j) < INF, corner + 100 <= 100 * longer(i, j)),
        [i >= 1, j >= 1, i <= MOST_TYPED, j <= MOST_NAME, corner <= 100 * longer(i - 1, j - 1)],
    )
    fives = Int("fives")
    holds("9999 is no real cost", 5 * fives != 9999)


def key():
    # keyHalves takes each byte into the low half, then multiplies by 2^40 + 0x1b3.
    high, low, byte = BitVec("high", 32), BitVec("low", 32), BitVec("byte", 8)
    holds(
        "a byte changes only the low half",
        Concat(high, low) ^ ZeroExt(56, byte) == Concat(high, low ^ ZeroExt(24, byte)),
    )
    # The code drops whole 2^32s twice: `carry` of them from the low half's product, which it
    # adds to the high half, and `dropped` of them from the high half's sum.
    top, bottom, carry, dropped = Int("top"), Int("bottom"), Int("carry"), Int("dropped")
    next_top, next_bottom = Int("next_top"), Int("next_bottom")
    given = [And(0 <= half, half < 2**32) for half in (top, bottom, next_top, next_bottom)]
    given.append(bottom * 0x1B3 == carry * 2**32 + next_bottom)
    whole = (top * 2**32 + bottom) * (2**40 + 0x1B3)
    lost = whole - (next_top * 2**32 + next_bottom)
    summed = top * 0x1B3 + bottom * 256
    stepped = [*given, summed + carry == dropped * 2**32 + next_top]
    holds("the halves are the 64-bit product", lost == 2**64 * (top * 256 + dropped), stepped)
    holds("every product and sum is a whole number JavaScript holds", summed + carry < 2**53, stepped)
    uncarried = [*given, summed == dropped * 2**32 + next_top]
    breaks("a hash without the carry", lost == 2**64 * (top * 256 + dropped), uncarried)

    # keyRange: the keys that share the first `bits` bits of the hash.
    mine, other, bits = BitVec("mine", 64), BitVec("other", 64), BitVec("bits", 64)
    below = (BitVecVal(1, 64) << (56 - bits)) - 1
    first = mine & ~below
    in_range = And(LShR(first, 1) <= LShR(other, 1), first <= other, other <= first | below)
    alike = LShR(mine, 56 - bits) == LShR(other, 56 - bits)
    positive = [LShR(mine, 60) == 0, LShR(other, 60) == 0, LShR(bits, 6) == 0, bits <= 56, bits >= 0]
    holds("a key's range is the keys sharing its first bits", in_range == alike, positive)


def pool():
    # A dropped name against any one of the 64 names at or above the cut.
    bonus, cut, dropped, kept = Int("bonus"), Int("cut"), Int("dropped"), Int("kept")
    ends, kept_ends = Int("ends"), Int("kept_ends")
    given = [bonus >= 0, 0 <= ends, ends <= 1, 0 <= kept_ends, kept_ends <= 1, kept >= cut]
    beaten = dropped + bonus * ends < kept + bonus * kept_ends
    holds("each name left out is below all 64 at the cut", beaten, [*given, dropped < cut - bonus])
    breaks("a cut without the bonus", beaten, [*given, dropped < cut])


def table(a, b):
    """The least cost over the steps above, which the claims are about."""
    rows = [[0] * (len(b) + 1) for _ in range(len(a) + 1)]
    for i in range(len(a) + 1):
        for j in range(len(b) + 1):
            ways = [0] if i == j == 0 else []
            if i:
                ways.append(rows[i - 1][j] + (40 if i > 1 and a[i - 1] == a[i - 2] else 100))
            if j:
                ways.append(rows[i][j - 1] + (40 if j > 1 and b[j - 1] == b[j - 2] else 100))
            if i and j:
                ways.append(rows[i - 1][j - 1] + SWAPS[a[i - 1] + b[j - 1]])
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                ways.append(rows[i - 2][j - 2] + 60)
            rows[i][j] = min(ways)
    last = rows[-1]
    prefix = min(last[1:])
    return [last[-1], prefix, max(j for j in range(1, len(b) + 1) if last[j] == prefix)]


def same_as_the_code():
    letters = "abcdefghijklmnopqrstuvwxyz0123456789"
    rng = random.Random(20261223)
    texts = lambda most: "".join(rng.choice(letters[: rng.choice([2, 4, 36])]) for _ in range(rng.randint(1, most)))
    pairs = [[texts(14), texts(14)] for _ in range(4_000)]
    pairs += [[texts(100), texts(63)] for _ in range(60)]
    words = [texts(20) for _ in range(500)] + ["", "Æther", "Jötun Grunt"]
    script = """
      const { distances } = await import(process.argv[1] + "/suggest-distance.ts");
      const { suggestKey } = await import(process.argv[1] + "/suggest-keys.ts");
      const { letters, pairs, words } = JSON.parse(await Bun.stdin.text());
      const swaps = {};
      for (const a of letters) for (const b of letters) swaps[a + b] = distances(a, b).full;
      const costs = pairs.map(([a, b]) => Object.values(distances(a, b)));
      console.log(JSON.stringify({ swaps, costs, keys: words.map((word) => suggestKey(5, word)) }));
    """
    ran = subprocess.run(
        ["bun", "-e", script, str(ROOT / "apps/api/src/lib/search")],
        input=json.dumps({"letters": letters, "pairs": pairs, "words": words}),
        capture_output=True,
        text=True,
        check=True,
        cwd=ROOT / "apps/api",
    )
    real = json.loads(ran.stdout)
    SWAPS.update(real["swaps"])
    wrong = [pair for pair, cost in zip(pairs, real["costs"]) if table(*pair) != cost]
    report(not wrong, f"{len(pairs) - len(wrong)} of {len(pairs)} texts cost what the code says")
    costs = sorted(set(SWAPS.values()))
    report(costs == [0, 40, 55, 60, 100], f"letter changes cost {costs}")
    kept = [pair for pair, cost in SWAPS.items() if cost == 0]
    report(set(kept) == {letter * 2 for letter in letters}, "only a letter kept as it is costs nothing")
    hashed = []
    for word in words:
        high, low = 0xCBF29CE4, 0x84222325
        for byte in word.encode():
            low ^= byte
            product = low * 0x1B3
            high = (high * 0x1B3 + (product >> 32) + ((low << 8) & 0xFFFFFFFF)) & 0xFFFFFFFF
            low = product & 0xFFFFFFFF
        hashed.append(str((5 << 56) | (high & 0xFFFFFF) << 32 | low))
    report(hashed == real["keys"], f"{len(words)} texts hash to the code's keys")


same_as_the_code()
distance()
key()
pool()
sys.exit(1 if failures else 0)
