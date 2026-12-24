import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
} from "../search-daemon-fixture";
import { importSnapshot, loadPrintings, suggestSetLines } from "../search-fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";

// Searches that find other cards when the search daemon answers than when Postgres does.
// The daemon reads a pattern as PostgreSQL's engine does (regex_engine.rs), so Postgres is
// right about patterns. Each it.fails goes red once its engine is fixed.

// A card by name, with its rules text.
const RULES_TEXTS = {
  "Backspace after a": "a\bz",
  "Braces as typed": "{,2}",
  Digits: "123",
  "Discard after draw": "Draw a card.\nThen discard a card.",
  "Half a life": "Gain 3½ life",
  "Hyphen then z": "-z",
  Letters: "abc",
  "Letters a and x": "ax",
  "Line after a": "a\nb",
  "Only b": "b",
  "Sword bearer": "Equip a sword",
  "Three green": "Add {G}{G}2",
};

// Cards by name, with their collector numbers.
const NUMBERED = { "Number 3": "3", "Number 12": "12", "Number A": "A" };

// A card no set has yet. A double can hold a half, the only fraction a real card has, but
// not a tenth.
const TENTH = "Tenth of a power";

type Name = keyof typeof RULES_TEXTS | keyof typeof NUMBERED | typeof TENTH;
type Engine = "Postgres" | "the daemon";

interface Law {
  law: string;
  text: string;
  finds: Name[];
  wrong: Engine;
}

const patternLaws: Omit<Law, "wrong">[] = [
  {
    law: String.raw`reads \S in brackets as any character but a space`,
    text: String.raw`o:/draw[\s\S]*discard/`,
    finds: ["Discard after draw"],
  },
  {
    law: String.raw`reads \W in brackets as any character but a letter, a digit or _`,
    text: String.raw`o:/^[\W]z/`,
    finds: ["Hyphen then z"],
  },
  {
    law: String.raw`reads \D in brackets as any character but a digit`,
    text: String.raw`o:/^[\D]{2}c/`,
    finds: ["Letters"],
  },
  {
    law: "reads a number past the groups opened as an octal character",
    text: String.raw`o:/(a)\10/`,
    finds: ["Backspace after a"],
  },
  {
    law: "reads a two-digit number with no groups opened as an octal character",
    text: String.raw`o:/a\12b/`,
    finds: ["Line after a"],
  },
  {
    law: "reads { before a comma as typed",
    text: "o:/draw.{,10}card/",
    finds: [],
  },
  {
    law: "lets a pattern start with { and a comma",
    text: "o:/{,2}/",
    finds: ["Braces as typed"],
  },
  {
    law: "repeats a group that holds only a lookaround",
    text: "o:/(?:(?=a)){2}abc/",
    finds: ["Letters"],
  },
  {
    law: "repeats what comes before a comment",
    text: "o:/^ab(?#note)*c/",
    finds: ["Letters"],
  },
  {
    law: "reads a comment nothing closes to the end of the pattern",
    text: "o:/abc(?#note/",
    finds: ["Letters"],
  },
  {
    law: "reads a character by its name in brackets",
    text: "o:/^[[.hyphen.]]z/",
    finds: ["Hyphen then z"],
  },
  {
    law: String.raw`reads every digit after \x`,
    text: String.raw`o:/^\x0000000061x/`,
    finds: ["Letters a and x"],
  },
  {
    law: "never matches a back-reference to a group that took no part",
    text: String.raw`o:/^(?:(a)|b\1?)$/`,
    finds: ["Line after a"],
  },
  {
    law: "counts ½ as punctuation",
    text: "o:/3[[:punct:]]/",
    finds: ["Half a life"],
  },
];

const LAWS: Law[] = [
  ...patternLaws.map((law) => ({ ...law, wrong: "the daemon" as const })),
  // Capitals fold one letter at a time, as a quoted phrase's do (LCB-159).
  {
    law: "reads a typed İ as an i",
    text: "t:İnstant half",
    finds: ["Half a life"],
    wrong: "the daemon",
  },
  {
    law: "doesn't read a typed ſ as an s",
    text: "o:ſword",
    finds: [],
    wrong: "the daemon",
  },
  // The snapshot holds a stat as a double, and compares it with the number typed exactly.
  ...["pow=0.1", "pow<=0.1", "powtou=1.1"].map((text) => ({
    law: `finds a power of 0.1 with ${text}`,
    text,
    finds: [TENTH] as Name[],
    wrong: "the daemon" as const,
  })),
  // \smr becomes a group and a back-reference (src/lib/search/patterns.ts), which Postgres
  // reads as one longer number when a digit follows.
  {
    law: "finds a mana symbol twice and then a digit",
    text: String.raw`o:/\smr2/`,
    finds: ["Three green"],
    wrong: "Postgres",
  },
  // Every key of these orders turns round with the direction (#142, #164). Postgres keeps a
  // collector number with no digit last both ways (NULLS in src/db/search/order.ts).
  ...["set", "released"].map((order) => ({
    law: `reverses order:${order} for a collector number with no digit too`,
    text: `number order:${order} direction:desc`,
    finds: ["Number A", "Number 12", "Number 3"] as Name[],
    wrong: "Postgres" as const,
  })),
];

const gate = daemonTestGate("test/counterexamples/daemon-query.test.ts");

type Found = { names: string[]; warnings: string[] } | { problem: string };
const found: Record<Engine, Map<string, Found>> = {
  Postgres: new Map(),
  "the daemon": new Map(),
};
const CONTROLS = ["o:/^a.?b/", "number order:set direction:asc"];
const LONG_NUMBER_SEARCHES = ["cn:2147483648", "new:art"];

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

// Every search runs here, so a test below can only fail on what a search found.
beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  if (!gate.skip) {
    const card = (n: number, name: string, rest: object) =>
      syntheticPrinting(n, { name, oracle_id: syntheticId(1_000 + n), oracle_text: "", ...rest });
    await importSnapshot(database, {
      sets: suggestSetLines,
      printings: [
        ...Object.entries(RULES_TEXTS).map(([name, oracle_text], k) =>
          card(k + 1, name, { oracle_text }),
        ),
        ...Object.entries(NUMBERED).map(([name, collector_number], k) =>
          card(100 + k, name, { collector_number }),
        ),
        card(200, TENTH, { type_line: "Creature — Elf", power: "0.1", toughness: "1" }),
      ],
    });
    const daemon = await startSearchDaemon(gate.requireBinary(), "lcb-counterexamples-");
    try {
      await verified(database, daemon.checkedGeneration());
      for (const text of [...CONTROLS, ...LAWS.map((law) => law.text)]) {
        found.Postgres.set(text, await finds("", text));
        found["the daemon"].set(text, await finds(daemon.socket, text));
      }
    } finally {
      await daemon.stop();
    }
  }
  await resetScryfall(database);
  await loadPrintings(database, [
    syntheticPrinting(1, { name: "Long Number", collector_number: "2147483648" }),
  ]);
  for (const text of LONG_NUMBER_SEARCHES) found.Postgres.set(text, await finds("", text));
});

afterAll(() => closeDaemonDatabase(database));

describe.skipIf(gate.skip).each(["Postgres", "the daemon"] as const)("%s", (engine) => {
  const isRight = ({ text, finds }: Law) =>
    expect(found[engine].get(text)).toEqual({ names: finds, warnings: [] });

  it("reads a plain pattern and order", () => {
    const [pattern, order] = CONTROLS.map((text) => found[engine].get(text));
    expect(pattern).toEqual({ names: ["Letters"], warnings: [] });
    expect(order).toEqual({ names: Object.keys(NUMBERED), warnings: [] });
  });

  it.each(LAWS.filter((law) => law.wrong !== engine))("$law", isRight);
  it.fails.each(LAWS.filter((law) => law.wrong === engine))("$law", isRight);
});

// The new: words read the first digits of a collector number as an int4 (firstWith in
// src/db/search/printing-words.ts), though the number is free text.
describe("a printing whose collector number starts with more digits than an int4 holds", () => {
  const isFound = (text: string) =>
    expect(found.Postgres.get(text)).toEqual({ names: ["Long Number"], warnings: [] });

  it("is found by its number", () => isFound("cn:2147483648"));
  it.fails("doesn't stop a search for new art", () => isFound("new:art"));
});
