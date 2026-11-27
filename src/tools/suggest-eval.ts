// Scores a card-name autocomplete on the golden list, test/fixtures/suggest-golden.json:
// typed texts, each with the card a player means by it, or none. Until there is a real
// suggest, it scores suggestNothing, a stand-in that suggests no card.
//
//   npm run eval:suggest                    the scores
//   npm run eval:suggest -- --check-names   the list's names, on the card database
//
// It prints the tuning entries' scores, the held-out entries' scores, and the tuning
// entries' scores group by group (GROUPS). Tune on the tuning entries alone; the
// held-out ones show whether a change helps texts nobody tuned it for. Each score is a
// share of the entries it applies to, or "–" when it applies to none:
//   top-1      the card is the first name; of the entries naming a card
//   recall@5   the card is among the first five names; of the same entries
//   MRR        1 / the card's rank among the names, 0 when absent; their mean
//   precision  of the answers marked confident, those whose first name is the card,
//              on an entry that may be confident
//   coverage   of the entries that should be confident, those answered confident with
//              the card first
//   mode       the answer reads the text as a name or as search syntax, as the entry
//              does; of every entry
//   kept out   of the entries listing names never to suggest, those suggesting none
// Beside precision, "confident" counts the answers marked confident. The scores compare
// names, not card keys: an extra named as a card is, such as the Tarmogoyf token,
// scores as that card.
//
// --check-names runs each entry's card as !"<name>" include:unstocked on the database
// DATABASE_URL names, and reports it unless search shows a card of exactly that name;
// and reports each name never to suggest that search shows a card by, or that no
// printing has. Run it on the full card database, such as verify-localcardboard's copy,
// after changing the list's names. It exits with 1 on a problem.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { count, type Db } from "@/db/query";
import { cardPrinting } from "@/db/schema";
import { search } from "@/db/search/engine";
import { errorMessage } from "@/lib/error-message";
import type { SuggestResponse } from "@/lib/search/suggest-types";

export const GROUPS = {
  exact: "the whole name or a face's, as typed or with its capitals, spaces or marks off",
  "start-of-name": "the start of a name",
  "start-of-word": "the start of a word of the name for each typed word, in order",
  middle: "the middle of a name",
  "typo-missing": "a name with a letter left out",
  "typo-extra": "a name with a letter too many",
  "typo-swapped": "a name with two letters swapped",
  "typo-wrong": "a name with a wrong letter",
  punctuation: "a name with its apostrophes, commas or hyphens left out or typed",
  accents: "a name with accents, typed with or without them",
  "split-cards": "both halves of a split or adventure card, or its second half",
  "back-faces": "the back face of a double-faced card",
  colon: "a name with a colon, which isn't a search word, typed with it, without it or up to it",
  "two-letters": "two letters",
  ambiguous: "text many cards fit, never confident",
  syntax: "search syntax, which is never a name",
  "never-suggested": "the name of an extra, or of a printing never shown",
} as const;

type Group = keyof typeof GROUPS;

const GROUP_NAMES = Object.keys(GROUPS) as [Group, ...Group[]];

const shared = {
  text: z.string().min(1),
  group: z.enum(GROUP_NAMES),
  heldOut: z.literal(true).optional(),
};

const entrySchema = z.discriminatedUnion("mode", [
  z.strictObject({
    ...shared,
    mode: z.literal("syntax"),
    name: z.null(),
    confident: z.literal(false),
  }),
  z
    .strictObject({
      ...shared,
      mode: z.literal("name"),
      // The card's whole name, spelt as search shows it; null when no one card is meant.
      name: z.string().min(1).nullable(),
      // "either" where a confident answer and an unsure one are both fair.
      confident: z.union([z.boolean(), z.literal("either")]),
      neverSuggested: z.array(z.string().min(1)).min(1).optional(),
    })
    .refine((entry) => entry.name !== null || entry.confident === false, {
      message: "an entry meaning no one card can't be confident",
    }),
]);

export type GoldenEntry = z.infer<typeof entrySchema>;

export function readGoldenList(value: unknown): GoldenEntry[] {
  return z.array(entrySchema).parse(value);
}

const GOLDEN_LIST = new URL("../../test/fixtures/suggest-golden.json", import.meta.url);

export async function loadGoldenList(): Promise<GoldenEntry[]> {
  return readGoldenList(JSON.parse(await readFile(GOLDEN_LIST, "utf8")));
}

export type Suggest = (text: string) => Promise<SuggestResponse>;

export const suggestNothing: Suggest = async (text) => ({
  mode: "name",
  query: text,
  names: [],
  confident: false,
});

interface Outcome {
  entry: GoldenEntry;
  rank: number | null;
  confident: boolean;
  modeRight: boolean;
  keptOut: boolean;
}

interface ScoreRule {
  label: string;
  appliesTo: (outcome: Outcome) => boolean;
  value: (outcome: Outcome) => number;
}

const namesACard = (outcome: Outcome) => outcome.entry.name !== null;

const SCORES = {
  top1: { label: "top-1", appliesTo: namesACard, value: ({ rank }) => Number(rank === 1) },
  recallAt5: {
    label: "recall@5",
    appliesTo: namesACard,
    value: ({ rank }) => Number(rank !== null && rank <= 5),
  },
  meanReciprocalRank: {
    label: "MRR",
    appliesTo: namesACard,
    value: ({ rank }) => (rank === null ? 0 : 1 / rank),
  },
  confidentPrecision: {
    label: "precision",
    appliesTo: ({ confident }) => confident,
    value: ({ entry, rank }) => Number(entry.confident !== false && rank === 1),
  },
  confidentCoverage: {
    label: "coverage",
    appliesTo: ({ entry }) => entry.confident === true,
    value: ({ confident, rank }) => Number(confident && rank === 1),
  },
  mode: { label: "mode", appliesTo: () => true, value: ({ modeRight }) => Number(modeRight) },
  keptOut: {
    label: "kept out",
    appliesTo: ({ entry }) => neverSuggested(entry).length > 0,
    value: ({ keptOut }) => Number(keptOut),
  },
} satisfies Record<string, ScoreRule>;

export type ScoreName = keyof typeof SCORES;

const SCORE_NAMES = Object.keys(SCORES) as ScoreName[];

// A score's mean over the `of` entries it applies to; null when there are none.
interface Score {
  value: number | null;
  of: number;
}

export interface Scores extends Record<ScoreName, Score> {
  entries: number;
}

export interface Report {
  tuning: Scores;
  heldOut: Scores;
  // The tuning entries' scores.
  byGroup: Record<Group, Scores>;
}

function neverSuggested(entry: GoldenEntry): string[] {
  return entry.mode === "name" ? (entry.neverSuggested ?? []) : [];
}

function outcomeOf(entry: GoldenEntry, answer: SuggestResponse): Outcome {
  const names = answer.mode === "name" ? answer.names.map(({ name }) => name) : [];
  const index = entry.name === null ? -1 : names.indexOf(entry.name);
  return {
    entry,
    rank: index === -1 ? null : index + 1,
    confident: answer.mode === "name" && answer.confident,
    modeRight: answer.mode === entry.mode,
    keptOut: !neverSuggested(entry).some((name) => names.includes(name)),
  };
}

function scoresOf(outcomes: Outcome[]): Scores {
  const scores = SCORE_NAMES.map((score): [ScoreName, Score] => {
    const { appliesTo, value } = SCORES[score];
    const scored = outcomes.filter(appliesTo);
    const total = scored.reduce((sum, outcome) => sum + value(outcome), 0);
    return [
      score,
      { value: scored.length === 0 ? null : total / scored.length, of: scored.length },
    ];
  });
  return { entries: outcomes.length, ...(Object.fromEntries(scores) as Record<ScoreName, Score>) };
}

export async function scoreSuggest(
  entries: readonly GoldenEntry[],
  suggest: Suggest,
): Promise<Report> {
  const outcomes: Outcome[] = [];
  for (const entry of entries) outcomes.push(outcomeOf(entry, await suggest(entry.text)));
  const tuning = outcomes.filter(({ entry }) => !entry.heldOut);
  const byGroup = GROUP_NAMES.map((group): [Group, Scores] => [
    group,
    scoresOf(tuning.filter(({ entry }) => entry.group === group)),
  ]);
  return {
    tuning: scoresOf(tuning),
    heldOut: scoresOf(outcomes.filter(({ entry }) => entry.heldOut)),
    byGroup: Object.fromEntries(byGroup) as Record<Group, Scores>,
  };
}

const LABEL_WIDTH = Math.max(...GROUP_NAMES.map((group) => group.length)) + 2;
const CELL_WIDTH = 11;

function cell(score: ScoreName, { value }: Score): string {
  if (value === null) return "–";
  return score === "meanReciprocalRank" ? value.toFixed(3) : `${(value * 100).toFixed(1)}%`;
}

interface Column {
  label: string;
  cell: (scores: Scores) => string;
}

const scoreColumn = (score: ScoreName): Column => ({
  label: SCORES[score].label,
  cell: (scores) => cell(score, scores[score]),
});

const COLUMNS: Column[] = [
  { label: "entries", cell: ({ entries }) => String(entries) },
  scoreColumn("top1"),
  scoreColumn("recallAt5"),
  scoreColumn("meanReciprocalRank"),
  { label: "confident", cell: ({ confidentPrecision }) => String(confidentPrecision.of) },
  scoreColumn("confidentPrecision"),
  scoreColumn("confidentCoverage"),
  scoreColumn("mode"),
  scoreColumn("keptOut"),
];

function row(label: string, scores: Scores): string {
  const cells = COLUMNS.map((column) => column.cell(scores).padStart(CELL_WIDTH));
  return label.padEnd(LABEL_WIDTH) + cells.join("");
}

function formatReport(report: Report): string[] {
  return [
    " ".repeat(LABEL_WIDTH) + COLUMNS.map(({ label }) => label.padStart(CELL_WIDTH)).join(""),
    row("tuning", report.tuning),
    row("held out", report.heldOut),
    "",
    "Tuning entries by group:",
    ...GROUP_NAMES.map((group) => row(`  ${group}`, report.byGroup[group])),
  ];
}

interface NameProblem {
  text: string;
  problem: string;
}

async function searchShowsCardNamed(db: Db, name: string): Promise<boolean> {
  const quoted = name.replace(/["\\]/g, "\\$&");
  const text = `!"${quoted}" include:unstocked`;
  const result = await search(db, { text });
  if (!result.ok) throw new Error(`${text} was refused: ${result.message}`);
  return result.cards.some((card) => card.name === name);
}

async function printingNamed(db: Db, name: string): Promise<boolean> {
  const named = sql`SELECT count(*) AS n FROM ${cardPrinting} WHERE ${cardPrinting.name} = ${name}`;
  return (await count(db, named)) > 0;
}

export async function checkNames(db: Db, entries: readonly GoldenEntry[]): Promise<NameProblem[]> {
  const problems: NameProblem[] = [];
  for (const entry of entries) {
    const { text } = entry;
    if (entry.name !== null && !(await searchShowsCardNamed(db, entry.name))) {
      problems.push({ text, problem: `search shows no card named ${entry.name}` });
    }
    for (const name of neverSuggested(entry)) {
      if (await searchShowsCardNamed(db, name)) {
        problems.push({ text, problem: `search shows a card named ${name}, never to suggest` });
      } else if (!(await printingNamed(db, name))) {
        problems.push({ text, problem: `no printing is named ${name}` });
      }
    }
  }
  return problems;
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { "check-names": { type: "boolean", default: false } } });
  const entries = await loadGoldenList();
  const heldOut = entries.filter((entry) => entry.heldOut).length;
  console.log(`${entries.length} entries, ${heldOut} held out (test/fixtures/suggest-golden.json)`);
  if (!values["check-names"]) {
    console.log("Scoring suggestNothing, which suggests no card.\n");
    console.log(formatReport(await scoreSuggest(entries, suggestNothing)).join("\n"));
    return 0;
  }
  const db = getDb();
  try {
    const problems = await checkNames(db, entries);
    for (const { text, problem } of problems) console.log(`${JSON.stringify(text)}: ${problem}`);
    const checked =
      entries.filter(({ name }) => name !== null).length + entries.flatMap(neverSuggested).length;
    console.log(`${checked} names checked, ${problems.length} problems`);
    return problems.length === 0 ? 0 : 1;
  } finally {
    await db.$client.end();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(`eval:suggest: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}
