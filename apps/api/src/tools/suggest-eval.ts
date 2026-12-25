import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { cardName } from "@/db/card-names";
import { count, rows, type Db } from "@/db/query";
import { cardPrinting, cardSet } from "@/db/schema";
import { search } from "@/db/search/engine";
import { extraPrinting } from "@/db/search/extras";
import { cardsAnswerReads, suggest } from "@/db/search/suggest";
import { cardKey, isShown } from "@/db/shown-printings";
import { mapConcurrent, readConcurrency } from "@/lib/concurrency";
import { getDatabasePoolMax } from "@/lib/env";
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
  "or-names": "a text with the word or in it, a name when it matches a card's, else search syntax",
} as const;

export const ADVERSARIAL_GROUPS = {
  exact: "a whole name, from staples and basic lands to the shortest and longest names",
  "prefix-early": "the first few letters of a name",
  "shared-family": "a name many cards start with, such as a character's",
  "leading-the": "a name that starts with The, typed without it",
  "word-skip": "the start of some words of a name, with the words between left out",
  "out-of-order": "the words of a name in another order",
  infix: "the middle of a word of a name",
  "typo-short": "a short name with one letter wrong, missing, extra or swapped",
  "typo-single": "a name with one letter wrong, missing, extra or swapped",
  "typo-multi": "a hard name with two to four letters wrong",
  phonetic: "a name spelled the way it sounds",
  british: "a name with British spelling, such as defence or armour",
  "prefix-typo": "the start of a name with a typo in it",
  "space-typo": "a name with a space left out or put in, with or without a typo",
  "skip-and-typo": "some words of a name, with words left out and a typo",
  "keyboard-typo": "a name with a letter from a key beside the right one",
  "flavor-and-printed": "a card's flavor name, or its Universes Within name",
  "punctuation-accents": "a name with its punctuation or accents left out or typed",
  "split-dfc-room-omen": "one face or half of a card with two, or both, with or without a typo",
  "initials-acronyms": "the first letters of a name's words, such as wog for Wrath of God",
  "syntax-and-or": "search syntax, and names with the word or in them",
  "never-suggested-and-garbage": "text that is no card's name, or the name of an extra",
  "toddler-garble": "a name with many letters wrong, missing or swapped across its words",
} as const;

type Groups = Readonly<Record<string, string>>;

interface Suite {
  file: string;
  groups: Groups;
}

const SUITES = {
  golden: { file: "suggest-golden.json", groups: GROUPS },
  adversarial: { file: "suggest-adversarial.json", groups: ADVERSARIAL_GROUPS },
} satisfies Record<string, Suite>;

export type SuiteName = keyof typeof SUITES;

const SUITE_NAMES = Object.keys(SUITES) as SuiteName[];

function entrySchema(groups: Groups) {
  const shared = {
    text: z.string().min(1),
    group: z.enum(Object.keys(groups) as [string, ...string[]]),
    heldOut: z.literal(true).optional(),
  };
  return z.discriminatedUnion("mode", [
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
        name: z.string().min(1).nullable(),
        acceptableNames: z.array(z.string().min(1)).min(2).optional(),
        confident: z.union([z.boolean(), z.literal("either")]),
        neverSuggested: z.array(z.string().min(1)).min(1).optional(),
      })
      .refine((entry) => entry.name !== null || entry.confident === false, {
        message: "an entry meaning no one card can't be confident",
      })
      .refine(
        ({ name, acceptableNames }) =>
          acceptableNames === undefined || (name !== null && acceptableNames.includes(name)),
        { message: "an entry's acceptable names include its name" },
      ),
  ]);
}

export type EvalEntry = z.infer<ReturnType<typeof entrySchema>>;

export function readList(suite: SuiteName, value: unknown): EvalEntry[] {
  return z.array(entrySchema(SUITES[suite].groups)).parse(value);
}

export async function loadList(suite: SuiteName): Promise<EvalEntry[]> {
  const list = new URL(`../../test/fixtures/${SUITES[suite].file}`, import.meta.url);
  return readList(suite, JSON.parse(await readFile(list, "utf8")));
}

export const loadGoldenList = () => loadList("golden");

export type Suggest = (text: string) => Promise<SuggestResponse>;

interface Outcome {
  entry: EvalEntry;
  rank: number | null;
  empty: boolean;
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

interface Score {
  value: number | null;
  of: number;
}

export interface Scores extends Record<ScoreName, Score> {
  entries: number;
  emptyOnNamed: number;
}

export interface Report<G extends string> {
  all: Scores;
  tuning: Scores;
  heldOut: Scores;
  byGroup: Record<G, Scores>;
}

const FULL_MARKS = 1;

const COMPOSITE_WEIGHTS = {
  top1: 0.4,
  meanReciprocalRank: 0.2,
  recallAt5: 0.15,
  confidentCoverage: 0.15,
  confidentPrecision: 0.1,
} satisfies Partial<Record<ScoreName, number>>;

export function compositeScore(scores: Scores): number {
  return (Object.keys(COMPOSITE_WEIGHTS) as (keyof typeof COMPOSITE_WEIGHTS)[]).reduce(
    (sum, score) => sum + COMPOSITE_WEIGHTS[score] * (scores[score].value ?? FULL_MARKS),
    0,
  );
}

function rightNames(entry: EvalEntry): string[] {
  if (entry.mode === "syntax" || entry.name === null) return [];
  return entry.acceptableNames ?? [entry.name];
}

function neverSuggested(entry: EvalEntry): string[] {
  return entry.mode === "name" ? (entry.neverSuggested ?? []) : [];
}

function outcomeOf(entry: EvalEntry, answer: SuggestResponse): Outcome {
  const names = answer.mode === "name" ? answer.names.map(({ name }) => name) : [];
  const right = rightNames(entry);
  const index = names.findIndex((name) => right.includes(name));
  return {
    entry,
    rank: index === -1 ? null : index + 1,
    empty: names.length === 0,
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
  return {
    entries: outcomes.length,
    emptyOnNamed: outcomes.filter((outcome) => namesACard(outcome) && outcome.empty).length,
    ...(Object.fromEntries(scores) as Record<ScoreName, Score>),
  };
}

export async function scoreSuggest<G extends string>(
  entries: readonly EvalEntry[],
  suggest: Suggest,
  groups: Readonly<Record<G, string>>,
  concurrency = 1,
): Promise<Report<G>> {
  const outcomes = await mapConcurrent(entries, concurrency, async (entry) =>
    outcomeOf(entry, await suggest(entry.text)),
  );
  const tuning = outcomes.filter(({ entry }) => !entry.heldOut);
  const byGroup = (Object.keys(groups) as G[]).map((group): [G, Scores] => [
    group,
    scoresOf(tuning.filter(({ entry }) => entry.group === group)),
  ]);
  return {
    all: scoresOf(outcomes),
    tuning: scoresOf(tuning),
    heldOut: scoresOf(outcomes.filter(({ entry }) => entry.heldOut)),
    byGroup: Object.fromEntries(byGroup) as Record<G, Scores>,
  };
}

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
  { label: "empty", cell: ({ emptyOnNamed }) => String(emptyOnNamed) },
  { label: "composite", cell: (scores) => compositeScore(scores).toFixed(4) },
];

function formatReport<G extends string>(
  report: Report<G>,
  groups: Readonly<Record<G, string>>,
): string[] {
  const names = Object.keys(groups) as G[];
  const labelWidth = Math.max(...names.map((group) => group.length)) + 2;
  const row = (label: string, scores: Scores) =>
    label.padEnd(labelWidth) +
    COLUMNS.map((column) => column.cell(scores).padStart(CELL_WIDTH)).join("");
  return [
    " ".repeat(labelWidth) + COLUMNS.map(({ label }) => label.padStart(CELL_WIDTH)).join(""),
    row("tuning", report.tuning),
    row("held out", report.heldOut),
    row("all entries", report.all),
    "",
    "Tuning entries by group:",
    ...names.map((group) => row(`  ${group}`, report.byGroup[group])),
  ];
}

interface NameProblem {
  text: string;
  problem: string;
}

// A reversible card's printing names the card on both sides, as Sol Ring // Sol Ring.
const facesOnce = (name: string) => [...new Set(name.split(" // "))].join(" // ");

async function searchShowsCardNamed(db: Db, name: string): Promise<boolean> {
  // Search syntax has no escape, so a name with a double quote in it goes in single ones.
  const quote = /["“”]/.test(name) ? "'" : '"';
  const text = `!${quote}${name}${quote} include:unstocked`;
  const result = await search(db, { text });
  if (!result.ok) throw new Error(`${text} was refused: ${result.message}`);
  return result.cards.some((card) => facesOnce(card.name) === name);
}

async function printingNamed(db: Db, name: string): Promise<boolean> {
  const named = sql`SELECT count(*) AS n FROM ${cardPrinting} WHERE ${cardPrinting.name} = ${name}`;
  return (await count(db, named)) > 0;
}

export async function checkNames(
  db: Db,
  entries: readonly EvalEntry[],
  concurrency = 1,
): Promise<NameProblem[]> {
  const perEntry = await mapConcurrent(entries, concurrency, async (entry) => {
    const { text } = entry;
    const problems: NameProblem[] = [];
    for (const name of rightNames(entry)) {
      if (!(await searchShowsCardNamed(db, name))) {
        problems.push({ text, problem: `search shows no card named ${name}` });
      }
    }
    for (const name of neverSuggested(entry)) {
      if (await searchShowsCardNamed(db, name)) {
        problems.push({ text, problem: `search shows a card named ${name}, never to suggest` });
      } else if (!(await printingNamed(db, name))) {
        problems.push({ text, problem: `no printing is named ${name}` });
      }
    }
    return problems;
  });
  return perEntry.flat();
}

const TEST_CARDS = new URL("../../test/fixtures/suggest-cards.jsonl", import.meta.url);
const TEST_SETS = new URL("../../test/fixtures/suggest-sets.jsonl", import.meta.url);

const KEPT_FIELDS = [
  "id",
  "oracle_id",
  "layout",
  "name",
  "set",
  "set_id",
  "collector_number",
  "lang",
  "released_at",
  "rarity",
  "edhrec_rank",
  "finishes",
  "games",
  "border_color",
  "security_stamp",
  "frame",
  "promo",
  "promo_types",
  "digital",
  "content_warning",
  "colors",
  "color_identity",
  "cmc",
  "mana_cost",
  "type_line",
  "oracle_text",
  "keywords",
  "flavor_name",
  "printed_name",
  "game_changer",
];
const KEPT_FACE_FIELDS = [
  "name",
  "flavor_name",
  "oracle_id",
  "layout",
  "colors",
  "cmc",
  "mana_cost",
  "type_line",
  "oracle_text",
];
const KEPT_FORMATS = ["commander", "vintage"];
const KEPT_SET_FIELDS = [
  "id",
  "code",
  "name",
  "set_type",
  "released_at",
  "block_code",
  "block",
  "parent_set_code",
  "tcgplayer_id",
  "icon_svg_uri",
  "digital",
];

function kept(object: Record<string, unknown>, fields: readonly string[]) {
  return Object.fromEntries(fields.filter((field) => field in object).map((f) => [f, object[f]]));
}

function testCard(data: Record<string, unknown>): string {
  const faces = data.card_faces as Record<string, unknown>[] | undefined;
  const legalities = data.legalities as Record<string, string>;
  return JSON.stringify({
    ...kept(data, KEPT_FIELDS),
    legalities: kept(legalities, KEPT_FORMATS),
    ...(faces ? { card_faces: faces.map((face) => kept(face, KEPT_FACE_FIELDS)) } : {}),
  });
}

function textList(values: readonly string[]) {
  return sql`SELECT jsonb_array_elements_text(${JSON.stringify(values)}::text::jsonb)`;
}

async function writeCards(db: Db, entries: readonly EvalEntry[], concurrency = 1) {
  const readLists = await mapConcurrent(entries, concurrency, (entry) =>
    cardsAnswerReads(db, entry.text),
  );
  const answered = new Set<string>();
  for (const keys of readLists) {
    for (const key of keys) answered.add(key);
  }
  const keys = textList([...answered]);
  const names = textList(entries.flatMap(rightNames));
  const never = textList(entries.flatMap(neverSuggested));
  const faces = sql`SELECT ${cardName.face} FROM ${cardName} WHERE ${cardName.cardKey}::text IN (${keys})`;
  const cards = sql`SELECT ${cardName.cardKey} FROM ${cardName}
    WHERE ${cardName.cardKey}::text IN (${keys}) OR ${cardName.face} IN (${faces})
      OR ${cardName.name} IN (${names})`;
  const shown = sql`${isShown} AND NOT ${extraPrinting} AND ${cardKey} IN (${cards})`;
  const repeatsName = sql`${cardPrinting.name} ~ '^(.+) // \\1$'`;
  const id = cardPrinting.scryfallId;
  const printings = await rows<{ data: Record<string, unknown> }>(
    db,
    sql`(SELECT DISTINCT ON (${cardKey}) ${cardPrinting.data} AS data FROM ${cardPrinting}
      WHERE ${shown} ORDER BY ${cardKey}, ${cardPrinting.edhrecRank} NULLS LAST, ${id})
    UNION ALL
    (SELECT DISTINCT ON (${cardKey}) ${cardPrinting.data} FROM ${cardPrinting}
      WHERE ${shown} AND ${repeatsName} ORDER BY ${cardKey}, ${id})
    UNION ALL
    (SELECT DISTINCT ON (${cardPrinting.name}) ${cardPrinting.data} FROM ${cardPrinting}
      WHERE ${cardPrinting.name} IN (${never}) ORDER BY ${cardPrinting.name}, ${id})`,
  );
  const byId = new Map(printings.map(({ data }) => [data.id, data]));
  const lines = [...byId.values()].map(testCard).sort();
  const setIds = textList([...new Set([...byId.values()].map((data) => String(data.set_id)))]);
  const sets = await rows<{ data: Record<string, unknown> }>(
    db,
    sql`SELECT ${cardSet.data} AS data FROM ${cardSet} WHERE ${cardSet.scryfallId}::text IN (${setIds})
      ORDER BY ${cardSet.code}, ${cardSet.scryfallId}`,
  );
  await writeFile(TEST_CARDS, `${lines.join("\n")}\n`);
  const setLines = sets.map(({ data }) => JSON.stringify(kept(data, KEPT_SET_FIELDS)));
  await writeFile(TEST_SETS, `${setLines.join("\n")}\n`);
  return { printings: lines.length, sets: sets.length };
}

async function printNameProblems(
  db: Db,
  entries: readonly EvalEntry[],
  concurrency = 1,
): Promise<number> {
  const problems = await checkNames(db, entries, concurrency);
  for (const { text, problem } of problems) console.log(`${JSON.stringify(text)}: ${problem}`);
  const checked = entries.flatMap((entry) => [...rightNames(entry), ...neverSuggested(entry)]);
  console.log(`${checked.length} names checked, ${problems.length} problems`);
  return problems.length;
}

function readSuites(suite: string, writeCards: boolean): SuiteName[] {
  if (writeCards && suite !== "golden") {
    throw new TypeError(
      "--write-cards writes the golden list's test cards; it takes no other --suite",
    );
  }
  if (suite === "all") return SUITE_NAMES;
  const named = SUITE_NAMES.find((name) => name === suite);
  if (named) return [named];
  throw new TypeError(`--suite takes golden, adversarial or all, not ${suite}`);
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      suite: { type: "string", default: "golden" },
      "check-names": { type: "boolean", default: false },
      "write-cards": { type: "boolean", default: false },
      concurrency: { type: "string" },
    },
  });
  const defaultConcurrency = process.env.LCB_SEARCH_SOCKET ? 4 : 8;
  let concurrency = readConcurrency(values.concurrency, defaultConcurrency);
  const suites = readSuites(values.suite, values["write-cards"]);
  if (process.env.DATABASE_POOL_MAX === undefined) {
    process.env.DATABASE_POOL_MAX = String(concurrency);
  } else {
    concurrency = Math.min(concurrency, getDatabasePoolMax());
  }
  const db = getDb();
  try {
    let problems = 0;
    for (const [place, suite] of suites.entries()) {
      if (place > 0) console.log("");
      const { file, groups }: Suite = SUITES[suite];
      const entries = await loadList(suite);
      const heldOut = entries.filter((entry) => entry.heldOut).length;
      console.log(`${entries.length} entries, ${heldOut} held out (test/fixtures/${file})`);
      if (values["write-cards"]) {
        const written = await writeCards(db, entries, concurrency);
        console.log(`${written.printings} printings and ${written.sets} sets written`);
      } else if (values["check-names"]) {
        problems += await printNameProblems(db, entries, concurrency);
      } else {
        const report = await scoreSuggest(
          entries,
          (text) => suggest(db, text),
          groups,
          concurrency,
        );
        console.log(formatReport(report, groups).join("\n"));
      }
    }
    return problems === 0 ? 0 : 1;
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
