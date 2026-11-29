// Scores card-name autocomplete, suggest (src/db/search/suggest.ts), on the database
// DATABASE_URL names, with the golden list, test/fixtures/suggest-golden.json: typed
// texts, each with the card a player means by it, or none.
//
//   npm run eval:suggest                    the scores
//   npm run eval:suggest -- --check-names   the list's names, on the card database
//   npm run eval:suggest -- --write-cards   the test cards, from the card database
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
// scores as that card. The scores mean something only on the full card database, such
// as verify-localcardboard's copy, or on the test cards.
//
// --check-names runs each entry's card as !"<name>" include:unstocked, and reports it
// unless search shows a card of exactly that name; and reports each name never to
// suggest that search shows a card by, or that no printing has. Run it on the full card
// database after changing the list's names. It exits with 1 on a problem.
//
// --write-cards writes the test cards test/suggest-eval.test.ts scores suggest on, from
// the full card database: a printing of each card the list's answers depend on (the names
// listed, and the one nearest the text as a whole; cardsAnswerReads), of each card
// sharing a face's name with one, and of each entry's card; a reversible printing
// repeating a card's name, where its card has one; a printing of each name never to
// suggest; and the sets of them all. On them suggest gives each entry the answer it gives
// on the full database, as every card it depends on is there, so run it after changing the
// list or how suggest ranks names, then check the scores are the same on both.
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

// The test cards' files: a Scryfall card line a printing, and a set line a set.
const TEST_CARDS = new URL("../../test/fixtures/suggest-cards.jsonl", import.meta.url);
const TEST_SETS = new URL("../../test/fixtures/suggest-sets.jsonl", import.meta.url);

// Of a stored printing, what the import's shape check needs and card_name reads: the
// pictures, links, artists and the other formats' legalities go.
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
];
const KEPT_FACE_FIELDS = [
  "name",
  "oracle_id",
  "layout",
  "colors",
  "cmc",
  "mana_cost",
  "type_line",
  "oracle_text",
];
const KEPT_FORMATS = ["commander", "vintage"];
// Of a stored set, what the import's shape check needs and the extras rule reads.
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

// A list of texts, for IN (…).
function textList(values: readonly string[]) {
  return sql`SELECT jsonb_array_elements_text(${JSON.stringify(values)}::text::jsonb)`;
}

async function writeCards(db: Db, entries: readonly GoldenEntry[]) {
  const answered = new Set<string>();
  for (const entry of entries) {
    for (const key of await cardsAnswerReads(db, entry.text)) answered.add(key);
  }
  const keys = textList([...answered]);
  const names = textList(entries.flatMap(({ name }) => (name === null ? [] : [name])));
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
  // A card whose one shown printing is reversible is picked twice.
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

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      "check-names": { type: "boolean", default: false },
      "write-cards": { type: "boolean", default: false },
    },
  });
  const entries = await loadGoldenList();
  const heldOut = entries.filter((entry) => entry.heldOut).length;
  console.log(`${entries.length} entries, ${heldOut} held out (test/fixtures/suggest-golden.json)`);
  const db = getDb();
  try {
    if (values["write-cards"]) {
      const written = await writeCards(db, entries);
      console.log(`${written.printings} printings and ${written.sets} sets written`);
      return 0;
    }
    if (!values["check-names"]) {
      console.log(
        formatReport(await scoreSuggest(entries, (text) => suggest(db, text))).join("\n"),
      );
      return 0;
    }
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
