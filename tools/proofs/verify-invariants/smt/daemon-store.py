"""Arithmetic of the search daemon and its snapshots, proved with Z3 for sizes no test can reach.

Run it with a Python that has z3-solver. It prints `proved <claim>` for each claim, then
`caught <mistake>` for each deliberately broken version. It exits 1 if a claim fails or a
mistake goes unnoticed.

The claims stand for this code, in apps/api/searchd/src:

- serve/clients.rs: `Client::read`, `Client::next_frame`. 64-bit lengths, any inbox.
  test/proofs/daemon-store.test.ts sends requests around 16 MiB to a daemon.
- format.rs: `Writer::put_raw`, `end_card_part`, `copy_card_part`. Any number of sections of
  any length. format/exhaustive.rs writes real files, format/proofs.rs proves `align`.
- format.rs: `Writer::finish`. format/exhaustive.rs shows that a real header is its digits
  and a fixed number of bytes, and that the longest one fits.
- check.rs: `offsets`, for a text pool of any size below 2^64 bytes.
- query/results.rs: `Pick::rank`, and query/sort.rs: the tail of a `Key`. All 64-bit keys
  whose parts keep to the sizes given.
- query/rows.rs: `write`. Any number of prices. stock/exhaustive.rs writes real rows.
- json_out.rs: `shortest`, for every float from 1/1024 up to 1024, with whole numbers of
  any size. One claim shows that the code's u64 and u128 hold them. `shortest` is also
  translated to Python below and compared with `repr`, as the Rust tests compare the
  original with `Display`.
"""

import random
import struct
import sys

from z3 import (
    And,
    BitVec,
    BitVecVal,
    BitVecs,
    If,
    Implies,
    Ints,
    Not,
    Or,
    Solver,
    ULE,
    ULT,
    ZeroExt,
    sat,
    unsat,
)

failed = False


def result(claim):
    solver = Solver()
    solver.set(timeout=60_000)
    solver.add(Not(claim))
    return solver.check(), solver


def prove(name, claims):
    """Proves every one of `claims`, the cases that make up one law."""
    global failed
    for claim in claims:
        found, solver = result(claim)
        if found != unsat:
            failed = True
            print(f"FAILED {name}: {found}", solver.model() if found == sat else "")
            return
    print(f"proved {name}")


def catches(name, claims):
    """A broken version of the code, which must have a counterexample."""
    global failed
    if any(result(claim)[0] == sat for claim in claims):
        print(f"caught {name}")
    else:
        failed = True
        print(f"MISSED {name}")


# A frame is a 4-byte length and that many bytes.

MAX_FRAME = 16 << 20
CHUNK = 16 << 10
held = BitVec("held", 64)
length = BitVec("length", 32)


def unfinished():
    """What `next_frame` has seen when it finds no frame to take."""
    long = ZeroExt(32, length)
    return Or(ULT(held, 4), And(ULE(long, MAX_FRAME), ULT(held, 4 + long)))


prove(
    "a frame of up to 16 MiB always has room to finish arriving",
    [Implies(unfinished(), ULT(held, 4 + MAX_FRAME))],
)
catches(
    "room for the frame without its length",
    [Implies(unfinished(), ULT(held, MAX_FRAME))],
)
got = BitVec("got", 64)
prove(
    "an inbox never outgrows one frame and one read",
    [
        Implies(
            And(ULT(held, 4 + MAX_FRAME), ULE(got, CHUNK)),
            ULT(held + got, 4 + MAX_FRAME + CHUNK),
        )
    ],
)

# Sections of a snapshot. By induction: `ends` is where the last of any sections already
# written ends, and `written` how many bytes the file has.

DATA_START = 64 << 10
at, ends, written, size = Ints("at ends written size")


def aligned(place):
    return (place + 63) / 64 * 64


def invariant(at, ends, written):
    return And(at >= DATA_START, DATA_START <= ends, ends <= at, written == at)


def put(aligned):
    start = aligned(at)
    padding = start - at
    return Implies(
        And(invariant(at, ends, written), size >= 0),
        And(
            start % 64 == 0,
            start >= ends,
            padding >= 0,
            padding < 64,
            invariant(start + size, start + size, written + padding + size),
        ),
    )


card_end = aligned(at)
prove(
    "sections never overlap, start on 64 bytes and end where the file does",
    [
        invariant(DATA_START, DATA_START, DATA_START),
        put(aligned),
        # `end_card_part` pads, and `copy_card_part` copies what lies before its end.
        Implies(
            invariant(at, ends, written),
            And(
                invariant(card_end, ends, written + card_end - at),
                invariant(card_end, ends, DATA_START + (card_end - DATA_START)),
            ),
        ),
    ],
)
catches("rounding a section's start down", [put(lambda place: place / 64 * 64)])

# The file's header is its numbers' digits and a fixed number of other bytes.

number, digits, most_digits = Ints("number digits most_digits")


def digits_of(n):
    return 1 + sum(If(n >= 10**k, 1, 0) for k in range(1, 40))


def longest(largest, bits):
    """A number adds no more to a header than the largest of its type does."""
    return Implies(
        And(0 <= number, number < 2**bits, digits <= most_digits),
        digits + digits_of(number) <= most_digits + digits_of(largest),
    )


prove(
    "a header is longest when each of its numbers is",
    [longest(2**64 - 1, 64), longest(2**32 - 1, 32)],
)
catches("numbers of 128 bits", [longest(2**64 - 1, 128)])

# A pool's offsets are cast to u32.

total, before = BitVecs("total before", 64)
LOW = BitVecVal(0xFFFF_FFFF, 64)


def casts_kept():
    return And(total & LOW == total, before & LOW == before)


prove(
    "a pool whose offsets wrapped is refused when it is opened",
    [Implies(And(ULE(before, total), total & LOW == total), casts_kept())],
)
catches(
    "comparing the last offset with the pool's size as 32 bits",
    [Implies(And(ULE(before, total), total & LOW == total & LOW), casts_kept())],
)

# Keys packed into 64 bits.


def in_order(parts, limits):
    """The packed key orders as its parts do, first to last."""
    a, b, small = [], [], []
    left, right = BitVecVal(0, 64), BitVecVal(0, 64)
    for name, shift in parts:
        x, y = BitVecs(f"{name}_a {name}_b", 64)
        a.append(x)
        b.append(y)
        small += [ULT(x, limits[name]), ULT(y, limits[name])]
        left, right = left | x << shift, right | y << shift
    less = ULT(a[-1], b[-1])
    for x, y in reversed(list(zip(a[:-1], b[:-1]))):
        less = Or(ULT(x, y), And(x == y, less))
    return Implies(And(small), ULT(left, right) == less)


PICK = [("preferred", 25), ("future", 24), ("rank", 0)]
PICK_LIMITS = {"preferred": 1 << 39, "future": 2, "rank": 1 << 24}
TAIL = [("name", 44), ("card", 26), ("out_of_stock", 25), ("future", 24), ("rank", 0)]
TAIL_LIMITS = {
    "name": 1 << 20,
    "card": 1 << 18,
    "out_of_stock": 2,
    "future": 2,
    "rank": 1 << 24,
}
prove(
    "a printing's packed key orders by its parts below 2^24 printings",
    [in_order(PICK, PICK_LIMITS)],
)
prove(
    "a result's packed tail orders by its parts below 2^18 cards and 2^20 names",
    [in_order(TAIL, TAIL_LIMITS)],
)
catches("2^25 printings", [in_order(PICK, PICK_LIMITS | {"rank": 1 << 25})])
catches("2^19 cards", [in_order(TAIL, TAIL_LIMITS | {"card": 1 << 19})])

# A row's text, its stock flag, its prices and `],`, in room made before writing them.

MOST_PRICE = len(',4294967295,"92233720368547758.07"')
text, prices, done, used, price = Ints("text prices done used price")


def row_fits(price_bytes):
    room = text + prices * price_bytes + 32
    sizes = And(text >= 0, prices >= 0, price >= 0, price <= MOST_PRICE)
    so_far = And(done >= 0, used >= text + 1, used <= text + 1 + MOST_PRICE * done)
    return [
        Implies(sizes, text + 1 <= room),
        # A short text is copied whole, all 16 bytes of it.
        Implies(
            And(sizes, so_far, done < prices),
            And(
                used + If(price < 16, 16, price) <= room,
                used + price <= text + 1 + MOST_PRICE * (done + 1),
            ),
        ),
        Implies(And(sizes, so_far, done == prices), used + 2 <= room),
    ]


prove("a row's prices fit the room made for them", row_fits(40))
catches("room for 33 bytes a price", row_fits(33))

# A page of results. The site asks for at most 175 (`MOST_CARDS_A_PAGE`).

rows, row_bytes, shops, rest = Ints("rows row_bytes shops rest")


def page_fits(most_rows):
    each = row_bytes + shops * MOST_PRICE + 5
    return [
        Implies(
            And(
                0 <= rows,
                rows <= most_rows,
                0 <= rest,
                rest <= 1 << 20,
                0 <= row_bytes,
                0 <= shops,
                each <= 89_000,
            ),
            # `rows * each` for a number of rows Z3 can multiply by.
            And([Implies(rows == n, n * each + rest <= MAX_FRAME) for n in range(most_rows + 1)]),
        )
    ]


prove("a page of 175 rows of up to 89,000 bytes fits the site's limit", page_fits(175))
catches("a page of 200 such rows", page_fits(200))

# `shortest`. A float is mantissa / 2^shift. Scaled by 10^places and doubled, so that halfway
# to the next float is a whole number too, it is value / unit, and each number less than
# half / unit away reads back as it.

m, low, high = Ints("m low high")
mantissa, value, left = Ints("mantissa value left")
CASES = [(1075 - e, 16 if e >= 1023 else 19) for e in range(1013, 1033)]


def bounds(shift, places):
    unit, half = 2 << shift, 10**places
    value = 2 * mantissa * half
    return unit, value - half, value + half


def kept_whole(shift, places):
    """The numbers `shortest` casts to u64 or shifts as u128 lose no bits."""
    unit, half, most = 2 << shift, 10**places, bounds(shift, places)[2]
    return Implies(
        And(1 << 52 < mantissa, mantissa < 1 << 53, 0 <= left, left < half),
        And(most < 2**64 * unit, most < 2**128, left * unit < 2**128, half << shift < 2**128),
    )


def never_halfway(shift, places):
    """Halfway points are odd * 5^places * 2^places, and a unit has more twos than that."""
    odd = 2 * mantissa + 1
    return And((2 << shift) % 2**places == 0, 5**places * odd != (2 << shift - places) * m)


def reads_back(shift, places, lowest=1):
    unit, least, most = bounds(shift, places)
    low, high = least / unit + lowest, most / unit
    return Implies(
        And(1 << 52 < mantissa, mantissa < 1 << 53, least % unit != 0, most % unit != 0),
        And(low <= high, And(low <= m, m <= high) == And(least < m * unit, m * unit < most)),
    )


def a_place_fewer(low_of):
    left = And(low_of(low) <= m, m <= high / 10)
    return Implies(
        And(0 <= low, low <= high),
        And(
            left == And(low <= 10 * m, 10 * m <= high),
            Implies(left, high / 10 * 10 >= low),
            Implies(high / 10 * 10 >= low, low_of(low) <= high / 10),
        ),
    )


def rounded_up(low):
    return (low + 9) / 10


def distance(n, step, value):
    return If(n * step >= value, n * step - value, value - n * step)


def closest(step, rounds=True):
    """The number chosen among the multiples of `step` is nearer than any other."""
    n, left = value / step, value % step
    chosen = n + If(And(rounds, 2 * left > step), 1, 0)
    return Implies(
        And(value >= 0, 2 * left != step, m != chosen),
        distance(chosen, step, value) < distance(m, step, value),
    )


prove("no cast or shift loses a bit", [kept_whole(*case) for case in CASES])
catches("floats from 1024 up to 2048", [kept_whole(1075 - 1033, 16)])
prove(
    "no number of 16 or 19 places lies halfway between two floats",
    [never_halfway(*case) for case in CASES],
)
prove(
    "the first range holds each number that reads back as the float, and at least one",
    [reads_back(*case) for case in CASES],
)
catches(
    "starting the range a number too low",
    [reads_back(*case, lowest=0) for case in CASES[-1:]],
)
prove(
    "each step keeps the numbers with a place fewer, and stops when none is left",
    [a_place_fewer(rounded_up)],
)
catches("rounding the lowest number down", [a_place_fewer(lambda low: low / 10)])
STEPS = sorted({10**dropped * (2 << s) for s, p in CASES for dropped in range(p + 1)})
prove("the number written is the closest of its length", [closest(step) for step in STEPS])
catches("cutting digits off without rounding", [closest(STEPS[0], rounds=False)])
# So it reads back as the float too: some number of that length does, and it is as close.


def shortest(f):
    """`shortest` of json_out.rs, line by line, and None where that leaves it to Display."""
    if not 1 / 1024 <= f < 1024:
        return None
    places = 16 if f >= 1 else 19
    (bits,) = struct.unpack("<Q", struct.pack("<d", f))
    fraction = bits & ((1 << 52) - 1)
    if fraction == 0:
        return None
    mantissa, shift = fraction | 1 << 52, 1075 - (bits >> 52)
    unit, half = 2 << shift, 10**places
    value = 2 * mantissa * half
    least, most = value - half, value + half
    if least % unit == 0 or most % unit == 0:
        return None
    low, high, one = least // unit + 1, most // unit, 1
    while places > 0 and high // 10 * 10 >= low:
        low, high, one, places = -(-low // 10), high // 10, one * 10, places - 1
    whole = value // unit
    n, left = divmod(whole, one)
    rest, middle = left * unit + value % unit, one * unit // 2
    if rest == middle:
        return None
    n += rest > middle
    digits = str(n).rjust(places + 1, "0")
    return digits if places == 0 else f"{digits[:-places]}.{digits[-places:]}"


random.seed(1)
written_here = 0
for _ in range(200_000):
    exponent = random.randrange(1011, 1035)
    (f,) = struct.unpack("<d", struct.pack("<Q", exponent << 52 | random.getrandbits(52)))
    short = random.randrange(10_000_000) / 10 ** random.randrange(9)
    for number in (f, short):
        text_here = shortest(number)
        if text_here is None:
            continue
        written_here += 1
        shown = repr(number).removesuffix(".0")
        if text_here != shown:
            failed = True
            print(f"FAILED the translation of shortest: {text_here}, not {shown}")
            break
print(f"checked the translation of shortest on {written_here} numbers")

sys.exit(failed)
