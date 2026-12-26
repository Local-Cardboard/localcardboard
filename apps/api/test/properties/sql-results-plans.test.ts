import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/query";
import type { Finish } from "@/db/schema";
import { search } from "@/db/search/engine";
import { hasRealPostgres, resetScryfall } from "../db";
import {
  copyOf,
  emptyCatalogue,
  fill,
  madePrinting,
  pictureIdOf,
  printingIdOf,
} from "./sql-results-catalogue";
import { databaseRuns } from "./sql-results-model";

// How much a search reads, counted from its plan and never timed: a law here fails when
// the work grows with the printings that match, on any machine. Skipped on PGlite, which
// answers no player.

const here = emptyCatalogue();
const PRINTINGS = 3_000;
const SETS = 20;
const JOKES = 60;
const COPIES = PRINTINGS;
const PRICES = 2 * PRINTINGS;
const SHOPS = ["test-downtown", "test-midtown", "test-oklahoma-city"];

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "CTE Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Subplan Name"?: string;
  Filter?: string;
  Plans?: PlanNode[];
}

const withInner = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(withInner)];
const readBy = (node: PlanNode) =>
  (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0)) * node["Actual Loops"];

const dialect = new PgDialect();

// Each step of the plan the search's own statement ran with.
async function planOf(db: Db, text: string, pageSize = 175): Promise<PlanNode[]> {
  let plan: PlanNode | undefined;
  const explained = (target: Db): Db =>
    new Proxy(target, {
      get(from, key) {
        const value: unknown = Reflect.get(from, key, from);
        if (key === "execute") {
          return async (statement: SQL) => {
            const { sql: typed } = dialect.sqlToQuery(statement);
            if (!typed.includes("coverage.counted_shops")) return from.execute(statement);
            const [row] = (await from.execute(
              sql`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${statement}`,
            )) as unknown as { "QUERY PLAN": { Plan: PlanNode }[] }[];
            plan = row!["QUERY PLAN"][0]!.Plan;
            const counts = { counted_shops: 0, shops_with_arrivals: 0, total: 1, left_out: 0 };
            return [{ ...counts, display: null, in_stock: false, shops: "[]" }];
          };
        }
        if (key === "transaction") {
          return (work: (tx: Db) => Promise<unknown>, config?: never) =>
            from.transaction((tx) => work(explained(tx as unknown as Db)), config);
        }
        return typeof value === "function" ? value.bind(from) : value;
      },
    });
  const result = await search(explained(db), { text, pageSize });
  if (!result.ok || !plan) throw new Error(`${text}: no plan`);
  return withInner(plan).filter((node) => node["Actual Loops"] > 0);
}

const resultsStep = (plan: PlanNode[]) =>
  plan.find((node) => node["Subplan Name"] === "CTE results")!;
const resultsOf = (plan: PlanNode[]) => resultsStep(plan)["Actual Rows"];

describe.skipIf(!hasRealPostgres)("the work a search does", () => {
  beforeAll(async () => {
    // Two printings a card, three an artwork, and a stock line a printing on average, spread
    // over three of every four. Postgres expects few printings to have few stock lines then,
    // and with more lines each it never chose the plans that loop.
    const printings = Array.from({ length: PRINTINGS }, (_, n) => {
      const joke = n < JOKES;
      return madePrinting(printingIdOf(n), Math.floor(n / 2), {
        set: joke ? "ust" : `s${n % SETS}`,
        collector_number: String(n),
        finishes: n % 3 === 0 ? ["nonfoil", "foil"] : ["nonfoil"],
        illustration_id: pictureIdOf(Math.floor(n / 3)),
        legalities: { vintage: joke ? "not_legal" : "legal" },
        type_line: "Creature — Elf",
        oracle_text: "Flying, first strike. ".repeat(8),
        colors: ["G"],
        color_identity: ["G"],
      });
    });
    const stock = Array.from({ length: COPIES }, (_, n) =>
      copyOf(printings[n % 4 === 3 ? n - 1 : n]!.id, SHOPS[n % 3]!, {
        finish: n % 2 === 0 ? "foil" : "nonfoil",
        shopPrice: `${(n % 7) + 1}.00`,
      }),
    );
    const prices = printings.flatMap(({ id }, n) =>
      (["nonfoil", "foil"] as Finish[]).map((finish) => ({
        ...{ scryfallId: id, finish, price: `${(n % 97) + 1}.00` },
      })),
    );
    const sets = Array.from({ length: SETS }, (_, n) => ({ code: `s${n}`, type: "expansion" }));
    const { db } = here.database;
    await fill(db, { sets: [...sets, { code: "ust", type: "funny" }], printings, stock, prices });
    await db.execute(sql`ANALYZE card_printing, card_price, card_set, stock_line, shop`);
  });
  afterAll(() => resetScryfall(here.database));

  // Each is true of nearly every printing. Postgres guesses each away as if it were not
  // tied to the others, so with several it expects few and finds many.
  const BROAD = [
    ...["game:paper", "is:default", "t:elf", "c:g", "id:g", "mv=1", "year>2000", "r:common"],
    ...["o:flying", "f:vintage", "is:nonfoil", "usd>0", "lang:en", "-is:promo"],
  ];
  const MISJUDGED = ["r:common", "year>2000", "id:g"];
  // So many that Postgres expects one result on the page too, not only one printing.
  const ONE_EXPECTED = [...MISJUDGED, "c:g", "mv=1", "o:flying", "f:vintage"];
  const anyOf = (...values: string[]) => fc.constantFrom(...values);
  const asked = fc.record({
    words: fc.uniqueArray(anyOf(...BROAD), { minLength: 1, maxLength: 6 }),
    prefer: anyOf("best", "oldest", "promo", "usd-low", "usd-high"),
    order: anyOf("name", "color", "released", "shopprice", "usd"),
  });
  // The lists a statement may only read whole, a few times each.
  const LISTS = ["matching", "fitting", "results", "kept", "shown", "placed", "shown_shop"];
  const FEW = 10;

  it("reads each list a few times however many printings match, looks up only the cards shown, and picks nothing with unique:prints (#48, #98, #895)", async () => {
    await fc.assert(
      fc.asyncProperty(
        asked,
        fc.constantFrom("cards", "cards", "art", "prints"),
        fc.constantFrom(1, 50, 175),
        fc.constantFrom("", "include:unstocked"),
        async ({ words, prefer, order }, unique, pageSize, unstocked) => {
          const options = `unique:${unique} prefer:${prefer} order:${order} ${unstocked}`;
          const text = `${words.join(" ")} ${options}`;
          const plan = await planOf(here.database.db, text, pageSize);
          expect(resultsOf(plan), text).toBeGreaterThan(PRINTINGS / 4);

          const nodesOf = (list: string) =>
            plan.filter((node) => (node["Relation Name"] ?? node["CTE Name"]) === list);
          const sum = (list: string, count: (node: PlanNode) => number) =>
            nodesOf(list).reduce((total, node) => total + count(node), 0);
          const loops = (list: string) => sum(list, (node) => node["Actual Loops"]);
          for (const list of LISTS) expect(loops(list), `${text}: ${list}`).toBeLessThan(FEW);
          // An index lookup for each printing is as good a way to the stock.
          expect(sum("stock_line", readBy), text).toBeLessThanOrEqual(2 * COPIES);
          // Each card shown is looked up, and for prefer:oldest a printing of each set.
          const lookups = FEW + pageSize + 2 * SETS;
          expect(loops("card_printing"), `${text}: card_printing`).toBeLessThan(lookups);
          // Expecting few shops to show, Postgres may look each one up apart.
          expect(loops("shop"), `${text}: shop`).toBeLessThan(FEW + SHOPS.length * pageSize);
          // No step goes over a list of prices again for each printing or result.
          const steps = plan.map((node) => `${node["Node Type"]} ${readBy(node)}`);
          const longest = plan.findIndex((node) => readBy(node) > FEW * PRICES);
          expect(steps[longest], text).toBeUndefined();
          // The page's shop lists are put together once, not again for each card shown.
          const sorts = plan.filter((node) => node["Node Type"] === "Sort");
          const mostSorts = Math.max(...sorts.map((node) => node["Actual Loops"]));
          expect(mostSorts, `${text}: sorts`).toBeLessThan(FEW);
          const picks = resultsStep(plan)["Node Type"] === "Unique";
          expect(picks, `${text}: picks`).toBe(unique !== "prints");
        },
      ),
      {
        ...databaseRuns(25),
        examples: [
          [{ words: ["game:paper"], prefer: "best", order: "name" }, "art", 175, ""],
          [{ words: ["game:paper"], prefer: "usd-low", order: "name" }, "cards", 175, ""],
          [{ words: ["game:paper"], prefer: "usd-high", order: "usd" }, "prints", 50, ""],
          [{ words: ["t:elf"], prefer: "best", order: "color" }, "cards", 50, "include:unstocked"],
          // Postgres expects one printing of these and finds nearly all.
          [{ words: MISJUDGED, prefer: "best", order: "name" }, "cards", 1, "include:unstocked"],
          [{ words: [...MISJUDGED, "c:g"], prefer: "best", order: "name" }, "cards", 175, ""],
          [{ words: ONE_EXPECTED, prefer: "best", order: "name" }, "cards", 175, ""],
          [{ words: MISJUDGED, prefer: "usd-high", order: "name" }, "cards", 175, ""],
          [{ words: MISJUDGED, prefer: "best", order: "usd" }, "prints", 175, ""],
          [{ words: MISJUDGED, prefer: "best", order: "shopprice" }, "cards", 175, ""],
        ],
      },
    );
  });

  // With no whole-table reads where an index would do, so the plan is the same on any
  // machine.
  const planWithIndexes = (text: string) =>
    here.database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      return planOf(tx as unknown as Db, text);
    });

  it("asks a copy word's other words only of the printings an index finds; the one read of them all only looks an ID up (#895)", async () => {
    const copyWords = ["usd>90", "is:foil", "is:nonfoil", "shopprice<3", "-is:foil", "lang:en"];
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.nat(PRINTINGS / 2 - 1), { minLength: 1, maxLength: 3 }),
        fc.uniqueArray(fc.constantFrom(...copyWords), { minLength: 1, maxLength: 2 }),
        fc.constantFrom("", "t:elf", "is:default"),
        async (cards, words, other) => {
          const names = cards.map((card) => `!"Card ${card}"`).join(" or ");
          const text = `(${names}) ${words.join(" ")} ${other}`;
          const plan = await planWithIndexes(text);
          expect(resultsOf(plan), text).toBeLessThanOrEqual(cards.length);
          const broad = plan.filter(
            (node) => node["Relation Name"] === "card_printing" && readBy(node) > PRINTINGS / 10,
          );
          for (const { Filter = "" } of broad) {
            const columns = Filter.replaceAll(
              /hashed SubPlan \d+|\.col\d|\b(?:ANY|IS TRUE)\b/g,
              "",
            );
            expect(columns.match(/[a-z]\w*/g), text).toEqual(["scryfall_id"]);
          }
        },
      ),
      databaseRuns(20),
    );
  });

  it("reads only the joke cards' printings for is:funny, whatever else is asked (#583)", async () => {
    const others = ["t:elf", "is:default", "c:g", "is:foil", "usd>5", "-is:promo", "o:flying"];
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.constantFrom(...others), { maxLength: 3 }),
        fc.constantFrom("", "unique:prints", "unique:art"),
        async (words, unique) => {
          const text = `is:funny ${words.join(" ")} ${unique} include:unstocked`;
          const plan = await planWithIndexes(text);
          const tests = plan.filter(
            (node) =>
              node["Relation Name"] === "card_printing" && node.Filter?.includes("oracle_id"),
          );
          const read = tests.reduce((total, node) => total + readBy(node), 0);
          expect(read, text).toBeLessThan(PRINTINGS / 2);
        },
      ),
      databaseRuns(15),
    );
  });
});
