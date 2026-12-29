import { describe, expect, it } from "vitest";
import {
  BRAKE_LIMITS,
  BrakeError,
  describeLetThrough,
  safetyBrake,
  type BrakeCheck,
  type BrakeLimit,
  type BrakeShare,
} from "@/lib/safety-brake";

// The safety brake's rules (spec #187, "The safety brake module"), with no database.
// That the Scryfall, price and tag imports each stop inside their run's transaction,
// changing nothing, is shown in their own import tests.

const stoppedBy = (checks: readonly BrakeCheck[]) => {
  try {
    safetyBrake(checks, { allowMissing: false });
  } catch (error) {
    if (error instanceof BrakeError) return error;
    throw error;
  }
  throw new Error("the brake let it through");
};

const stopped = (shares: readonly BrakeShare[], limit: BrakeLimit) =>
  stoppedBy([{ limit, shares }]);

describe("each source's limit", () => {
  // Just under each limit trips nothing; just over it stops the run.
  const cases: {
    source: keyof typeof BRAKE_LIMITS;
    what: string;
    outOf: number;
    under: number;
    over: number;
  }[] = [
    // Scryfall: more than 1% of a table, and at least 5 rows.
    { source: "scryfall", what: "printings", outOf: 1000, under: 10, over: 11 },
    { source: "scryfall", what: "sets", outOf: 84, under: 4, over: 5 },
    // Compare volume with the last successful run.
    { source: "prices", what: "TCGplayer prices", outOf: 100, under: 5, over: 6 },
    { source: "prices", what: "TCGplayer prices", outOf: 37, under: 1, over: 2 },
    // Compare unlinked prices with this file's total. 155,081 was the last real night's count.
    {
      source: "unlinkedPrices",
      what: "TCGplayer prices linked to no printing",
      outOf: 155_081,
      under: 1550,
      over: 1551,
    },
    {
      source: "unlinkedPrices",
      what: "TCGplayer prices linked to no printing",
      outOf: 37,
      under: 9,
      over: 10,
    },
    // Tags: more than 5% of a file's stored tags or taggings.
    { source: "tags", what: "function tags", outOf: 100, under: 5, over: 6 },
    { source: "tags", what: "art taggings", outOf: 25, under: 1, over: 2 },
    // Rulings: more than 5% of the stored rulings, or of the cards that have any.
    { source: "rulings", what: "rulings", outOf: 100, under: 5, over: 6 },
  ];

  for (const { source, what, outOf, under, over } of cases) {
    const limit = BRAKE_LIMITS[source];

    it(`${source}: ${under} of ${outOf} ${what} go, ${over} stop the run`, () => {
      const underShare = { what, wouldGo: under, outOf };
      expect(safetyBrake([{ limit, shares: [underShare] }], { allowMissing: false })).toEqual([]);

      const overShare = { what, wouldGo: over, outOf };
      const brake = stopped([overShare], limit);
      expect(brake.counts).toEqual({ brakeStopped: [overShare] });
    });
  }
});

describe("the message", () => {
  it("names what would go, with its percentage, and how to let it through", () => {
    const brake = stopped([{ what: "printings", wouldGo: 11, outOf: 1000 }], BRAKE_LIMITS.scryfall);
    expect(brake.message).toBe(
      "safety brake: 11 of 1000 printings (1.1%) would go, so nothing was changed. " +
        "If the drop is real, rerun with --allow-missing.",
    );
  });

  it("names only the shares that trip, and logs only those", () => {
    const tags = { what: "function tags", wouldGo: 1, outOf: 5 };
    const taggings = { what: "function taggings", wouldGo: 15, outOf: 156 };
    const quiet = { what: "function taggings", wouldGo: 1, outOf: 156 };

    const both = stopped([tags, taggings], BRAKE_LIMITS.tags);
    expect(both.message).toBe(
      "safety brake: 1 of 5 function tags (20.0%) and 15 of 156 function taggings (9.6%) " +
        "would go, so nothing was changed. If the drop is real, rerun with --allow-missing.",
    );
    expect(both.counts).toEqual({ brakeStopped: [tags, taggings] });

    const one = stopped([tags, quiet], BRAKE_LIMITS.tags);
    expect(one.message).toMatch(/^safety brake: 1 of 5 function tags \(20\.0%\) would go,/);
    expect(one.counts).toEqual({ brakeStopped: [tags] });
    const letThrough = safetyBrake([{ limit: BRAKE_LIMITS.tags, shares: [tags, quiet] }], {
      allowMissing: true,
    });
    expect(letThrough).toEqual([tags]);
  });

  it("says what --allow-missing let through, the same way for the Scryfall, price and tag imports", () => {
    expect(describeLetThrough({ what: "TCGplayer prices", wouldGo: 2, outOf: 37 })).toBe(
      "--allow-missing let 2 of 37 TCGplayer prices (5.4%) go",
    );
  });

  it("says the run found prices linked to no printing, which take nothing away", () => {
    const unlinked = {
      what: "TCGplayer prices linked to no printing",
      wouldGo: 1507,
      outOf: 150_673,
    };
    expect(stopped([unlinked], BRAKE_LIMITS.unlinkedPrices).message).toBe(
      "safety brake: the run found 1507 of 150673 TCGplayer prices linked to no printing " +
        "(1.0002%), so nothing was changed. If that is real, rerun with --allow-missing.",
    );
  });

  // 2^60 of 2^140 first reads as more than 0 at 22 places, past the 20 the brake once
  // stopped at, and 1 of 2^400 past toFixed's 100, so it gets an exponent (LOC-161).
  it("shows a share of counts too big to hold exactly as more than 0", () => {
    const percentOf = (wouldGo: number, outOf: number) =>
      /\((.+)%\)/.exec(describeLetThrough({ what: "rows", wouldGo, outOf }))?.[1];
    expect(percentOf(2 ** 60, 2 ** 140)).toBe("0.0000000000000000000001");
    expect(percentOf(1, 2 ** 400)).toBe("3.9e-119");
  });
});
