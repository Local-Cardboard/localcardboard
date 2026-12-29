import { gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach } from "vitest";
import type { ImportFlags } from "@/db/import-run";
import type { ImportDb } from "@/db/staging";
import { createHttpClient } from "@/lib/http-client";
import { checkRulings, importRulings } from "@/lib/scryfall/rulings";
import { importSetSymbols } from "@/lib/scryfall/set-symbols";
import { resetScryfall } from "./db";
import { withTestDatabase } from "./import-helpers";
import { fixtureSetList, syntheticId } from "./scryfall-fixtures";

/** A test database without sets, printings, symbols, rulings or runs before each test. */
export function withEmptyImports() {
  const database = withTestDatabase();
  beforeAll(() => resetScryfall(database));
  // Truncating every table before each test would take longer than most of these tests.
  beforeEach(async () => {
    await database.rows(sql`DO $$ BEGIN
      DELETE FROM card_printing; DELETE FROM card_set; DELETE FROM set_symbol;
      DELETE FROM card_rulings; DELETE FROM import_run; END $$`);
  });
  return database;
}

const SYMBOL_FOLDER = "https://svgs.scryfall.io/sets/";
export const symbolAddress = (name: string) => `${SYMBOL_FOLDER}${name}.svg?1`;
const SVG_HEADERS = { "Content-Type": "image/svg+xml" };
const someSet = fixtureSetList.data.find((set) => set.code === "m11")!;

/** A made-up set for each symbol address, as Scryfall's set list writes one. */
export const setsWithSymbols = (addresses: string[]) =>
  addresses.map((icon_svg_uri, i) =>
    JSON.stringify({ ...someSet, id: syntheticId(100 + i), code: `t${i}`, icon_svg_uri }),
  );

export const symbolReply = (svg: BodyInit) => new Response(svg, { headers: SVG_HEADERS });
export const noSuchSymbol = () => new Response("no", { status: 404 });
export const drawing = (shape: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg"><path d="${shape}"/></svg>`;

/** Runs the set symbol import against a made-up symbol host and lists the names it asks for. */
export function fakeSymbolHost(
  db: ImportDb,
  answer: (name: string) => Response | Promise<Response>,
) {
  const asked: string[] = [];
  const fetch = async (input: string | URL | Request) => {
    const name = String(input).slice(SYMBOL_FOLDER.length).split(".")[0]!;
    asked.push(name);
    return answer(name);
  };
  const client = createHttpClient({ fetch, sleep: async () => {} });
  return { asked, load: (force = false) => importSetSymbols({ db, client, force }) };
}

const RULINGS_FILE = "https://data.scryfall.io/rulings/rulings.jsonl.gz";

/** One line of Scryfall's rulings file. */
export const rulingLine = (
  oracle_id: string,
  comment: string,
  { source = "wotc", published_at = "2024-01-01" } = {},
) => JSON.stringify({ object: "ruling", oracle_id, source, published_at, comment });

/** Enough other cards with one ruling each that losing one card stays under the brake. */
export const otherRulings = (count = 40) =>
  Array.from({ length: count }, (_, i) => rulingLine(syntheticId(1000 + i), `Other ${i}.`));

/**
 * Runs the rulings import against a made-up file host. Each load names its file's day.
 * `asked` lists the addresses asked for.
 */
export function fakeRulingsHost(db: ImportDb) {
  let day = 0;
  const asked: string[] = [];
  const clientFor = (lines: readonly string[]) => {
    const file = gzipSync(lines.join("\n") + "\n");
    const listing = {
      object: "bulk_data",
      type: "rulings",
      updated_at: new Date(Date.UTC(2026, 9, 1 + day)).toISOString().replace("Z", "+00:00"),
      jsonl_download_uri: RULINGS_FILE,
      compressed_size: file.length,
    };
    const fetch = async (input: string | URL | Request) => {
      asked.push(String(input));
      return String(input) === RULINGS_FILE ? new Response(file) : Response.json(listing);
    };
    return createHttpClient({ fetch, sleep: async () => {} });
  };
  return {
    asked,
    load(onDay: number, lines: readonly string[], flags: ImportFlags = {}) {
      day = onDay;
      return importRulings({ db, client: clientFor(lines), ...flags });
    },
    check: (lines: readonly string[]) => checkRulings(clientFor(lines)),
  };
}
