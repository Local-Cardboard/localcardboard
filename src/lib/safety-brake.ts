// The safety brake the Scryfall, price and tag imports share, with no database: a run
// that would take away too much at once stops, changing nothing, until a person checks
// the drop is real and reruns with --allow-missing. Each of the three calls it inside
// its run's transaction.

// A part of what is stored that a run would take away, e.g. 12 of 200 function tags.
// It is also the one shape the run log keeps of a brake: `brakeStopped` on a failed
// run's row, `brakeOverridden` on a run --allow-missing let through.
export interface BrakeShare {
  // What is counted, as the message names it: "printings", "function tags".
  what: string;
  wouldGo: number;
  outOf: number;
}

// A share trips the brake when more than `share` of what is stored would go, and at
// least `atLeast` rows.
export interface BrakeLimit {
  share: number;
  atLeast?: number;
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
  unlinkedPrices: { share: 0.01, atLeast: 10 },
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
  return `${wouldGo} of ${outOf} ${what} (${((wouldGo / outOf) * 100).toFixed(1)}%)`;
}

// Stops the run when any share is over the source's limit, naming those shares in one
// message, unless `allowMissing`. Returns the shares --allow-missing let through, for
// the run's row as `brakeOverridden`: none when nothing tripped.
export function safetyBrake(
  shares: readonly BrakeShare[],
  limit: BrakeLimit,
  { allowMissing }: { allowMissing: boolean },
): BrakeShare[] {
  const tripped = shares.filter((share) => trips(share, limit));
  if (tripped.length > 0 && !allowMissing) {
    const described = tripped.map(describeShare);
    throw new BrakeError(
      `safety brake: ${described.join(" and ")} would go, so nothing was ` +
        `changed. If the drop is real, rerun with --allow-missing.`,
      { brakeStopped: tripped },
    );
  }
  return tripped;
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
