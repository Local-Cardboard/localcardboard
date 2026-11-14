import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const dir = "test/fixtures/mtgjson";

// Real rows from MTGJSON's csv/ folder (Oct 28, 2026), cut down to the printings in
// test/fixtures/scryfall: every provider's prices for them, and their ID rows.
// Header first.
const read = (name: string) => readFileSync(`${dir}/${name}`, "utf8").trim().split("\n");
export const priceLines: string[] = read("cardPrices.csv");
export const cardIdentifierLines: string[] = read("cardIdentifiers.csv");
export const tokenIdentifierLines: string[] = read("tokenIdentifiers.csv");

export const FIXTURE_DATE = "2026-10-28";
export const TCGPLAYER_ROWS = 37;
export const PRICE_ROWS = 149;
export const IDENTIFIER_ROWS = 24;

// MTGJSON's IDs for some fixture printings. Multi-face printings have one per face.
export const uuids = {
  bolt: "6ca7af0b-4b6a-59ba-90be-6da4f62bcff1",
  fireIce: ["0ad9df53-068e-5bbd-9a83-d0dc4168ce6e", "d6bfcef0-7cb3-5651-b110-0e6ff432a887"],
  delver: ["ba2cd594-ce42-589e-b166-5509ab0cd60f", "88d06769-564f-5474-a0a4-50b95b409224"],
  weatherTheStorm: "89201a00-004d-5c31-8ec3-22aa29955cc4",
  // Kemba's Outfitter: digital-only, so not in our catalogue.
  digital: "e1e2da76-29ff-5c7b-a13e-cc0b1564a5d6",
  // In no ID list.
  unknown: "99999999-9999-5999-8999-999999999999",
} as const;

// TCGplayer's prices for the fixture printings on Oct 28, 2026, read off the file
// by hand: Scryfall ID → finish → price.
export const expectedPrices: Record<string, Record<string, string>> = {
  "0003aa31-d42e-4972-9fb9-086aefe29a2c": { nonfoil: "13.18", foil: "14.37" }, // Birds of Paradise
  "000225fc-9bc3-4eb3-905e-02c19c873b0b": { nonfoil: "0.25" }, // Fell Beast's Shriek (art card)
  "014027c4-7f9d-4096-b308-ea4be574c0d4": { nonfoil: "0.22", foil: "0.32" }, // Skyclave Cleric
  "014c0557-11b8-49da-8486-0dd14b919338": { nonfoil: "14.53" }, // Elspeth emblem
  "018830b2-dff9-45f3-9cc2-dc5b2eec0e54": { nonfoil: "4.51" }, // Jinnie Fay (reversible)
  "02f960f2-1324-4d48-bab7-c46b836a8907": { nonfoil: "1.42", foil: "2.45", etched: "2.54" }, // Weather the Storm
  "039c20ab-13c4-426a-888c-9093340a85a0": { nonfoil: "0.26", foil: "0.32" }, // Merchant of the Vale
  "076f934b-a244-45f1-bcb3-7c5e882e9911": { nonfoil: "0.27" }, // Knight token
  "0900e494-962d-48c6-8e78-66a489be4bb2": { nonfoil: "1.61", foil: "1.38" }, // Hanweir Garrison
  "11bf83bb-c95b-4b4f-9a56-ce7a1816307a": { nonfoil: "0.31", foil: "2.11" }, // Delver of Secrets
  "3279314f-d639-4489-b2ab-3621bb3ca64b": { nonfoil: "0.17", foil: "0.20" }, // Forest
  "33a8e5b9-6bfb-4ff2-a16d-3168a5412807": { nonfoil: "0.40", foil: "3.14" }, // Jushi Apprentice
  "e768c957-3a1f-42f5-853a-96942f645df5": { nonfoil: "1.02", foil: "6.89" }, // Lightning Bolt
  "f98f4538-5b5b-475d-b98f-49d01dae6f04": { nonfoil: "3.46", foil: "60.00" }, // Fire // Ice
};
export const EXPECTED_PRICES = 25;

// One cardPrices.csv row. Defaults to a TCGplayer retail paper price.
export function priceRow(row: {
  uuid: string;
  price: string;
  finish?: string;
  date?: string;
  provider?: string;
  listing?: string;
  game?: string;
  currency?: string;
}): string {
  return [
    row.finish ?? "normal",
    row.currency ?? "USD",
    row.date ?? FIXTURE_DATE,
    row.game ?? "paper",
    row.price,
    row.provider ?? "tcgplayer",
    row.listing ?? "retail",
    row.uuid,
  ].join(",");
}

// One row of an ID list (cardIdentifiers.csv, tokenIdentifiers.csv), under the fixture
// file's header: the MTGJSON ID and its Scryfall ID, every other column empty.
export function identifierRow(row: { uuid: string; scryfallId: string }): string {
  const header = cardIdentifierLines[0]!.split(",");
  return header
    .map((column) => (column === "uuid" || column === "scryfallId" ? row[column] : ""))
    .join(",");
}

// The fixture price file with every date changed, as MTGJSON's next build would be.
export function pricesOn(date: string, lines = priceLines): string[] {
  return lines.map((l) => l.replace(`,${FIXTURE_DATE},`, `,${date},`));
}

// Writes `lines` as `<name>.gz` in a fresh temp folder; call `cleanup` after.
export async function gzFile(name: string, lines: string[]) {
  const folder = await mkdtemp(join(tmpdir(), "lcb-mtgjson-"));
  const path = join(folder, `${name}.gz`);
  await writeFile(path, gzipSync(lines.join("\n") + "\n"));
  return { path, cleanup: () => rm(folder, { recursive: true, force: true }) };
}

export interface FakeMtgjsonState {
  date: string;
  version: string;
  prices: string[];
  cardIdentifiers: string[];
  tokenIdentifiers: string[];
  // Serve a checksum that doesn't match the price file.
  badPriceChecksum?: boolean;
}

export interface FakeRequest {
  url: string;
  userAgent: string | null;
  accept: string | null;
}

const BASE = "https://mtgjson.com/api/v5";

// A fetch that answers like MTGJSON's file server, from `state`. Change `state`
// between runs to simulate the next day's build.
export function fakeMtgjson(overrides: Partial<FakeMtgjsonState> = {}) {
  const state: FakeMtgjsonState = {
    date: FIXTURE_DATE,
    version: `5.3.0+${FIXTURE_DATE.replaceAll("-", "")}`,
    prices: priceLines,
    cardIdentifiers: cardIdentifierLines,
    tokenIdentifiers: tokenIdentifierLines,
    ...overrides,
  };
  const requests: FakeRequest[] = [];
  const gz = (lines: string[]) => gzipSync(lines.join("\n") + "\n");
  const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const files = (): Record<string, Buffer> => ({
    "csv/cardPrices.csv.gz": gz(state.prices),
    "csv/cardIdentifiers.csv.gz": gz(state.cardIdentifiers),
    "csv/tokenIdentifiers.csv.gz": gz(state.tokenIdentifiers),
  });

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({ url, userAgent: headers.get("user-agent"), accept: headers.get("accept") });
    const path = url.startsWith(`${BASE}/`) ? url.slice(BASE.length + 1) : "";
    if (path === "Meta.json") {
      const meta = { date: state.date, version: state.version };
      return Response.json({ meta, data: meta });
    }
    const all = files();
    if (path.endsWith(".sha256") && all[path.slice(0, -7)]) {
      const file = path.slice(0, -7);
      const bytes =
        file.includes("Prices") && state.badPriceChecksum ? Buffer.from("x") : all[file]!;
      return new Response(`${sha256(bytes)}\n`);
    }
    if (all[path]) return new Response(new Uint8Array(all[path]));
    return new Response("not found", { status: 404 });
  };

  return { state, requests, fetch };
}
