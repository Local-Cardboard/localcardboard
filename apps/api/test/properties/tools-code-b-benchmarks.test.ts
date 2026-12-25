import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readsBefore, rows, type Db } from "@/db/query";
import * as engine from "@/db/search/engine";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import { readJit } from "@/tools/search-bench";
import { checkBenchmark, countReplies, readSuggestion } from "@/tools/suggest-bench";
import { checkNames, type EvalEntry } from "@/tools/suggest-eval";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { importSnapshot } from "../search-fixtures";
import { runs } from "./runs";

const POSTGRES = { line: "Postgres alone", unexpectedFallback: false };

/** This value once in so many times, and null the others. */
const oneIn = <T>(times: number, value: fc.Arbitrary<T>) =>
  fc.oneof({ weight: times - 1, arbitrary: fc.constant(null) }, { weight: 1, arbitrary: value });

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

afterAll(() => database.close());

afterEach(() => vi.restoreAllMocks());

describe("the jit setting a benchmark prints", () => {
  const seenByReads = async (db: Db) => {
    const read = readsBefore(db, performance.now() + 10_000);
    const [setting] = await read((tx) => rows<{ jit: string }>(tx, sql`SHOW jit`));
    return setting!.jit;
  };

  // Bug: the table gave the session's own setting, which no timed read uses (#943).
  it.each(["on", "off"])(
    "is the one its timed reads run with, in a session with jit %s",
    async (jit) => {
      try {
        await database.db.execute(sql`SELECT set_config('jit', ${jit}, false)`);
        expect(await rows(database.db, sql`SHOW jit`)).toEqual([{ jit }]);
        expect(await readJit(database.db)).toBe(await seenByReads(database.db));
      } finally {
        await database.db.execute(sql`RESET jit`);
      }
    },
  );

  it.skipIf(!hasRealPostgres).each(["on", "off"])(
    "is the one its timed reads run with, in a database set to jit %s",
    async (jit) => {
      const change = (setting: string) =>
        database.db.execute(
          sql.raw(
            `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I ${setting}', current_database()); END $$`,
          ),
        );
      await change(`SET jit = ${jit}`);
      const client = postgres(process.env.DATABASE_URL!, { max: 1 });
      try {
        const db = drizzle({ client });
        expect(await rows(db, sql`SHOW jit`)).toEqual([{ jit }]);
        expect(await readJit(db)).toBe(await seenByReads(db));
      } finally {
        await client.end();
        // Not RESET. Later files share this database, and createDatabase turned jit off in it.
        await change("SET jit = off");
      }
      const [left] = await rows<{ settings: string[] }>(
        database.db,
        sql`SELECT setconfig AS settings FROM pg_db_role_setting
          JOIN pg_database ON pg_database.oid = setdatabase
          WHERE datname = current_database() AND setrole = 0`,
      );
      expect(left?.settings).toContain("jit=off");
    },
  );
});

describe("the CPU time of each process", () => {
  type Read = (path: string, encoding: string) => Promise<string>;
  type Ticks = Map<number, { group: number; ticks: number }>;

  // The benchmark keeps this function to itself, so run its own text on a /proc of the test's.
  const path = new URL("../../src/tools/suggest-bench.ts", import.meta.url);
  const [written] =
    /^async function processTicks\(\)[\s\S]*?^\}$/m.exec(readFileSync(path, "utf8")) ?? [];
  const processTicks = new Function(
    "readdir",
    "readFile",
    `${stripTypeScriptTypes(written ?? "")}\nreturn processTicks();`,
  ) as (readdir: () => Promise<string[]>, readFile: Read) => Promise<Ticks>;

  const stat = fc.record({
    kind: fc.constant("running" as const),
    // A program names itself, so the name can hold the ") " that ends it.
    name: fc.constantFrom(
      "node",
      "a) b",
      ") S 1 2 (",
      "next-server (v1",
      "(sd-pam)",
      "a b  c",
      ")",
      "postgres: 1 [local]",
    ),
    group: fc.nat(99_999),
    user: fc.nat(1_000_000),
    system: fc.nat(1_000_000),
  });
  const failed = (codes: (string | undefined)[]) =>
    fc.constantFrom(...codes).map((code) => {
      const error = Object.assign(new Error(code ?? "no code"), code && { code });
      return { kind: "failed" as const, error };
    });
  const gone = failed(["ENOENT", "EACCES", "EPERM", "ESRCH"]);
  const broken = fc.oneof(
    failed(["EMFILE", "ENFILE", "EIO", "ENOMEM", undefined]),
    fc.constantFrom("", "12 (node", "no brackets").map((text) => ({ kind: "text" as const, text })),
  );

  // Bug: any error passed for a process that had ended, so a full file table gave a low CPU
  // figure without a word (#875).
  it("leaves out only a process that has gone or may not be read, and fails on any other error", async () => {
    const one = fc.oneof(
      { weight: 6, arbitrary: stat },
      { weight: 2, arbitrary: gone },
      { weight: 1, arbitrary: broken },
    );
    await fc.assert(
      fc.asyncProperty(fc.array(one, { maxLength: 12 }), async (processes) => {
        const entries = processes.map((process, n) => [n + 1, process] as const);
        const read: Read = (file) => {
          const process = processes[Number(/^\/proc\/(\d+)\/stat$/.exec(file)![1]) - 1]!;
          if (process.kind === "failed") return Promise.reject(process.error);
          if (process.kind === "text") return Promise.resolve(process.text);
          const { name, group, user, system } = process;
          const before = `S 1 ${group} 7 0 -1 4194560 11 12 13 14`;
          return Promise.resolve(`5 (${name}) ${before} ${user} ${system} 15 16 20 0 1 0 99\n`);
        };
        const list = () =>
          Promise.resolve(["self", "stat", ...entries.map(([pid]) => `${pid}`), "1a"]);
        const running = processTicks(list, read);
        const problem = processes.find(
          (process) =>
            process.kind === "text" ||
            (process.kind === "failed" &&
              !["ENOENT", "EACCES", "EPERM", "ESRCH"].includes(process.error.message)),
        );
        if (problem) {
          const error: unknown = await running.then(
            () => "no error",
            (reason: unknown) => reason,
          );
          if (problem.kind === "failed") expect(error).toBe(problem.error);
          else expect(error).toBeInstanceOf(Error);
          return;
        }
        expect(await running).toEqual(
          new Map(
            entries.flatMap(([pid, process]) =>
              process.kind === "running"
                ? [[pid, { group: process.group, ticks: process.user + process.system }]]
                : [],
            ),
          ),
        );
      }),
      runs(200),
    );
  });
});

describe("the count of the daemon's replies", () => {
  // Bug: a daemon that restarted in between gave a wrong or negative count (#1000).
  it("is how many searches it answered, or unknown after a restart or a lost connection", () => {
    const reader = fc.record({
      pid: fc.integer({ min: 1, max: 4 }),
      served: fc.nat(50),
      answered: fc.oneof(fc.constant(0), fc.nat(50)),
      // A restart gives a new process, whose count begins again and may pass the old one.
      restart: oneIn(5, fc.record({ pid: fc.integer({ min: 5, max: 9 }), answered: fc.nat(200) })),
      down: fc.constantFrom("never", "never", "never", "never", "before", "after", "always"),
    });
    fc.assert(
      fc.property(fc.array(reader, { minLength: 1, maxLength: 2 }), (readers) => {
        // Two addresses with one process ID are one daemon, reached twice.
        const daemons = new Map(readers.map(({ pid, served }) => [pid, { pid, served }]));
        const ask = (pid: number) => {
          const daemon = daemons.get(pid)!;
          const reading = { ...daemon };
          daemon.served++; // The answer to this question counts too, from the next one on.
          return reading;
        };
        const before = readers.map(({ pid, down }) =>
          down === "before" || down === "always" ? null : ask(pid),
        );
        for (const { pid, answered } of readers) daemons.get(pid)!.served += answered;
        const after = readers.map(({ pid, restart, down }) => {
          if (down === "after" || down === "always") return null;
          return restart ? { pid: restart.pid, served: restart.answered } : ask(pid);
        });

        const measured = readers.filter(({ down }) => down !== "always");
        const lost = measured.some(({ restart, down }) => restart || down !== "never");
        const seen = new Set(measured.map(({ pid }) => pid));
        const shared = seen.size < measured.length;
        const count = readers
          .filter(({ pid }) => seen.has(pid))
          .reduce((sum, { answered }) => sum + answered, 0);
        // With a reader never seen, no replies may only mean that the other one answered.
        const hidden = measured.length < readers.length && count === 0;
        expect(countReplies(before, after)).toBe(lost || shared || hidden ? null : count);
      }),
      runs(300),
    );
  });
});

describe("a suggestion's reply over HTTP", () => {
  const TIERS = ["exact", "prefix", "word", "infix", "fuzzy"] as const;
  const suggestions = Array.from({ length: 14 }, (_, n): Suggestion => ({
    ...{ name: `Card ${n}`, face: `Face ${n}`, cardKey: syntheticId(n) },
    tier: TIERS[n % TIERS.length]!,
  }));
  const cardNames = new Set(suggestions.map(({ name }) => name));
  const query = fc.constantFrom("lightn", "bolt", "é", "", "t:goblin", 'a "b" <c>');
  // Parsed JSON has a prototype, and the comparison of two answers reads it.
  const plain = { noNullPrototype: true };
  const names = fc.shuffledSubarray(suggestions, { maxLength: 10 });
  const named = fc.record(
    { mode: fc.constant("name" as const), query, confident: fc.boolean(), names },
    plain,
  );
  const empty = query.map((text): SuggestResponse => ({
    ...{ mode: "name", query: text, confident: false },
    names: [],
  }));
  const answer: fc.Arbitrary<SuggestResponse> = fc.oneof(
    { weight: 4, arbitrary: named },
    { weight: 2, arbitrary: empty },
    { weight: 1, arbitrary: fc.record({ mode: fc.constant("syntax" as const), query }, plain) },
  );

  /** Each reply that differs from this answer in one thing and is still a valid reply. */
  function changes(direct: SuggestResponse): SuggestResponse[] {
    const other = { ...direct, query: `${direct.query}x` };
    if (direct.mode === "syntax") return [other];
    const { names } = direct;
    const at = names.length - 1;
    const change = (more: Partial<Suggestion>) => ({
      ...direct,
      names: names.map((one, n) => (n === at ? { ...one, ...more } : one)),
    });
    const spare = suggestions.find((one) => !names.includes(one))!;
    return [
      other,
      { ...direct, confident: !direct.confident },
      { mode: "syntax", query: direct.query },
      ...(names.length < 10 ? [{ ...direct, names: [...names, spare] }] : []),
      ...(names.length > 1 ? [{ ...direct, names: names.toReversed() }] : []),
      ...(names.length > 0
        ? [
            { ...direct, names: names.slice(1) },
            ...[change({ name: "Card 99" }), change({ face: "Face 99" })],
            change({ cardKey: syntheticId(99) }),
            change({ tier: names[at]!.tier === "word" ? "infix" : "word" }),
          ]
        : []),
    ];
  }
  const malformed = (direct: SuggestResponse) => [
    ...[{ ok: false, ...direct }, { ...direct }, { ok: "true", ...direct }, null, [], "ok"],
    ...[{ ok: true, ...direct, more: 1 }, { ok: true, ...direct, query: 3 }, { ok: true }],
    { ok: true, ...direct, names: [{ ...suggestions[0]!, tier: "best" }] },
    { ok: true, ...direct, mode: "name", names: [{ ...suggestions[0]!, cardKey: "1" }] },
  ];

  // Bugs: the reply was compared with its ok field still on, a late reply stopped the run and
  // a refusal could pass (LCB-404).
  it("matches the direct answer field by field, is late, or is refused", async () => {
    const reply = fc.record({
      direct: answer,
      changed: oneIn(2, fc.nat()),
      broken: oneIn(6, fc.nat()),
      cut: oneIn(10, fc.nat()),
      status: fc.constantFrom(200, 200, 200, 200, 200, 200, 200, 200, 400, 503),
      late: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(reply, async ({ direct, changed, broken, cut, status, late }) => {
        const pick = <T>(from: T[], n: number) => from[n % from.length]!;
        const sent = changed === null ? direct : pick(changes(direct), changed);
        const body = JSON.stringify(
          broken === null ? { ok: true, ...sent } : pick(malformed(sent), broken),
        );
        const text = cut === null ? body : body.slice(0, cut % body.length);
        const response = new Response(text, {
          status,
          headers: { "Cache-Control": late ? "no-store" : "public, max-age=3600" },
        });
        const read = readSuggestion(direct.query, response);
        const none = { mode: "name", query: direct.query, names: [], confident: false };
        if (
          status !== 200 ||
          broken !== null ||
          cut !== null ||
          (late && !isDeepStrictEqual(sent, none))
        ) {
          await expect(read).rejects.toThrow();
          return;
        }
        const outcomes = [await read];
        const {
          checks,
          errors,
          late: lateCount,
          exitCode,
        } = checkBenchmark(
          [{ text: direct.query, startOf: null }],
          [
            { kind: "cold", outcomes },
            { kind: "direct", outcomes: [{ answer: direct }] },
          ],
          cardNames,
          [],
          POSTGRES,
        );
        const differs = !late && changed !== null;
        expect({ differing: checks.differing, errors, lateCount, exitCode }).toEqual({
          differing: differs ? [`cold: ${JSON.stringify(direct.query)}`] : [],
          errors: [],
          lateCount: late ? 1 : 0,
          exitCode: late || differs ? 1 : 0,
        });
      }),
      runs(300),
    );
  });
});

describe("the names offered for the start of a card's name", () => {
  // What is true of each name for the text typed: whether its words' first letters spell the
  // text, and whether it starts with it. An "and" counts as n too.
  const TYPED = {
    tor: [
      ["The One Ring", true, false],
      ["Time or Ruin", true, false],
      ["Torbran, Thane of Red Fell", false, true],
      ["Tor Wauki the Younger", false, true],
      ["Tormod's Crypt", false, true],
      ["Liquimetal Torque", false, false],
      ["Two Orcs", false, false],
    ],
    fni: [
      ["Fire and Ice", true, false],
      ["Fnir, Old King", false, true],
      ["Fire Nation Island Guard", false, false],
      ["Finale", false, false],
    ],
    to: [
      ["The Ozolith", false, false],
      ["Torbran, Thane of Red Fell", false, true],
      ["Tower Of", false, true],
    ],
    jtms: [
      ["Jace, the Mind Sculptor", true, false],
      ["Jtms the Invented", false, true],
    ],
  } satisfies Record<string, [string, boolean, boolean][]>;

  // Bug: "tor" gives The One Ring, then Torbran, and the run failed for it (#1166).
  it("are a bad start unless the first fits, or three-letter acronyms and then a fit lead", () => {
    const list = fc.constantFrom(...(Object.keys(TYPED) as (keyof typeof TYPED)[])).chain((typed) =>
      fc.record({
        typed: fc.constant(typed),
        written: fc.constantFrom(typed, typed.toUpperCase(), [...typed].join(".")),
        // Mostly in this order, with the acronyms first.
        found: fc.oneof(fc.subarray(TYPED[typed]), fc.shuffledSubarray(TYPED[typed])),
        tier: fc.constantFrom("exact", "prefix", "word", "infix", "fuzzy", "fuzzy", "fuzzy"),
      }),
    );
    fc.assert(
      fc.property(list, ({ typed, written, found, tier }) => {
        const names = found.map(([name], n) => ({
          ...{ name, face: name, cardKey: syntheticId(n) },
          tier: n === 0 ? tier : "fuzzy",
        })) as Suggestion[];
        const { checks, exitCode } = checkBenchmark(
          [{ text: written, startOf: "Torbran, Thane of Red Fell" }],
          [
            {
              kind: "direct",
              outcomes: [{ answer: { mode: "name", query: written, names, confident: false } }],
            },
          ],
          new Set(names.map(({ name }) => name)),
          [],
          POSTGRES,
        );
        const fits = names.length > 0 && (tier === "exact" || tier === "prefix");
        const others = found.findIndex(([, acronym]) => !acronym);
        const led = typed.length === 3 && others > 0 && found[others]![2];
        const good = fits || led;
        const what = names.length > 0 ? tier : "no names";
        expect(checks.badStarts).toEqual(
          good ? [] : [`${JSON.stringify(written)} (of Torbran, Thane of Red Fell): ${what}`],
        );
        expect(exitCode).toBe(good ? 0 : 1);
      }),
      {
        ...runs(300),
        examples: [
          [{ typed: "tor", written: "tor", found: [TYPED.tor[0], TYPED.tor[2]], tier: "fuzzy" }],
          [{ typed: "tor", written: "tor", found: [TYPED.tor[0]], tier: "fuzzy" }],
        ],
      },
    );
  });
});

describe("a card's name from a printing that repeats it", () => {
  const face = fc.constantFrom(
    ...["Sol Ring", "Stomp", "Fire", "Who/What", "Ach! Hans, Run!", "Urza's Saga", "Lim-Dûl"],
  );
  const faces = fc.oneof(
    fc.array(face, { minLength: 1, maxLength: 4 }),
    // A reversible card shows its card on both sides, faces and all.
    fc.uniqueArray(face, { minLength: 1, maxLength: 2 }).map((one) => [...one, ...one]),
  );
  const once = (names: string[]) => {
    const kept: string[] = [];
    for (const name of names) if (!kept.includes(name)) kept.push(name);
    return kept.join(" // ");
  };
  const entry = (name: string): EvalEntry => ({
    ...{ text: name, group: "exact", mode: "name", confident: false },
    name,
  });

  // Bug: Ulamog, in stock as "Ulamog // Ulamog", was called missing (LOC-80).
  it("has each face once, so --check-names finds the card by any printing search shows", async () => {
    let shown: string[] = [];
    vi.spyOn(engine, "search").mockImplementation(() =>
      Promise.resolve({ ok: true, cards: shown.map((name) => ({ name })) } as never),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(faces, { maxLength: 3 }), faces, async (printings, wanted) => {
        shown = printings.map((names) => names.join(" // "));
        const name = once(wanted);
        const found = printings.some((names) => once(names) === name);
        expect(await checkNames(database.db, [entry(name)])).toEqual(
          found ? [] : [{ text: name, problem: `search shows no card named ${name}` }],
        );
        shown.push(wanted.join(" // "));
        expect(await checkNames(database.db, [entry(name)])).toEqual([]);
      }),
      { ...runs(200), examples: [[[], ["Sol Ring", "Sol Ring"]]] },
    );
  });

  it("is the same in card_name, which suggestions read", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(faces, { minLength: 30, maxLength: 40 }), async (printed) => {
        await resetScryfall(database);
        const printings = printed.map((names, n) =>
          syntheticPrinting(n, { name: names.join(" // "), oracle_id: syntheticId(1_000 + n) }),
        );
        await importSnapshot(database, { printings });
        const stored = await database.rows<{ name: string }>(
          sql`SELECT name FROM card_name WHERE face = name ORDER BY card_key`,
        );
        expect(stored.map(({ name }) => name)).toEqual(printed.map(once));
      }),
      { ...runs(1), endOnFailure: true },
    );
  });
});
