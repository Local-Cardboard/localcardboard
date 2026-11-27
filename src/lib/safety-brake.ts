// The safety brake the Scryfall, price and tag imports share, with no database: a run
// that would take away too much at once, or that finds too much of its file it can't
// store, stops, changing nothing, until a person checks that is real and reruns with
// --allow-missing. Each of the three calls it inside its run's transaction.

// A part of what is stored that a run would take away, e.g. 12 of 200 function tags,
// or for a `found` limit, of the file's rows that the run found it can't store. It is
// also the one shape the run log keeps of a brake: `brakeStopped` on a failed run's row,
// `brakeOverridden` on a run --allow-missing let through.
export interface BrakeShare {
  // What is counted, as the message names it: "printings", "function tags".
  what: string;
  wouldGo: number;
  outOf: number;
}

// A share trips the brake when more than `share` of what is stored would go, and at
// least `atLeast` rows. Each limit is a whole percentage.
export interface BrakeLimit {
  share: number;
  atLeast?: number;
  // The share counts rows of the file the run found it can't store, not rows that
  // would go, and the stop says so.
  found?: true;
}

export const BRAKE_LIMITS = {
  // More than 1% of a table, and at least 5 rows, marked missing, so one retired
  // symbol can't stop every update (decision 33).
  scryfall: { share: 0.01, atLeast: 5 },
  // More than 5% fewer TCGplayer prices than the last successful run. The worst
  // normal day in 90 was 0.2% (decision 45).
  prices: { share: 0.05 },
  // More than 1% of the price file's TCGplayer prices, and at least 10, linked to no
  // printing. The four builds loaded by Nov 4, 2026 left 2 to 5 of about 155,000; the
  // token ID list alone links 1.2% (decision 98).
  unlinkedPrices: { share: 0.01, atLeast: 10, found: true },
  // More than 5% of a file's stored tags or taggings removed. The two builds compared
  // in the research note (§5) removed at most 0.04% of the taggings (decision 72).
  tags: { share: 0.05 },
} as const satisfies Record<string, BrakeLimit>;

// A run its safety brake stopped. Nothing was changed. `counts` holds what the run
// would have taken away, for its failed run's row.
export class BrakeError extends Error {
  constructor(
    message: string,
    readonly counts: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

function trips({ wouldGo, outOf }: BrakeShare, limit: BrakeLimit): boolean {
  return wouldGo > outOf * limit.share && wouldGo >= (limit.atLeast ?? 0);
}

// "12 of 200 function tags (6.0%)"
function describeShare({ what, wouldGo, outOf }: BrakeShare): string {
  return `${wouldGo} of ${outOf} ${what} (${percentNotRoundedToWhole(wouldGo, outOf)}%)`;
}

// toFixed throws past 100 places.
const MOST_PLACES = 100;

// The share as a percentage, with the fewest places, at least one, at which a share that
// isn't whole doesn't read as a whole number: 1507 of 150,673 is 1.0002%, not 1.0%. More
// places can't change a percentage that is a whole number as a float, as one of counts
// too big to divide exactly can be, so it gets one. One too small for 100 places gets an
// exponent (LOC-161).
function percentNotRoundedToWhole(part: number, whole: number): string {
  const percent = (part / whole) * 100;
  if ((part * 100) % whole === 0 || Number.isInteger(percent)) return percent.toFixed(1);
  for (let places = 1; places <= MOST_PLACES; places++) {
    const shown = percent.toFixed(places);
    if (!Number.isInteger(Number(shown))) return shown;
  }
  return percent.toExponential(1);
}

// One of a source's limits and the shares measured against it.
export interface BrakeCheck {
  limit: BrakeLimit;
  shares: readonly BrakeShare[];
}

// Stops the run when any share is over its limit, naming every such share in one
// message, unless `allowMissing`. Returns the shares --allow-missing let through, for
// the run's row as `brakeOverridden`: none when nothing tripped.
export function safetyBrake(
  checks: readonly BrakeCheck[],
  { allowMissing }: { allowMissing: boolean },
): BrakeShare[] {
  const tripped = checks
    .map(({ limit, shares }) => ({ limit, shares: shares.filter((share) => trips(share, limit)) }))
    .filter(({ shares }) => shares.length > 0);
  const overLimit = tripped.flatMap((check) => check.shares);
  if (overLimit.length > 0 && !allowMissing) {
    const stops = tripped.map(({ limit, shares }) => {
      const described = shares.map(describeShare).join(" and ");
      return limit.found ? `the run found ${described}` : `${described} would go`;
    });
    const check = tripped.length > 1 ? "each" : tripped[0]?.limit.found ? "that" : "the drop";
    throw new BrakeError(
      `safety brake: ${stops.join(" and ")}, so nothing was changed. If ${check} is real, ` +
        `rerun with --allow-missing.`,
      { brakeStopped: overLimit },
    );
  }
  return overLimit;
}

// What a run's counts carry of the shares --allow-missing let through: `brakeOverridden`,
// left out when none were.
export function letThroughCounts(shares: BrakeShare[]): { brakeOverridden?: BrakeShare[] } {
  return shares.length > 0 ? { brakeOverridden: shares } : {};
}

// A share --allow-missing let through, as the Scryfall, price and tag imports print it.
export function describeLetThrough(share: BrakeShare): string {
  return `--allow-missing let ${describeShare(share)} go`;
}
