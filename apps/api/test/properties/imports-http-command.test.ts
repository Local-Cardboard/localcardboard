// The import commands a person or a timer starts: what they take, what they print where,
// and when search is told.
import { inspect } from "node:util";
import fc from "fast-check";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Command from "@/imports/command";
import { runs } from "./runs";

// Files in a worker share modules, and this one's commands have a stubbed database.
vi.hoisted(() => vi.resetModules());
afterAll(() => vi.resetModules());

const connectForImport = vi.hoisted(() => vi.fn(() => ({})));
vi.mock("@/db/client", () => ({ connectForImport }));
const publishImports = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock("@/db/publish-search", () => ({ publishImports }));

// Each command file calls runImportCommand as it loads. Its steps are kept here, and run
// later with what the stubbed importers answer.
const loaded = vi.hoisted(() => ({
  steps: new Map<string, unknown>(),
  check: undefined as unknown,
  run: undefined as unknown,
}));
vi.mock(import("@/imports/command"), async (load) => ({
  ...(await load()),
  runImportCommand: async (name: string, steps: unknown) => void loaded.steps.set(name, steps),
}));
const check = vi.hoisted(() => async () => loaded.check);
const run = vi.hoisted(() => async () => loaded.run);
vi.mock("@/lib/mtgjson/import", () => ({ checkPrices: check, importPrices: run }));
vi.mock("@/lib/scryfall/import", () => ({ checkScryfall: check, importScryfall: run }));
vi.mock("@/lib/scryfall/rulings", () => ({ checkRulings: check, importRulings: run }));
vi.mock("@/lib/scryfall/tag-import", () => ({ checkTags: check, importTagFiles: run }));

const { printReportLines, printRunReportLine, runImportCommand } =
  await vi.importActual<typeof Command>("@/imports/command");
await import("@/imports/prices");
await import("@/imports/scryfall");
await import("@/imports/rulings");
await import("@/imports/tags");

const argv = process.argv;
const exitCode = process.exitCode;
let out: string[];
let err: string[];
let exits: unknown[];
let events: string[];

function forget() {
  out = [];
  err = [];
  exits = [];
  events = [];
  process.exitCode = undefined;
  connectForImport.mockClear();
  publishImports.mockClear();
}

beforeEach(() => {
  forget();
  publishImports.mockImplementation(async () => void events.push("published"));
  vi.spyOn(console, "log").mockImplementation((line: string) => void out.push(line));
  vi.spyOn(console, "warn").mockImplementation((line: string) => void err.push(line));
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    err.push(line);
    events.push("error");
  });
  vi.spyOn(process, "exit").mockImplementation((code) => {
    exits.push(code);
    return undefined as never;
  });
});
afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  vi.restoreAllMocks();
});

type Steps = Parameters<typeof runImportCommand>[1];
const start = (name: string, steps: unknown, args: string[]) => {
  process.argv = [argv[0]!, "import.ts", ...args];
  return runImportCommand(name, steps as Steps);
};
const succeeded = { status: "succeeded", counts: { peakMemoryMb: 1 } };

// Each kind of import: its steps, and what it should do with a list of arguments, worked
// out from its usage comment. Undefined means the list is refused.
const ran = (what: unknown) => {
  events.push(`ran ${inspect(what)}`);
  return Promise.resolve(succeeded);
};
const print = () => {};
interface Given {
  flags: string[];
  words: string[];
}
const KINDS: { name: string; steps: unknown; takes: (given: Given) => string | undefined }[] = [
  {
    name: "import:nightly",
    steps: {
      check: async () => void events.push("checked"),
      run: (_db: unknown, flags: unknown) => ran(flags),
      print,
    },
    takes: ({ flags, words }) => {
      if (words.length > 0) return undefined;
      if (flags.includes("--check")) return "checked";
      const force = flags.includes("--force");
      return `ran ${inspect({ force, allowMissing: flags.includes("--allow-missing") })}`;
    },
  },
  {
    name: "import:shops",
    steps: {
      defaultFile: "data/shops.json",
      run: (_db: unknown, path: string) => ran(path),
      print,
    },
    takes: ({ flags, words }) =>
      flags.length > 0 || words.length > 1
        ? undefined
        : `ran ${inspect(words.length === 1 ? words[0] : "data/shops.json")}`,
  },
  {
    name: "import:stock",
    steps: { runForShop: (_db: unknown, file: unknown) => ran(file), print },
    takes: ({ flags, words }) =>
      flags.some((flag) => flag !== "--force") || words.length !== 2 || words.includes("")
        ? undefined
        : `ran ${inspect({ shop: words[0], path: words[1], force: flags.length > 0 })}`,
  },
  {
    name: "import:set-symbols",
    steps: { runFromStored: (_db: unknown, flags: unknown) => ran(flags), print },
    takes: ({ flags, words }) =>
      flags.some((flag) => flag !== "--force") || words.length > 0
        ? undefined
        : `ran ${inspect({ force: flags.length > 0 })}`,
  },
];

const REAL_FLAGS = ["--force", "--allow-missing", "--check"];
const WORDS = ["a.json", "./shops ü.json", ""];
const UNKNOWN = ["--nope", "--no-force", "--force=x", "-f"];

// Splits a list the way a command line reads: flags anywhere, words, and after a bare
// "--" only words. Undefined if it holds a flag no import takes.
function readArgs(args: string[]): Given | undefined {
  const end = args.indexOf("--");
  const before = end === -1 ? args : args.slice(0, end);
  if (before.some((arg) => UNKNOWN.includes(arg))) return undefined;
  return {
    flags: before.filter((arg) => REAL_FLAGS.includes(arg)),
    words: [
      ...before.filter((arg) => !REAL_FLAGS.includes(arg)),
      ...(end === -1 ? [] : args.slice(end + 1)),
    ],
  };
}

describe("an import command's arguments", () => {
  // A bad flag once printed a stack trace, and the shop file's import dropped every
  // argument after the first (#188).
  it("are each used, or refused in one line before connecting", async () => {
    const known = [...REAL_FLAGS, ...WORDS, ...UNKNOWN, "--"];
    // Every list of up to two, then longer ones.
    const short = [[], ...known.map((arg) => [arg])].concat(
      known.flatMap((first) => known.map((second) => [first, second])),
    );
    const holds = async (kind: (typeof KINDS)[number], args: string[]) => {
      forget();
      await start(kind.name, kind.steps, args);
      const given = readArgs(args);
      const does = given && kind.takes(given);
      const shown = `${kind.name} ${inspect(args)}`;
      if (does === undefined) {
        expect(err, shown).toEqual([expect.stringMatching(new RegExp(`^${kind.name}: [^\\n]+$`))]);
        expect(exits, shown).toEqual([1]);
        expect(events, shown).toEqual(["error"]);
        expect(connectForImport, shown).not.toHaveBeenCalled();
        return;
      }
      expect(err, shown).toEqual([]);
      expect(exits, shown).toEqual([]);
      expect(events, shown).toEqual(does === "checked" ? [does] : [does, "published"]);
      expect(connectForImport, shown).toHaveBeenCalledTimes(does === "checked" ? 0 : 1);
    };
    for (const kind of KINDS) for (const args of short) await holds(kind, args);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...KINDS),
        fc.array(fc.constantFrom(...known), { minLength: 3, maxLength: 5 }),
        holds,
      ),
      runs(500),
    );
  });
});

describe("search", () => {
  // A finished import once left search on the old data until someone published (#966).
  it("is told once after a command's runs if any was saved, and its failure undoes nothing", async () => {
    const statuses = ["succeeded", "unchanged", "failed"] as const;
    const lists = statuses.flatMap((a) => [
      [a],
      ...statuses.flatMap((b) => [[a, b], ...statuses.map((c) => [a, b, c])]),
    ]);
    const outcome = (status: (typeof statuses)[number]) =>
      status === "failed" ? { status, error: "late", counts: {} } : { ...succeeded, status };
    const publications = {
      "isn't set up": async () => undefined,
      publishes: async () => ({ status: "published", revision: "2" }),
      fails: async () => {
        throw new Error("reload refused");
      },
    };
    const cases = lists.flatMap((list) =>
      [true, false].flatMap((several) =>
        several || list.length === 1
          ? Object.keys(publications).flatMap((publication) =>
              [false, true].map((printFails) => ({ list, several, publication, printFails })),
            )
          : [],
      ),
    );
    for (const { list, several, publication, printFails } of cases) {
      forget();
      publishImports.mockImplementation(() => {
        events.push("published");
        return publications[publication as keyof typeof publications]();
      });
      const steps = {
        check: async () => {},
        run: async () => {
          const outcomes = list.map(outcome);
          events.push("saved");
          return several
            ? outcomes.map((each, i) => ({ name: `file ${i}`, outcome: each }))
            : outcomes[0];
        },
        print: () => {
          if (printFails) throw new Error("symbols not read");
        },
      };
      await start("import:test", steps, []);

      const shown = inspect({ list, several, publication, printFails });
      const saved = list.some((status) => status !== "failed");
      const told = events.filter((event) => event !== "error");
      expect(told, shown).toEqual(saved ? ["saved", "published"] : ["saved"]);
      const bad = list.includes("failed") || printFails;
      expect(exits, shown).toEqual(bad ? [1] : []);
      const unpublished = saved && publication === "fails";
      expect(process.exitCode, shown).toBe(unpublished ? 1 : undefined);
      const says =
        "import:test: database changes committed. Search publication failed: reload refused";
      expect(err.filter((each) => each === says)).toHaveLength(unpublished ? 1 : 0);
      if (saved && publication === "publishes") {
        expect(out).toContain('searchd:publish: {"status":"published","revision":"2"}');
      }
    }
  });
});

const label = fc.oneof(
  fc.constantFrom("odd", "sets", "peak memory", "sets not listed", "symbols of 9"),
  fc.string({ minLength: 1, maxLength: 60 }).filter((text) => text === text.trim()),
);
const value = fc.oneof(
  fc.nat(),
  fc.string({ maxLength: 20 }).map((text) => `=${text}`),
);

describe("a report's values", () => {
  it("start in one column three spaces past the longest label", () => {
    const lines = fc.array(fc.tuple(label, value, fc.nat(3)), { minLength: 1, maxLength: 15 });
    fc.assert(
      fc.property(lines, (given) => {
        forget();
        printReportLines(
          given.map(([name, each, under]) => [
            name,
            each,
            () => Array.from({ length: under }, (_, i) => console.log(`    under ${name} ${i}`)),
          ]),
        );
        const column = 2 + Math.max(...given.map(([name]) => name.length)) + 3;
        const expected = given.flatMap(([name, each, under]) => [
          { name, value: String(each) },
          ...Array.from({ length: under }, (_, i) => `    under ${name} ${i}`),
        ]);
        const read = out.map((printed, i) =>
          typeof expected[i] === "string"
            ? printed
            : { name: printed.slice(2, column).trimEnd(), value: printed.slice(column) },
        );
        expect(read).toEqual(expected);
        expect(out.every((printed) => printed.startsWith("  "))).toBe(true);
      }),
      runs(200),
    );
  });

  it("start in one column in every run's report", () => {
    const short = label.filter((text) => text.length <= "peak memory".length);
    fc.assert(
      fc.property(fc.array(fc.tuple(short, value), { minLength: 1 }), (given) => {
        forget();
        for (const [name, each] of given) printRunReportLine(name, each);
        const column = 2 + "peak memory".length + 1;
        expect(out.map((each) => [each.slice(0, column).trim(), each.slice(column)])).toEqual(
          given.map(([name, each]) => [name, String(each)]),
        );
      }),
      runs(200),
    );
  });
});

const oddRecord = fc.record(
  {
    file: fc.constantFrom("default-cards.jsonl", "cardPrices.csv"),
    line: fc.integer({ min: 1, max: 99_999 }),
    id: fc.uuid(),
    problem: fc.constantFrom("not valid JSON", "released_at: Invalid ISO date", "currency 'EUR'"),
  },
  { requiredKeys: ["file", "line", "problem"] },
);
type Odd = typeof oddRecord extends fc.Arbitrary<infer T> ? T : never;
const odds = fc.oneof(
  { arbitrary: fc.array(oddRecord, { maxLength: 10, size: "max" }), weight: 3 },
  { arbitrary: fc.array(oddRecord, { minLength: 1, maxLength: 1 }), weight: 1 },
);
const shown = ({ file, line, id, problem }: Odd) =>
  `${file} line ${line}${id === undefined ? "" : ` (${id})`}: ${problem}`;

const n = fc.oneof(fc.nat(9), fc.nat(999_999));
const table = fc.record({ added: n, changed: n, markedMissing: n, returned: n });
const fileUri = fc.constant("https://example.com/file.jsonl.gz");
const types = fc.record({ "card-types": n, "land-types": n });

// Each nightly import's --check report and its run's counts, with their odd records.
const REPORTS = {
  "import:prices": {
    check: fc.record({
      date: fc.constant("2026-10-28"),
      version: fc.constant("5.3.0"),
      identifierRows: n,
      withoutScryfallId: n,
      priceRows: n,
      tcgplayerRows: n,
      tcgplayerByFinish: fc.record({ nonfoil: n, foil: n, etched: n }),
      peakMemoryMb: n,
    }),
    counts: fc.record({
      added: n,
      changed: n,
      redated: n,
      keptFromBefore: n,
      notInCatalogue: n,
      finishNotOnPrinting: n,
      readAgain: fc.constantFrom(true, undefined),
    }),
    labels: ["MTGJSON build", "ID rows", "price rows", "TCGplayer rows", "odd records"],
    runLabels: ["read again", "prices", "skipped", "odd"],
  },
  "import:scryfall": {
    check: fc.record({
      fileUri,
      compressedBytes: n,
      lines: n,
      kept: n,
      repeated: n,
      digitalSkipped: n,
      withoutTcgplayerProductId: n,
      sets: n,
      symbols: n,
      types,
      setsNotListed: fc.array(fc.constantFrom("abc", "xyz"), { maxLength: 3 }),
      peakMemoryMb: n,
    }),
    counts: fc.record({
      printings: fc.option(table),
      sets: table,
      symbols: table,
      types,
      keywords: fc.option(n, { nil: undefined }),
      digitalKept: fc.option(n, { nil: undefined }),
      lines: n,
      repeated: n,
      digitalSkipped: n,
    }),
    labels: [
      ...["file", "lines read", "kept", "repeated", "digital-only", "no TCGplayer", "odd records"],
      ...["sets", "symbols", "types", "sets not listed"],
    ],
    runLabels: ["printings", "sets", "symbols", "types", "keywords", "digital"],
  },
  "import:rulings": {
    check: fc.record({ fileUri, compressedBytes: n, rulings: n, peakMemoryMb: n }),
    counts: fc.record({ rulings: n, cards: n, cardsAdded: n, cardsChanged: n, cardsRemoved: n }),
    labels: ["file", "rulings", "odd records"],
    runLabels: ["rulings", "cards", "odd"],
  },
  "import:tags": {
    check: fc.record({ fileUri, compressedBytes: n, tags: n, taggings: n }),
    counts: fc.record({
      tags: n,
      tagsAdded: n,
      tagsChanged: n,
      tagsRemoved: n,
      taggings: n,
      taggingsAdded: n,
      taggingsRemoved: n,
    }),
    labels: ["file", "tags", "taggings", "odd"],
    runLabels: ["tags", "taggings", "odd"],
  },
};
type Name = keyof typeof REPORTS;
const names = Object.keys(REPORTS) as Name[];

// The column each labelled line's value starts in. "sets" also starts "sets not listed".
function valueColumns(lines: string[], labels: string[]): number[] {
  const longestFirst = [...labels, "peak memory"].sort((a, b) => b.length - a.length);
  const labelled = new RegExp(`^ {2,4}(?:${longestFirst.join("|")}) +(?=\\S)`);
  return lines.flatMap((line) => labelled.exec(line)?.[0].length ?? []);
}

describe("a nightly import's odd records", () => {
  // import:prices once sent a check's to stderr, and a run's without "warning:" (#771).
  it("go to stdout under --check, and to stderr as warnings in a run", async () => {
    const report = fc.constantFrom(...names).chain((name) =>
      fc.record({
        name: fc.constant(name),
        checked: fc.boolean(),
        check: REPORTS[name].check as fc.Arbitrary<object>,
        counts: REPORTS[name].counts as fc.Arbitrary<object>,
        odd: odds,
        // The second tag file's.
        more: odds,
      }),
    );
    await fc.assert(
      fc.asyncProperty(report, async ({ name, checked, check, counts, odd, more }) => {
        forget();
        const tags = name === "import:tags";
        const each = (oddRecords: Odd[]) => ({ ...check, oddRecords });
        const outcome = (oddRecords: Odd[]) => ({
          status: "succeeded",
          fileUri: "https://example.com/file.jsonl.gz",
          date: "2026-10-28",
          counts: { ...counts, oddRecords, peakMemoryMb: 1 },
        });
        loaded.check = tags ? { function: each(odd), art: each(more), peakMemoryMb: 1 } : each(odd);
        loaded.run = tags ? { function: outcome(odd), art: outcome(more) } : outcome(odd);
        await start(name, loaded.steps.get(name), checked ? ["--check"] : []);

        const all = tags ? [...odd, ...more] : odd;
        const { labels, runLabels } = REPORTS[name];
        if (checked) {
          expect(err).toEqual([]);
          const listed = out.filter((line) => all.some((record) => line.trim() === shown(record)));
          expect(listed.map((line) => line.trim())).toEqual(all.map(shown));
          // Each list comes right under its count.
          for (const records of tags ? [odd, more] : [odd]) {
            const count = new RegExp(`^ +odd(?: records)? +${records.length}$`);
            const under = out.findIndex(
              (line, i) =>
                count.test(line) &&
                records.every((record, j) => out[i + 1 + j]?.trim() === shown(record)),
            );
            expect(under, out.join("\n")).toBeGreaterThan(-1);
          }
        } else {
          expect(err).toEqual(all.map((record) => `  warning: ${shown(record)}`));
        }
        expect(exits).toEqual([]);

        const columns = valueColumns(out, checked ? labels : runLabels);
        expect(columns.length, out.join("\n")).toBeGreaterThan(1);
        expect(new Set(columns).size, out.join("\n")).toBe(1);
      }),
      runs(150),
    );
  });
});
