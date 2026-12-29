import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
} from "./search-daemon-fixture";
import { importSnapshot, suggestSetLines } from "./search-fixtures";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";

// Text, patterns and numbers that the search daemon works out for itself, and must read as
// Postgres does. PostgreSQL's docs, "Regular Expression Details", say what each pattern means.
// LCB_PROOFS=full compares millions more (searchd/src/against_postgres.rs).

const RULES_TEXTS = {
  "All then a line": "Pay it all.\nStop.",
  "All then dots": "Pay it all...",
  "Backspace after a": "a\bz",
  "Braces as typed": "{,2}",
  "Capital É": "SÉANCE",
  "Capital İ": "Has flyİng",
  Digits: "123",
  "Discard after draw": "Draw a card.\nThen discard a card.",
  "Double draw": "Draw then draw again.",
  "Escaped meta": "Gain ^power and cost$.",
  "Green then aa": "{G}{G}aa",
  "Half a life": "Gain 3½ life",
  "Hyphen minus": "Target creature gets -1/-1 until end of turn.",
  "Hyphen then z": "-z",
  Letters: "abc",
  "Letters a and x": "ax",
  "Line after a": "a\nb",
  "Only b": "b",
  "Only vigilance": "Vigilance",
  "Red after two": "Add {R}{R} or {R}",
  "Self enters": "This creature enters tapped.",
  "Sword bearer": "Equip a sword",
  "Three green": "Add {G}{G}2",
  "Three red": "Add {R}{R}{R}",
  "Twice then 2": "aa2",
  "Unicode minus": "Target creature gets −1/−1 until end of turn.",
  Withdrawn: "Card is withdrawn.",
};

// Multi-face card to verify indexedRulesText space-joined face boundaries never cause
// false positives across faces or false negatives at face start/end anchors.
const MULTI_FACE = {
  "Split Boundary": ["First strike", "Deathtouch"] as const,
};

// No card has a stat like these yet. A double can hold a half, the only fraction on a real
// card, but not a tenth.
const STATS = { "Tenth of a power": ["0.1", "1"], "Fifth of a power": ["0.2", "1"] };

type Name = keyof typeof RULES_TEXTS | keyof typeof MULTI_FACE | keyof typeof STATS;

const LAWS: [law: string, text: string, finds: Name[]][] = [
  [
    String.raw`reads \S in brackets as any character but a space`,
    String.raw`o:/draw[\s\S]*discard/`,
    ["Discard after draw"],
  ],
  [
    String.raw`reads \W in brackets as any character but a letter, a digit or _`,
    String.raw`o:/^[\W]z/`,
    ["Hyphen then z"],
  ],
  [
    String.raw`reads \D in brackets as any character but a digit`,
    String.raw`o:/^[\D]{2}c/`,
    ["Letters"],
  ],
  [
    "reads a number past the groups opened as an octal character",
    String.raw`o:/(a)\10/`,
    ["Backspace after a"],
  ],
  [
    "never reads such a number as a shorter one and a digit",
    String.raw`o:/^(\w)\12/`,
    ["Line after a"],
  ],
  [
    "reads a two-digit number with no groups opened as an octal character",
    String.raw`o:/a\12b/`,
    ["Line after a"],
  ],
  [
    "reads such a number after a repeated letter late in the alphabet",
    String.raw`o:/([a-z])\1(\W)\12/`,
    ["All then a line"],
  ],
  ["reads { before a comma as typed", "o:/draw.{,10}card/", []],
  ["lets a pattern start with { and a comma", "o:/{,2}/", ["Braces as typed"]],
  ["repeats a group that holds only a lookaround", "o:/(?:(?=a)){2}abc/", ["Letters"]],
  ["repeats what comes before a comment", "o:/^ab(?#note)*c/", ["Letters"]],
  ["reads a comment nothing closes to the end of the pattern", "o:/abc(?#note/", ["Letters"]],
  ["reads a character by its name in brackets", "o:/^[[.hyphen.]]z/", ["Hyphen then z"]],
  [String.raw`reads every digit after \x`, String.raw`o:/^\x0000000061x/`, ["Letters a and x"]],
  [
    "never matches a back-reference to a group that took no part",
    String.raw`o:/^(?:(a)|b\1?)$/`,
    ["Line after a"],
  ],
  ["counts ½ as punctuation", "o:/3[[:punct:]]/", ["Half a life"]],
  ["finds a mana symbol twice and then a digit", String.raw`o:/\smr2/`, ["Three green"]],
  [String.raw`finds a mana symbol three times with \smr\1`, String.raw`o:/\smr\1/`, ["Three red"]],
  [
    String.raw`finds the symbol of a \smr again later on`,
    String.raw`o:/\smr.*\1/`,
    ["Red after two", "Three red"],
  ],
  [
    String.raw`keeps a number on the group the player gave it after \smr`,
    String.raw`o:/\smr(\w)\1/`,
    ["Green then aa"],
  ],
  [
    "numbers no group in a comment or a lookaround",
    String.raw`o:/(?#()(?=({))\smr(\w)\1/`,
    ["Green then aa"],
  ],
  // Capitals fold one letter at a time, as a quoted phrase's do (LCB-159).
  ["reads a typed İ as an i", "t:İnstant half", ["Half a life"]],
  ["finds an İ on a card with a typed i", "o:flying", ["Capital İ"]],
  ["finds an İ on a card with a typed phrase", 'o:"has flying"', ["Capital İ"]],
  ["finds an É on a card with a typed é", "o:séance", ["Capital É"]],
  ["doesn't read a typed ſ as an s", "o:ſword", []],
  ["doesn't read a typed ſ as an s in a pattern", "o:/ſword/", []],
  ["finds a power of 0.1 with pow=0.1", "pow=0.1", ["Tenth of a power"]],
  ["finds a power of 0.1 with pow<=0.1", "pow<=0.1", ["Tenth of a power"]],
  ["finds none below 0.1 with pow<0.1", "pow<0.1", []],
  ["finds what's above 0.1 with pow>0.1", "pow>0.1", ["Fifth of a power"]],
  ["finds a total of 1.1 with powtou=1.1", "powtou=1.1", ["Tenth of a power"]],
  // Tricky o:/regex/ cases exercising rulesRegexPrefilter soundness against the daemon.
  ["matches case-insensitively with a trigram", "o:/DRAW A CARD/", ["Discard after draw"]],
  ["keeps positive lookahead semantics", "o:/draw(?= a card)/", ["Discard after draw"]],
  ["keeps negative lookahead semantics", "o:/draw(?! a card)/", ["Double draw", "Withdrawn"]],
  ["keeps back-reference with a trigram", String.raw`o:/(draw).*\1/`, ["Double draw"]],
  [
    "respects word boundaries \\b at start, middle and end",
    String.raw`o:/\bdraw\b/`,
    ["Discard after draw", "Double draw"],
  ],
  [
    "finds a word's other forms with a branch after the whole word",
    String.raw`o:/\bdraw\b|draw/`,
    ["Discard after draw", "Double draw", "Withdrawn"],
  ],
  [
    "respects Postgres \\m and \\M word boundaries",
    String.raw`o:/\mdraw\M/`,
    ["Discard after draw", "Double draw"],
  ],
  ["matches escaped dot and braces", String.raw`o:/draw a card\./`, ["Discard after draw"]],
  ["matches escaped mana braces", String.raw`o:/\{G\}\{G\}/`, ["Green then aa", "Three green"]],
  ["matches escaped literal ^ and $", String.raw`o:/\^power and cost\$/`, ["Escaped meta"]],
  [
    "matches both ASCII hyphen and Unicode minus with a trigram",
    String.raw`o:/-1\/-1 until/`,
    ["Hyphen minus", "Unicode minus"],
  ],
  [
    "matches \\smm shorthand across ASCII hyphen and Unicode minus",
    String.raw`o:/\smm until/`,
    ["Hyphen minus", "Unicode minus"],
  ],
  [
    "keeps optional group and quantifier branches sound",
    "o:/(draw )?then (discard|draw)/",
    ["Discard after draw", "Double draw"],
  ],
  [
    "keeps top-level alternation with a short branch sound",
    "o:/^only|draw a card/",
    ["Discard after draw"],
  ],
  ["keeps empty alternation branch sound (matches every card)", "o:/|draw/ half", ["Half a life"]],
  [
    "anchors ^ and $ match a single-face card despite space-joined indexedRulesText",
    "o:/^vigilance$/",
    ["Only vigilance"],
  ],
  ["anchors ^ and $ match each face of a multi-face card", "o:/^deathtouch$/", ["Split Boundary"]],
  ["anchor $ matches the front face of a multi-face card", "o:/first strike$/", ["Split Boundary"]],
  ["never matches across the face separator in indexedRulesText", "o:/strike deathtouch/", []],
  ["skips indexedRulesText when pattern holds ~", "o:/~ enters/", ["Self enters"]],
  [
    "negated -o:/regex/ excludes matching cards",
    "-o:/draw.*card/ (discard or double)",
    ["Double draw"],
  ],
  ["matches Unicode in regex with trigram", "o:/s[eé]ance/", ["Capital É"]],
];

// What a group holds in these depends on how Postgres happens to split the text. The daemon
// ignores such a pattern, and says so, rather than finding other cards.
const REFUSED = [
  String.raw`o:/((a|ab)(c|bcd))\2/`,
  String.raw`o:/(\w+\s?)+\1/`,
  String.raw`o:/(?:(a)|b\1)+/`,
];

const gate = daemonTestGate("test/search-daemon-patterns.test.ts");

const ENGINES = ["Postgres", "the daemon"] as const;
type Found = { names: string[]; warnings: string[] } | { problem: string };
const found = new Map<string, Found>();

let database: TestDatabase;

async function finds(socket: string, text: string): Promise<Found> {
  vi.stubEnv("LCB_SEARCH_SOCKET", socket);
  vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
  try {
    const result = await search(database.db, { text, includeUnstocked: true, pageSize: 60 });
    if (!result.ok) return { problem: result.refusal };
    return {
      names: result.cards.map((card) => card.name),
      warnings: result.warnings.map((warning) => warning.reason),
    };
  } catch (error) {
    return { problem: String((error as Error).cause) };
  } finally {
    vi.unstubAllEnvs();
  }
}

const withRefused = (pattern: string) => `half ${pattern}`;

// Every search runs here, so a test below can only fail on what a search found.
beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  if (gate.skip) return;
  const card = (n: number, name: string, rest: object) =>
    syntheticPrinting(n, { name, oracle_id: syntheticId(1_000 + n), oracle_text: "", ...rest });
  await importSnapshot(database, {
    sets: suggestSetLines,
    printings: [
      ...Object.entries(RULES_TEXTS).map(([name, oracle_text], k) =>
        card(k + 1, name, { oracle_text }),
      ),
      ...Object.entries(MULTI_FACE).map(([name, [front, back]], k) =>
        card(50 + k, name, {
          layout: "split",
          oracle_text: undefined,
          card_faces: [
            { name: `${name} A`, type_line: "Instant", oracle_text: front },
            { name: `${name} B`, type_line: "Instant", oracle_text: back },
          ],
        }),
      ),
      ...Object.entries(STATS).map(([name, [power, toughness]], k) =>
        card(100 + k, name, { type_line: "Creature — Elf", power, toughness }),
      ),
    ],
  });
  const daemon = await startSearchDaemon(gate.requireBinary(), "lcb-daemon-patterns-");
  try {
    await verified(database, daemon.checkedGeneration());
    for (const text of [...LAWS.map(([, text]) => text), ...REFUSED.map(withRefused)]) {
      found.set(`Postgres ${text}`, await finds("", text));
      found.set(`the daemon ${text}`, await finds(daemon.socket, text));
    }
  } finally {
    await daemon.stop();
  }
});

afterAll(() => closeDaemonDatabase(database));

describe.skipIf(gate.skip).each(ENGINES)("%s", (engine) => {
  it.each(LAWS)("%s", (_, text, names) => {
    expect(found.get(`${engine} ${text}`)).toEqual({ names, warnings: [] });
  });
});

describe.skipIf(gate.skip)("a back-reference whose group could hold either of two texts", () => {
  it.each(REFUSED)("is ignored by the daemon with a warning: %s", (pattern) => {
    const text = withRefused(pattern);
    expect(found.get(`Postgres ${text}`)).toMatchObject({ warnings: [] });
    expect(found.get(`the daemon ${text}`)).toEqual({
      names: ["Half a life"],
      warnings: ["invalid pattern: regular expression is too complex"],
    });
  });
});
