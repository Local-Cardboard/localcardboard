import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readCardPage } from "@/db/card-page";
import { causeWithCode, rows, type Db } from "@/db/query";
import { applyRulings, RULING_STAGING } from "@/db/rulings";
import { readWantedSymbols, saveSetSymbols, SET_SYMBOL_STAGING } from "@/db/set-symbols";
import {
  resetSubmissionSweep,
  submissionAttempt,
  sweepSubmissions,
  type SubmissionAttempt,
} from "@/lib/deck/submission-claims";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import { runs } from "./runs";
import { insertPrintings, oracleIdOf, printing, undone } from "./sql-words-b";

// The database guide lists the rights a login needs on newer tables when it doesn't own
// them. Each list must be enough for that login's whole job, and no longer than it needs.

const GUIDE = readFileSync(new URL("../../../../docs/agents/database.md", import.meta.url), "utf8");
const API = "the API's role";
const IMPORTER = "the role that runs the imports";

interface Right {
  right: string;
  table: string;
}

// "grant it `SELECT` on both" means the tables the sentence before names.
function rightsOf(role: string, tables: readonly string[]): Right[] {
  const sentences = GUIDE.replace(/\s+/g, " ").split(/(?<=\.) /);
  return sentences.flatMap((sentence, k) => {
    if (!sentence.toLowerCase().includes(role.toLowerCase())) return [];
    const before = [...(sentences[k - 1] ?? "").matchAll(/`(\w+)`/g)].map(([, name]) => name!);
    return [...sentence.matchAll(/`([A-Z]+(?:, [A-Z]+)*)` on (?:`(\w+)`|both)/g)].flatMap(
      ([, list, named]) =>
        (named ? [named] : before)
          .filter((table) => tables.includes(table))
          .flatMap((table) => list!.split(", ").map((right) => ({ right, table }))),
    );
  });
}

// Roles belong to the whole server, so a login that owns nothing is an existing role with
// rights on this database's tables alone.
const LOGIN = sql.raw("pg_database_owner");
const refused = (error: unknown) => causeWithCode(error, "42501") !== undefined;

const without = (rights: readonly Right[], left: Right) => rights.filter((each) => each !== left);
const nameOf = ({ right, table }: Right) => `${right} on ${table}`;

/** Gives the login these rights on their tables, and SELECT on every other table. */
async function grant(db: Db, tables: readonly string[], rights: readonly Right[]): Promise<void> {
  const only = sql.raw(tables.join(", "));
  await db.execute(sql`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${LOGIN}`);
  await db.execute(sql`REVOKE ALL ON ${only} FROM ${LOGIN}`);
  for (const { right, table } of rights) {
    await db.execute(sql`GRANT ${sql.raw(right)} ON ${sql.identifier(table)} TO ${LOGIN}`);
  }
}

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
});
beforeEach(() => resetScryfall(database));
afterAll(() => database.close());

describe("the rights the database guide gives the API on deck_submission (#1167)", () => {
  const TABLES = ["deck_submission"];
  const rights = rightsOf(API, TABLES);
  const ids = [1, 2, 3].map((n) => syntheticId(0x6_0000 + n));

  type Step = { do: "claim" | "recover" | "release" | "expire" | "sweep"; id: number };
  const everyStep: Step[] = [
    ...[
      { do: "claim", id: 0 },
      { do: "claim", id: 0 },
      { do: "recover", id: 0 },
    ],
    ...[
      { do: "release", id: 0 },
      { do: "claim", id: 1 },
      { do: "release", id: 1 },
    ],
    ...[
      { do: "claim", id: 2 },
      { do: "expire", id: 2 },
      { do: "claim", id: 2 },
    ],
    ...[
      { do: "expire", id: 2 },
      { do: "sweep", id: 0 },
    ],
  ] as Step[];

  // What each step answers, by the rules alone: an ID starts once, and once more to recover
  // it, until it's a day old.
  function expected(steps: readonly Step[]) {
    const held = new Map<number, { expired: boolean; recovered: boolean }>();
    const freeable = new Map<number, "claim" | "recover">();
    return steps.map(({ do: act, id }) => {
      const row = held.get(id);
      if (act === "expire") return row && void (row.expired = true);
      if (act === "sweep") {
        for (const [key, { expired }] of held) if (expired) held.delete(key);
        return held.size > 0;
      }
      if (act === "release") {
        const claimed = freeable.get(id);
        freeable.delete(id);
        if (claimed === "recover" && row) row.recovered = false;
        if (claimed === "claim" && row && !row.recovered) held.delete(id);
        return undefined;
      }
      const recovering = act === "recover";
      const starts = !row || row.expired || (recovering && !row.recovered);
      if (!starts) return "used";
      held.set(id, { expired: false, recovered: recovering });
      freeable.set(id, act);
      return "claimed";
    });
  }

  /** Runs the steps as the login, but for what only time does. */
  async function run(given: readonly Right[], steps: readonly Step[]): Promise<unknown[]> {
    await database.db.execute(sql`TRUNCATE deck_submission`);
    await grant(database.db, TABLES, given);
    const attempts = new Map<number, SubmissionAttempt>();
    const answers: unknown[] = [];
    await database.db.withSession(async (db) => {
      const session = () => db;
      try {
        await db.execute(sql`SET ROLE ${LOGIN}`);
        for (const { do: act, id } of steps) {
          if (act === "expire") {
            await database.db.execute(sql`UPDATE deck_submission
              SET claimed_at = now() - interval '25 hours' WHERE id = ${ids[id]}::uuid`);
            answers.push(undefined);
          } else if (act === "sweep") {
            answers.push(await sweepSubmissions(session));
          } else if (act === "release") {
            await attempts.get(id)?.release();
            attempts.delete(id);
            answers.push(undefined);
          } else {
            const attempt = submissionAttempt(session, ids[id]!, { recovery: act === "recover" });
            const claim = await attempt.claim();
            if (claim === "claimed") attempts.set(id, attempt);
            answers.push(claim);
          }
        }
      } finally {
        await db.execute(sql`RESET ROLE`);
      }
    });
    return answers;
  }

  async function cleaned(work: (errors: string[]) => Promise<void>): Promise<void> {
    const errors: string[] = [];
    const logged = vi.spyOn(console, "error").mockImplementation((text: string) => {
      errors.push(text);
    });
    try {
      await work(errors);
    } finally {
      logged.mockRestore();
      resetSubmissionSweep();
      await database.db.execute(sql`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${LOGIN}`);
      await database.db.execute(sql`TRUNCATE deck_submission`);
    }
  }

  it("are enough to claim, recover, release and sweep submissions, whatever came before", async () => {
    const steps = fc.array(
      fc.record({
        do: fc.constantFrom("claim", "claim", "recover", "release", "expire", "sweep"),
        id: fc.nat(2),
      }) as fc.Arbitrary<Step>,
      { minLength: 3, maxLength: 9 },
    );
    await cleaned(async (errors) => {
      await fc.assert(
        fc.asyncProperty(steps, async (some) => {
          expect(await run(rights, some)).toEqual(expected(some));
          expect(errors).toEqual([]);
        }),
        { ...runs(15), examples: [[everyStep]] },
      );
    });
  });

  it("are each needed", async () => {
    await cleaned(async (errors) => {
      expect(rights.length).toBeGreaterThan(0);
      for (const left of rights) {
        errors.length = 0;
        const failed = await run(without(rights, left), everyStep).then(
          () => errors.some((text) => text.includes("42501")),
          refused,
        );
        expect(failed, `without ${nameOf(left)}`).toBe(true);
      }
    });
  });
});

const TABLES = ["card_rulings", "set_symbol"];

/** Runs `work` as the login in a savepoint, so a refusal leaves the transaction whole. */
async function asLogin<T>(tx: Db, given: readonly Right[], work: (db: Db) => Promise<T>) {
  await grant(tx, TABLES, given);
  await tx.execute(sql`SET LOCAL ROLE ${LOGIN}`);
  try {
    return await tx.transaction(work);
  } finally {
    await tx.execute(sql`RESET ROLE`);
  }
}

const CARDS = [1, 2, 3, 4];
const SYMBOLS = ["aaa", "bbb", "ccc"];
const rulingsText = fc.array(fc.constantFrom("It can.", "It can't.", "Once."), {
  minLength: 1,
  maxLength: 3,
});
// Some of the cards with their rulings, and some of the sets with their symbols.
const someRulings = fc.dictionary(fc.constantFrom(...CARDS.map(String)), rulingsText);
const someSymbols = fc.dictionary(
  fc.constantFrom(...SYMBOLS),
  fc.constantFrom("<svg>1</svg>", "<svg>2</svg>"),
);
type Rulings = Record<string, string[]>;

const rulingOf = (comment: string) => ({ source: "wotc", publishedAt: "2020-01-01", comment });
const byOracleId = (rulings: Rulings) =>
  Object.fromEntries(
    Object.entries(rulings).map(([card, texts]) => [oracleIdOf(Number(card)), texts.map(rulingOf)]),
  );

// The import stores a ruling the file repeats once.
const eachOnce = (rulings: Rulings): Rulings =>
  Object.fromEntries(Object.entries(rulings).map(([card, texts]) => [card, [...new Set(texts)]]));

async function hold(tx: Db, rulings: Rulings, symbols: Record<string, string>): Promise<void> {
  const byCard = JSON.stringify(byOracleId(rulings));
  await tx.execute(sql`INSERT INTO card_rulings (oracle_id, rulings)
    SELECT key::uuid, value FROM jsonb_each(${byCard}::text::jsonb)`);
  await tx.execute(sql`INSERT INTO set_symbol (name, svg)
    SELECT key, value FROM jsonb_each_text(${JSON.stringify(symbols)}::text::jsonb)`);
}

async function insertSets(tx: Db): Promise<void> {
  const sets = SYMBOLS.map((code, k) => ({
    ...{ id: syntheticId(0x3_0000 + k), code, name: code, set_type: "expansion", digital: false },
    icon_svg_uri: `https://svgs.scryfall.io/sets/${code}.svg?1`,
  }));
  await tx.execute(sql`INSERT INTO card_set (data)
    SELECT value FROM jsonb_array_elements(${JSON.stringify(sets)}::text::jsonb)`);
}

describe("the rights the database guide gives the API on card_rulings and set_symbol (#1167)", () => {
  const rights = rightsOf(API, TABLES);
  const readPages = (db: Db) =>
    Promise.all(
      CARDS.map((card) =>
        readCardPage(
          db,
          { printingId: syntheticId(card) },
          { cursor: null, pageSize: 5, now: new Date("2026-12-01") },
        ),
      ),
    );
  const insertCards = async (tx: Db) => {
    await insertSets(tx);
    await insertPrintings(
      tx,
      CARDS.map((card) =>
        printing(card, {
          set: SYMBOLS[card % SYMBOLS.length],
          set_id: syntheticId(0x3_0000 + (card % SYMBOLS.length)),
        }),
      ),
    );
  };

  it("are enough to answer every card, with rulings and a set symbol or without", async () => {
    await fc.assert(
      fc.asyncProperty(someRulings, someSymbols, async (rulings, symbols) => {
        await undone(database.db, async (tx) => {
          await insertCards(tx);
          await hold(tx, rulings, symbols);
          const pages = await asLogin(tx, rights, readPages);
          const shown = pages.map((page) =>
            page.ok ? [page.rulings.length, page.printing.setSymbol !== null] : page.refusal,
          );
          expect(shown).toEqual(
            CARDS.map((card) => [
              rulings[card]?.length ?? 0,
              SYMBOLS[card % SYMBOLS.length]! in symbols,
            ]),
          );
        });
      }),
      runs(8),
    );
  });

  it("are each needed", async () => {
    expect(rights.length).toBeGreaterThan(0);
    for (const left of rights) {
      await undone(database.db, async (tx) => {
        await insertCards(tx);
        const answered = asLogin(tx, without(rights, left), readPages);
        expect(await answered.then(() => false, refused), `without ${nameOf(left)}`).toBe(true);
      });
    }
  });
});

describe("the rights the database guide gives the role that runs the imports (#1167)", () => {
  const rights = rightsOf(IMPORTER, TABLES);

  /** Saves a rulings file and new symbols, as the two imports do. */
  const importBoth = (rulings: Rulings, symbols: Record<string, string>) => async (db: Db) => {
    const lines = Object.entries(rulings).flatMap(([card, texts]) =>
      texts.map((text) => ({ oracle_id: oracleIdOf(Number(card)), ruling: rulingOf(text) })),
    );
    const staging = sql.identifier(RULING_STAGING.rulings.name);
    await db.execute(sql`CREATE TEMP TABLE ${staging} ON COMMIT DROP AS
      SELECT row_number() OVER ()::int AS line, (value->>'oracle_id')::uuid AS oracle_id,
        value->'ruling' AS ruling
      FROM jsonb_array_elements(${JSON.stringify(lines)}::text::jsonb)`);
    await applyRulings(db, { allowMissing: true, oddRecords: [] });
    await readWantedSymbols(db, { force: false });
    const stagedSymbols = sql.identifier(SET_SYMBOL_STAGING.symbols.name);
    await db.execute(sql`CREATE TEMP TABLE ${stagedSymbols} ON COMMIT DROP AS
      SELECT key AS name, value AS svg
      FROM jsonb_each_text(${JSON.stringify(symbols)}::text::jsonb)`);
    await saveSetSymbols(db);
  };

  it("are enough to run both imports from any starting state", async () => {
    await fc.assert(
      fc.asyncProperty(
        ...[someRulings, someSymbols, someRulings, someSymbols],
        async (rulingsBefore, symbolsBefore, rulings, symbols) => {
          await undone(database.db, async (tx) => {
            await insertSets(tx);
            await hold(tx, rulingsBefore, symbolsBefore);
            await asLogin(tx, rights, importBoth(rulings, symbols));
            const heldRulings = await rows<{ oracle_id: string; rulings: unknown }>(
              tx,
              sql`SELECT oracle_id::text, rulings FROM card_rulings`,
            );
            const heldSymbols = await rows<{ name: string; svg: string }>(
              tx,
              sql`SELECT name, svg FROM set_symbol`,
            );
            expect(
              Object.fromEntries(heldRulings.map((row) => [row.oracle_id, row.rulings])),
            ).toEqual(byOracleId(eachOnce(rulings)));
            // The symbol import removes nothing.
            expect(Object.fromEntries(heldSymbols.map(({ name, svg }) => [name, svg]))).toEqual({
              ...symbolsBefore,
              ...symbols,
            });
          });
        },
      ),
      runs(8),
    );
  });

  it("are each needed", async () => {
    expect(rights.length).toBeGreaterThan(0);
    const work = importBoth(
      { 1: ["It can."], 2: ["Once."] },
      { aaa: "<svg>2</svg>", bbb: "<svg/>" },
    );
    for (const left of rights) {
      await undone(database.db, async (tx) => {
        await insertSets(tx);
        await hold(tx, { 1: ["It can't."], 3: ["Once."] }, { aaa: "<svg>1</svg>" });
        const saved = asLogin(tx, without(rights, left), work);
        expect(await saved.then(() => false, refused), `without ${nameOf(left)}`).toBe(true);
      });
    }
  });
});
