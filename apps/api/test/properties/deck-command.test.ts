import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { runDeckCommand } from "@/lib/deck/command";
import { errorMessage } from "@/lib/error-message";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { loadPrintings, searchLines } from "../search-fixtures";
import { TIME_TO_SHRINK } from "./deck-clock";
import { runs } from "./runs";

vi.setConfig({ testTimeout: TIME_TO_SHRINK });

/** What the command prints and its exit code, run inside this process. */
async function deckCommand(args: string[], database?: TestDatabase) {
  const printed: string[] = [];
  try {
    await runDeckCommand(args, {
      withDb: (work) => work(database!.db),
      readStdin: () => Promise.reject(new Error("nothing is piped in")),
      print: (lines) => printed.push(lines),
    });
    return { exit: 0, out: printed.join("\n"), error: "" };
  } catch (error) {
    return { exit: 1, out: printed.join("\n"), error: `deck: ${errorMessage(error)}` };
  }
}

const folder = mkdtempSync(join(tmpdir(), "deck-command-"));
afterAll(() => rmSync(folder, { recursive: true }));

describe("npm run deck -- --paste -", () => {
  /** Pipes the bytes in, with a pause after each piece. */
  async function piped(bytes: Buffer, cuts: number[], pauses: number[]) {
    const command = spawn(
      process.execPath,
      ["--import", "tsx", "src/lib/deck/command.ts", "--paste", "-", "--parse-only"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    // A command that stops reading closes the pipe. What it printed tells why.
    command.stdin.on("error", () => {});
    const ended = new Promise<number | null>((resolve) => command.on("close", resolve));
    const output = Promise.all([text(command.stdout), text(command.stderr), ended]);
    const edges = [0, ...cuts.map((cut) => cut % (bytes.length + 1)), bytes.length];
    const sorted = edges.toSorted((a, b) => a - b);
    for (const [index, end] of sorted.slice(1).entries()) {
      const piece = bytes.subarray(sorted[index], end);
      await Promise.race([
        new Promise<void>((resolve) => command.stdin.write(piece, () => resolve())),
        ended,
      ]);
      await sleep(pauses[index % pauses.length]);
    }
    command.stdin.end();
    const [out, error, exit] = await output;
    return { exit, out: out.trimEnd(), error: error.trimEnd() };
  }

  it("reads the whole list as from a file, however slowly and in whatever pieces it comes", async () => {
    const line = fc
      .tuple(
        fc.integer({ min: 1, max: 99 }),
        fc.constantFrom("Shock", "Lim-Dûl's Vault", "Ætherling", "国士無双", "Sideboard", ""),
      )
      .map(([quantity, name]) => `${quantity} ${name}`);
    const list = fc.array(line, { maxLength: 60, size: "max" }).map((lines) => lines.join("\n"));
    // Some 500 kB in few enough lines, and short enough names, for the list to be read.
    const long = fc
      .tuple(
        list,
        fc.constantFrom(`1 ${"国士無双".repeat(50)}`, "1 Shock".padEnd(650)),
        fc.nat(100),
      )
      .map(([list, line, more]) => [list, ...Array<string>(800 + more).fill(line)].join("\n"));
    // Exactly what a pipe holds on Linux.
    const full = list.map((list) => list.padEnd(65_536 - (Buffer.byteLength(list) - list.length)));
    const delivery = {
      cuts: fc.array(fc.nat(600_000), { maxLength: 6 }),
      pauses: fc.array(fc.constantFrom(0, 1, 30, 100), { minLength: 1, maxLength: 4 }),
    };
    const sent = (bytes: fc.Arbitrary<string>) => fc.record({ list: bytes, ...delivery });
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(sent(fc.oneof(list, fc.constant(""))), sent(full), sent(long)),
        async (lists) => {
          await Promise.all(
            lists.map(async ({ list, cuts, pauses }, index) => {
              const file = join(folder, `list-${index}.txt`);
              writeFileSync(file, list);
              const expected = await deckCommand(["--paste", file, "--parse-only"]);
              // The long list is more than two processes hold between them, so writing nearly
              // all of it ends only once the command reads. The rest then comes late.
              const pieces = index === 2 ? [Buffer.byteLength(list) - 1, ...cuts] : cuts;
              const waits = index === 2 ? pauses.map((pause) => pause + 30) : pauses;
              expect(await piped(Buffer.from(list), pieces, waits)).toEqual(expected);
            }),
          );
        },
      ),
      // Shrinking would start the command thousands of times.
      { ...runs(1), endOnFailure: true },
    );
  }, 60_000);
});

describe("npm run deck", () => {
  const SHOPS = ["test-one", "test-two", "test-three", "test-four", "test-five"];
  const CARDS = ["Shock", "Lightning Bolt", "Firebolt"];
  const FINISHES = ["nonfoil", "foil"] as const;
  const CONDITIONS = ["near_mint", "damaged"] as const;

  let database: TestDatabase;
  let printings: { id: string; name: string; set: string; number: string }[];
  let arrival = Date.UTC(2026, 0, 1);

  beforeAll(async () => {
    database = await openTestDatabase();
    // As the site sets it: compiling these statements can take longer than running them.
    await database.rows(sql`SET jit = off`);
    await resetShops(database);
    await resetScryfall(database);
    await loadShops(
      database.db,
      SHOPS.map((slug) => testShop(slug)),
    );
    await loadPrintings(database, searchLines);
    const names = sql.join(
      CARDS.map((card) => sql`${card}`),
      sql`, `,
    );
    printings = await database.rows(sql`SELECT scryfall_id AS id, name, set_code AS set,
        collector_number AS number FROM card_printing
      WHERE name IN (${names}) ORDER BY scryfall_id`);
  });
  afterAll(async () => {
    await resetShops(database);
    await resetScryfall(database);
    await database.close();
  });

  interface Listing {
    printing: number;
    finish: (typeof FINISHES)[number];
    condition: (typeof CONDITIONS)[number];
    quantity: number;
    price: string | null;
    madeUp: boolean;
  }
  // What a shop has sent: nothing yet, or its listings, which can be none.
  type Sent = "nothing yet" | Listing[];

  const listing: fc.Arbitrary<Listing> = fc.record({
    printing: fc.nat(20),
    finish: fc.constantFrom(...FINISHES),
    condition: fc.constantFrom(...CONDITIONS),
    quantity: fc.integer({ min: 1, max: 3 }),
    price: fc.constantFrom("0.35", "0.35", "2.00", null),
    madeUp: fc.boolean(),
  });
  const keyOf = ({ printing, finish, condition }: Listing) => {
    const { set, number } = printings[printing % printings.length]!;
    return `${set} ${number}, ${finish}, ${condition}`;
  };
  const sentBy: fc.Arbitrary<Sent> = fc.oneof(
    { weight: 1, arbitrary: fc.constant<Sent>("nothing yet") },
    { weight: 1, arbitrary: fc.constant<Sent>([]) },
    { weight: 3, arbitrary: fc.array(listing, { minLength: 1, maxLength: 5 }) },
  );
  const stock = fc.array(sentBy, { minLength: SHOPS.length, maxLength: SHOPS.length });
  type Wants = { card: string; quantity: number; printing?: number }[];
  const wants: fc.Arbitrary<Wants> = fc.uniqueArray(
    fc.record({
      card: fc.constantFrom(...CARDS),
      quantity: fc.integer({ min: 1, max: 4 }),
      // The printing its line names, if any. Exact mode counts only that one.
      printing: fc.option(fc.nat(20), { nil: undefined, freq: 2 }),
    }),
    { selector: ({ card }) => card, minLength: 1, maxLength: CARDS.length },
  );

  /** Replaces every shop's stock, and returns the listings kept of each. */
  async function load(stock: Sent[]): Promise<Map<string, Listing[] | undefined>> {
    await database.rows(sql`DELETE FROM stock_line`);
    await database.rows(sql`DELETE FROM dropped_stock_line`);
    await database.rows(sql`DELETE FROM stock_arrival`);
    const kept = new Map<string, Listing[] | undefined>();
    for (const [index, sent] of stock.entries()) {
      const shop = SHOPS[index]!;
      if (sent === "nothing yet") {
        kept.set(shop, undefined);
        continue;
      }
      const listings = [...new Map(sent.map((listing) => [keyOf(listing), listing])).values()];
      kept.set(shop, listings);
      for (const source of ["test", "made-up"]) {
        const lines = listings.filter(({ madeUp }) => madeUp === (source === "made-up"));
        if (source === "made-up" && lines.length === 0) continue;
        await writeShopStock(database.db, {
          shop,
          source,
          arrivedAt: new Date(++arrival),
          lines: lines.map(({ printing, finish, condition, quantity, price }) => ({
            scryfallId: printings[printing % printings.length]!.id,
            finish,
            condition,
            lang: "en",
            quantity,
            shopPrice: price,
          })),
        });
      }
    }
    return kept;
  }

  async function check(wants: Wants, options: string[] = []) {
    const file = join(folder, "deck.txt");
    const written = wants.map(({ card, quantity, printing }) => {
      const own = printings.filter(({ name }) => name === card);
      const named = printing === undefined ? undefined : own[printing % own.length];
      return `${quantity} ${card}${named ? ` (${named.set}) ${named.number}` : ""}`;
    });
    writeFileSync(file, written.join("\n"));
    const { exit, out, error } = await deckCommand(["--paste", file, ...options], database);
    expect({ exit, error }).toEqual({ exit: 0, error: "" });
    const lines = out.split("\n");
    return lines.slice(lines.indexOf("Shops, most copies covered first:") + 1);
  }

  const covers = (listings: Listing[], wants: Wants) =>
    wants.reduce((sum, { card, quantity }) => {
      const held = listings.filter(
        ({ printing }) => printings[printing % printings.length]!.name === card,
      );
      return (
        sum +
        Math.min(
          quantity,
          held.reduce((sum, { quantity }) => sum + quantity, 0),
        )
      );
    }, 0);

  it("says a shop covers none of the deck only when the shop has sent its stock", async () => {
    const seen = { nothingYet: 0, none: 0 };
    await fc.assert(
      fc.asyncProperty(stock, wants, async (stock, wants) => {
        const kept = await load(stock);
        const lines = await check(wants);
        const total = wants.reduce((sum, { quantity }) => sum + quantity, 0);
        let none = 0;
        for (const [shop, listings] of kept) {
          const line = lines.find((line) => line.startsWith(`  ${shop}: `));
          const covered = covers(listings ?? [], wants);
          if (listings === undefined) {
            expect(line).toBe(`  ${shop}: we do not have its stock yet`);
            seen.nothingYet++;
          } else if (covered === 0) {
            expect(line).toBeUndefined();
            none++;
          } else {
            const copies = total === 1 ? "1 copy" : `${total} copies`;
            expect(line).toContain(`: ${covered} of ${copies}`);
          }
        }
        if (none > 0) seen.none++;
        const others = lines.filter((line) => line.includes("more counted shop"));
        const shops =
          none === 1 ? "1 more counted shop covers" : `${none} more counted shops cover`;
        expect(others).toEqual(none === 0 ? [] : [`  ${shops} none`]);
      }),
      {
        ...runs(15),
        examples: [
          [
            ["nothing yet", [], "nothing yet", "nothing yet", "nothing yet"],
            [{ card: "Shock", quantity: 1 }],
          ],
        ],
      },
    );
    expect(Math.min(seen.nothingYet, seen.none)).toBeGreaterThan(0);
  });

  it("marks a shop with made-up stock, and each made-up listing it takes, and nothing else", async () => {
    const seen = { listings: 0, shopOnly: 0 };
    const madeUp = (card: string): Listing => ({
      printing: printings.findIndex(({ name }) => name === card),
      finish: "nonfoil",
      condition: "near_mint",
      quantity: 1,
      price: null,
      madeUp: true,
    });
    await fc.assert(
      fc.asyncProperty(
        stock,
        wants,
        fc.constantFrom("any", "exact"),
        fc.boolean(),
        async (stock, wants, mode, withLines) => {
          const kept = await load(stock);
          const lines = await check(wants, ["--mode", mode, ...(withLines ? ["--lines"] : [])]);
          let shop = "";
          let taken = 0;
          const holding = new Set<string>();
          const marked = new Set<string>();
          for (const line of lines) {
            const named = /^ {2}([a-z-]+): (?!we do not)/.exec(line)?.[1];
            if (named) {
              shop = named;
              const holds = kept.get(shop)!.some(({ madeUp }) => madeUp);
              expect(line.includes("includes made-up stock")).toBe(holds);
              if (holds) holding.add(shop);
            }
            // "2 of TST 1, foil, near_mint, en, $0.35 each, last updated …"
            const key = /^ {6}\d+ of (.+), en, /.exec(line)?.[1];
            if (key === undefined) continue;
            taken++;
            const listing = kept.get(shop)!.find((listing) => keyOf(listing) === key)!;
            expect(line.endsWith(", made-up stock")).toBe(listing.madeUp);
            if (listing.madeUp) marked.add(shop);
          }
          seen.listings += marked.size;
          if (withLines) seen.shopOnly += holding.size - marked.size;
          if (!withLines) expect(taken).toBe(0);
          else if (lines.some((line) => / of \d+ cop/.test(line))) expect(taken).toBeGreaterThan(0);
        },
      ),
      {
        ...runs(18),
        examples: [
          // One shop's only copy is made up. The other has a real copy, and a made-up
          // listing of a card the deck doesn't want.
          [
            [
              [madeUp("Shock")],
              [{ ...madeUp("Shock"), madeUp: false }, madeUp("Firebolt")],
              ...Array<Sent>(3).fill("nothing yet"),
            ],
            [{ card: "Shock", quantity: 1 }],
            "any",
            true,
          ],
        ],
      },
    );
    expect(seen.listings).toBeGreaterThan(0);
    expect(seen.shopOnly).toBeGreaterThan(0);
  });
});
