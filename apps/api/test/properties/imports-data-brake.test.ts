import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BRAKE_LIMITS,
  BrakeError,
  describeLetThrough,
  safetyBrake,
  type BrakeCheck,
  type BrakeShare,
} from "@/lib/safety-brake";
import { runs } from "./runs";

// The safety brake over any counts. The rules are written out here again, in whole numbers,
// so a slip in the shared table or in a comparison shows.
const RULES = {
  scryfall: { percent: 1, atLeast: 5, found: false },
  prices: { percent: 5, atLeast: 0, found: false },
  unlinkedPrices: { percent: 1, atLeast: 10, found: true },
  tags: { percent: 5, atLeast: 0, found: false },
  rulings: { percent: 5, atLeast: 0, found: false },
} as const;
type Source = keyof typeof RULES;
const SOURCES = Object.keys(RULES) as Source[];

const isOver = (source: Source, { wouldGo, outOf }: BrakeShare) =>
  100 * wouldGo > RULES[source].percent * outOf && wouldGo >= RULES[source].atLeast;

// Counts a night can bring, most of them within one of the source's limits.
const countsNear = (source: Source) => {
  const { percent, atLeast } = RULES[source];
  return fc.integer({ min: 0, max: 200_000 }).chain((outOf) => {
    const atLimit = Math.floor((outOf * percent) / 100);
    const near = [atLimit - 1, atLimit, atLimit + 1, atLeast - 1, atLeast, atLeast + 1, 0, outOf];
    return fc.record({
      wouldGo: fc.oneof(
        { arbitrary: fc.constantFrom(...near.map((n) => Math.max(0, n))), weight: 4 },
        { arbitrary: fc.integer({ min: 0, max: outOf }), weight: 1 },
      ),
      outOf: fc.constant(outOf),
    });
  });
};

type Check = { source: Source; shares: BrakeShare[] };
const checksOf = fc
  .array(
    fc.constantFrom(...SOURCES).chain((source) =>
      fc.record({
        source: fc.constant(source),
        counts: fc.array(countsNear(source), { maxLength: 3 }),
      }),
    ),
    { minLength: 1, maxLength: 4 },
  )
  .map((checks) =>
    checks.map(({ source, counts }, at): Check => ({
      source,
      // No name holds another, so a message names a share only on purpose.
      shares: counts.map((share, n) => ({ what: `<${source} ${at}.${n}>`, ...share })),
    })),
  );

const asGiven = (checks: Check[]): BrakeCheck[] =>
  checks.map(({ source, shares }) => ({ limit: BRAKE_LIMITS[source], shares }));

const overOnly = (checks: Check[]) =>
  checks
    .map(({ source, shares }) => ({
      source,
      shares: shares.filter((each) => isOver(source, each)),
    }))
    .filter(({ shares }) => shares.length > 0);

function stoppedBy(checks: Check[]): BrakeError | undefined {
  try {
    safetyBrake(asGiven(checks), { allowMissing: false });
  } catch (error) {
    if (error instanceof BrakeError) return error;
    throw error;
  }
  return undefined;
}

// A night that loses too many prices and has too many linked to no printing.
const twoLimits: Check[] = [
  { source: "prices", shares: [{ what: "<prices>", wouldGo: 6, outOf: 100 }] },
  { source: "unlinkedPrices", shares: [{ what: "<unlinked>", wouldGo: 10, outOf: 94 }] },
];

describe("the safety brake over any counts", () => {
  it("stops a run exactly when a share is over its limit, logging each such share in order", () => {
    fc.assert(
      fc.property(checksOf, (checks) => {
        const over = overOnly(checks).flatMap(({ shares }) => shares);
        expect(stoppedBy(checks)?.counts).toEqual(over.length ? { brakeStopped: over } : undefined);
        // --allow-missing lets the same shares through and names them.
        expect(safetyBrake(asGiven(checks), { allowMissing: true })).toEqual(over);
      }),
      { ...runs(400), examples: [[twoLimits]] },
    );
  });

  it("gives each limit passed a clause of its own, and says prices with no printing were found, not lost", () => {
    fc.assert(
      fc.property(checksOf, (checks) => {
        const over = overOnly(checks);
        fc.pre(over.length > 0);
        const { message } = stoppedBy(checks)!;
        const [, listed, real] =
          /^safety brake: (.*), so nothing was changed\. If (.*) is real, rerun with --allow-missing\.$/.exec(
            message,
          )!;
        // The percentages have a law of their own below.
        const clauses = over.map(({ source, shares }) => {
          const named = shares
            .map(({ what, wouldGo, outOf }) => `${wouldGo} of ${outOf} ${what} (%)`)
            .join(" and ");
          return RULES[source].found ? `the run found ${named}` : `${named} would go`;
        });
        expect(listed!.replace(/\([^()]*%\)/g, "(%)")).toBe(clauses.join(" and "));
        const found = RULES[over[0]!.source].found;
        expect(real).toBe(over.length > 1 ? "each" : found ? "that" : "the drop");
      }),
      { ...runs(400), examples: [[twoLimits], [[twoLimits[1]!]]] },
    );
  });
});

// The percentage a message shows for a share.
const shownPercent = (wouldGo: number, outOf: number): string =>
  /\(([^()]*)%\)/.exec(describeLetThrough({ what: "rows", wouldGo, outOf }))![1]!;

describe("the percentage the safety brake shows", () => {
  // 1,507 of 150,673 once read as 1.0%, the limit itself, so the stop looked wrong.
  const ordinary = fc
    .record({
      outOf: fc.oneof(fc.integer({ min: 1, max: 5_000 }), fc.integer({ min: 1, max: 1e9 })),
      percent: fc.constantFrom(0, 1, 5, 100),
      off: fc.integer({ min: -2, max: 2 }),
      anywhere: fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { freq: 4 }),
    })
    .map(({ outOf, percent, off, anywhere }) => {
      const part = anywhere === null ? Math.floor((outOf * percent) / 100) + off : outOf * anywhere;
      return { outOf, wouldGo: Math.min(outOf, Math.max(0, Math.floor(part))) };
    });

  it("reads as a whole number only when the share is one, so a share over its limit reads over it", () => {
    fc.assert(
      fc.property(ordinary, ({ wouldGo, outOf }) => {
        const shown = shownPercent(wouldGo, outOf);
        expect(shown).toMatch(/^\d+\.\d+$/);
        const whole = (wouldGo * 100) % outOf === 0;
        expect(Number.isInteger(Number(shown)), `${wouldGo} of ${outOf}: ${shown}%`).toBe(whole);
        for (const percent of [1, 5])
          expect(Number(shown) > percent, `${wouldGo} of ${outOf}: ${shown}%`).toBe(
            wouldGo * 100 > percent * outOf,
          );
      }),
      {
        ...runs(1000),
        examples: [[{ wouldGo: 1507, outOf: 150_673 }], [{ wouldGo: 10_001, outOf: 1_000_099 }]],
      },
    );
  });

  // Counts no table reaches, but a wrong one may: past 2^53 a share can't be multiplied by
  // 100 exactly, which once threw a RangeError in place of the message.
  const powerOfTwo = (max: number) => fc.integer({ min: 0, max }).map((n) => 2 ** n);
  const huge = fc
    .oneof(
      fc.tuple(powerOfTwo(400), powerOfTwo(400)),
      fc.tuple(fc.constantFrom(1, 2 ** 53 - 1, 2 ** 53, 1e16, 1e21, 1e300), powerOfTwo(1000)),
      fc.constantFrom(1, 2 ** 53 - 1, 2 ** 53, 2 ** 53 + 2, 1e16, 1e21, 1e300).map((n) => [n, n]),
      fc.tuple(fc.maxSafeNat(), fc.maxSafeNat()).filter(([a, b]) => a > 0 && b > 0),
    )
    .map(([a, b]) => ({ wouldGo: Math.min(a!, b!), outOf: Math.max(a!, b!) }));

  it("stays right for counts too big to multiply exactly: above 0, close to the share, and short when whole", () => {
    fc.assert(
      fc.property(huge, ({ wouldGo, outOf }) => {
        const shown = shownPercent(wouldGo, outOf);
        const percent = (wouldGo / outOf) * 100;
        expect(shown).toMatch(/^\d+\.\d+(e-\d+)?$/);
        expect(Number(shown), `${wouldGo} of ${outOf}: ${shown}%`).toBeGreaterThan(0);
        // As close as its own last place allows.
        const [digits, exponent = "0"] = shown.split("e");
        const lastPlace = 10 ** (Number(exponent) - digits!.split(".")[1]!.length);
        expect(Math.abs(Number(shown) - percent)).toBeLessThanOrEqual(lastPlace);
        if (Number.isInteger(percent)) expect(shown).toBe(`${BigInt(percent)}.0`);
      }),
      {
        ...runs(1000),
        examples: [
          [{ wouldGo: 1, outOf: 1e300 }],
          [{ wouldGo: 2 ** 60, outOf: 2 ** 140 }],
          [{ wouldGo: 2 ** 53 - 1, outOf: 2 ** 53 - 1 }],
        ],
      },
    );
  });
});
