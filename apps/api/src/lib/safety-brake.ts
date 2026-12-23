export interface BrakeShare {
  what: string;
  wouldGo: number;
  outOf: number;
}

export interface BrakeLimit {
  share: number;
  atLeast?: number;
  found?: true;
}

export const BRAKE_LIMITS = {
  scryfall: { share: 0.01, atLeast: 5 },
  // Price counts can't detect missing IDs. In a trial, an empty token ID list
  // left about 1.2% of prices unlinked, so coverage needs a tighter limit.
  prices: { share: 0.05 },
  unlinkedPrices: { share: 0.01, atLeast: 10, found: true },
  tags: { share: 0.05 },
  rulings: { share: 0.05 },
} as const satisfies Record<string, BrakeLimit>;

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

function describeShare({ what, wouldGo, outOf }: BrakeShare): string {
  return `${wouldGo} of ${outOf} ${what} (${percentNotRoundedToWhole(wouldGo, outOf)}%)`;
}

// toFixed throws past 100 places.
const MOST_PLACES = 100;

function percentNotRoundedToWhole(part: number, whole: number): string {
  const percent = (part / whole) * 100;
  if ((part * 100) % whole === 0 || Number.isInteger(percent)) return percent.toFixed(1);
  for (let places = 1; places <= MOST_PLACES; places++) {
    const shown = percent.toFixed(places);
    if (!Number.isInteger(Number(shown))) return shown;
  }
  return percent.toExponential(1);
}

export interface BrakeCheck {
  limit: BrakeLimit;
  shares: readonly BrakeShare[];
}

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

export function letThroughCounts(shares: BrakeShare[]): { brakeOverridden?: BrakeShare[] } {
  return shares.length > 0 ? { brakeOverridden: shares } : {};
}

export function describeLetThrough(share: BrakeShare): string {
  return `--allow-missing let ${describeShare(share)} go`;
}
