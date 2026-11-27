// Scores card-name suggestions against the golden set, test/fixtures/suggest-golden.json,
// and exits with 1 when a score falls under its floor (FLOORS).
//
//   npm run eval:suggest
//
// It prints top-1, recall@5, MRR, confident precision and confident coverage, and the
// share of queries whose every expectation held, for the main part and the held-out part
// apart, overall and per group. Tune thresholds on the main part only: the held-out part
// shows whether a tuning holds on queries it never saw.
//
// What the queries expect follows Ronny's ranking (Nov 27, 2026): the first row is the
// strongest name match, exact (the whole name or a face) before prefix, word-prefix,
// infix and typo, and EDHREC rank only breaks ties inside one of those. An answer is
// confident only when its first row is clearly right: an exact name, the only name that
// fits short of a typo, or a typo well ahead of the next guess.
//
// suggest() comes with LOC-76. Until then this scores noSuggestions, which suggests
// nothing, and every floor is 0.
import { readFileSync } from "node:fs";
import { z } from "zod";

// An answer to one query, as the scores read it.
export type SuggestAnswer =
  | { mode: "syntax" }
  | { mode: "name"; names: readonly { name: string }[]; confident: boolean };

export type Suggest = (text: string) => Promise<SuggestAnswer>;

export const noSuggestions: Suggest = async () => ({ mode: "name", names: [], confident: false });

export const GROUPS = [
  "exact",
  "prefix",
  "word-prefix",
  "infix",
  "typo-missing",
  "typo-extra",
  "typo-swapped",
  "typo-wrong",
  "punctuation",
  "accents",
  "split",
  "back-face",
  "colon",
  "short",
  "ambiguous",
  "syntax",
  "extras",
] as const;

type Group = (typeof GROUPS)[number];

// A name query states at least one of: the first row's name (top), whether the answer
// must or must not be confident, and names no row may hold (extras).
const nameQuery = z
  .strictObject({
    text: z.string().min(1),
    group: z.enum(GROUPS).exclude(["syntax"]),
    top: z.string().min(1).optional(),
    confident: z.boolean().optional(),
    absent: z.array(z.string().min(1)).min(1).optional(),
  })
  .refine(
    ({ top, confident, absent }) =>
      top !== undefined || confident !== undefined || absent !== undefined,
    { message: "a name query needs top, confident or absent" },
  );

const syntaxQuery = z.strictObject({
  text: z.string().min(1),
  group: z.literal("syntax"),
  mode: z.literal("syntax"),
});

const queries = z.array(z.union([nameQuery, syntaxQuery]));

const goldenSetSchema = z.strictObject({ main: queries, heldOut: queries });

type GoldenSet = z.infer<typeof goldenSetSchema>;
type Query = GoldenSet["main"][number];

export function parseGoldenSet(value: unknown): GoldenSet {
  return goldenSetSchema.parse(value);
}

const GOLDEN_SET = new URL("../../test/fixtures/suggest-golden.json", import.meta.url);

export function readGoldenSet(): GoldenSet {
  return parseGoldenSet(JSON.parse(readFileSync(GOLDEN_SET, "utf8")));
}

const PARTS = ["main", "heldOut"] as const;
type Part = (typeof PARTS)[number];

const METRICS = [
  "top1",
  "recall5",
  "mrr",
  "confidentPrecision",
  "confidentCoverage",
  "met",
] as const;
type Metric = (typeof METRICS)[number];

// A mean that may have nothing to average: no query names a top, or nothing is confident.
interface Mean {
  total: number;
  count: number;
}

type Scores = { queries: number } & Record<Metric, Mean>;

interface PartReport {
  overall: Scores;
  groups: Map<Group, Scores>;
}

type Report = Record<Part, PartReport>;

// What one answer earned. rank is the expected top's place from 1, 0 when it is missing,
// and null when the query names no top.
interface Mark {
  group: Group;
  rank: number | null;
  confident: boolean;
  confidentRight: boolean;
  wantedConfident: boolean;
  met: boolean;
}

function mark(query: Query, answer: SuggestAnswer): Mark {
  const { group } = query;
  if ("mode" in query) {
    const met = answer.mode === "syntax";
    return {
      group,
      rank: null,
      confident: false,
      confidentRight: false,
      wantedConfident: false,
      met,
    };
  }
  const names = answer.mode === "name" ? answer.names.map(({ name }) => name) : [];
  const confident = answer.mode === "name" && answer.confident;
  const rank = query.top === undefined ? null : names.indexOf(query.top) + 1;
  // Right only when the query names the first row and doesn't rule confidence out; a
  // confident answer to a query that names no top counts as wrong.
  const confidentRight = confident && rank === 1 && query.confident !== false;
  const met =
    answer.mode === "name" &&
    (rank === null || rank === 1) &&
    (query.confident === undefined || query.confident === confident) &&
    !(query.absent ?? []).some((name) => names.includes(name));
  return { group, rank, confident, confidentRight, wantedConfident: query.confident === true, met };
}

function share<T>(items: readonly T[], test: (item: T) => boolean): Mean {
  return { total: items.filter(test).length, count: items.length };
}

function scoresOf(marks: readonly Mark[]): Scores {
  const ranks = marks.flatMap(({ rank }) => (rank === null ? [] : [rank]));
  const reciprocalRanks = ranks.map((rank) => (rank === 0 ? 0 : 1 / rank));
  return {
    queries: marks.length,
    top1: share(ranks, (rank) => rank === 1),
    recall5: share(ranks, (rank) => rank >= 1 && rank <= 5),
    mrr: { total: reciprocalRanks.reduce((sum, value) => sum + value, 0), count: ranks.length },
    confidentPrecision: share(
      marks.filter(({ confident }) => confident),
      ({ confidentRight }) => confidentRight,
    ),
    confidentCoverage: share(
      marks.filter(({ wantedConfident }) => wantedConfident),
      ({ confidentRight }) => confidentRight,
    ),
    met: share(marks, ({ met }) => met),
  };
}

// One query at a time, so a suggest() on the database holds one connection.
async function scorePart(part: readonly Query[], suggest: Suggest): Promise<PartReport> {
  const marks: Mark[] = [];
  for (const query of part) marks.push(mark(query, await suggest(query.text)));
  const groups = new Map<Group, Scores>();
  for (const group of GROUPS) {
    const inGroup = marks.filter((one) => one.group === group);
    if (inGroup.length > 0) groups.set(group, scoresOf(inGroup));
  }
  return { overall: scoresOf(marks), groups };
}

export async function scoreGoldenSet(golden: GoldenSet, suggest: Suggest): Promise<Report> {
  return {
    main: await scorePart(golden.main, suggest),
    heldOut: await scorePart(golden.heldOut, suggest),
  };
}

// The lowest each part's overall score may fall to; a mean with nothing to average counts
// as 0. LOC-76 sets them from suggest()'s first run, each rounded down.
export const FLOORS: Record<Part, Record<Metric, number>> = {
  main: { top1: 0, recall5: 0, mrr: 0, confidentPrecision: 0, confidentCoverage: 0, met: 0 },
  heldOut: { top1: 0, recall5: 0, mrr: 0, confidentPrecision: 0, confidentCoverage: 0, met: 0 },
};

function valueOf({ total, count }: Mean): number | null {
  return count === 0 ? null : total / count;
}

const PART_NAMES: Record<Part, string> = { main: "main", heldOut: "held-out" };

const HEADINGS: Record<Metric, string> = {
  top1: "top-1",
  recall5: "recall@5",
  mrr: "MRR",
  confidentPrecision: "conf. precision",
  confidentCoverage: "conf. coverage",
  met: "met",
};

// Each overall score under its floor, as a line to print.
export function belowFloors(report: Report, floors = FLOORS): string[] {
  return PARTS.flatMap((part) =>
    METRICS.flatMap((metric) => {
      const value = valueOf(report[part].overall[metric]) ?? 0;
      const floor = floors[part][metric];
      const where = `${PART_NAMES[part]} ${HEADINGS[metric]}`;
      return value < floor ? [`${where} ${value.toFixed(3)} is under its floor ${floor}`] : [];
    }),
  );
}

function formatPart(part: Part, { overall, groups }: PartReport): string[] {
  const rows = [["all", overall] as const, ...groups].map(([group, scores]) => [
    group,
    String(scores.queries),
    ...METRICS.map((metric) => valueOf(scores[metric])?.toFixed(3) ?? "-"),
  ]);
  const heading = ["group", "queries", ...METRICS.map((metric) => HEADINGS[metric])];
  const table = [heading, ...rows];
  const widths = heading.map((_, column) =>
    Math.max(...table.map((row) => row[column]?.length ?? 0)),
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, column) => {
        const width = widths[column] ?? 0;
        return column === 0 ? cell.padEnd(width) : cell.padStart(width);
      })
      .join("  ");
  return ["", `${PART_NAMES[part]}, ${overall.queries} queries`, ...table.map(line)];
}

if (import.meta.main) {
  const report = await scoreGoldenSet(readGoldenSet(), noSuggestions);
  console.log("Scoring noSuggestions, which suggests nothing, until suggest() lands (LOC-76).");
  for (const part of PARTS) console.log(formatPart(part, report[part]).join("\n"));
  const below = belowFloors(report);
  for (const line of below) console.error(line);
  if (below.length > 0) process.exitCode = 1;
}
