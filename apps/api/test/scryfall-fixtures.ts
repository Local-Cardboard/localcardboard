import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { TYPE_CATALOGS, type TypeCatalogName } from "@/lib/scryfall/api";

const dir = "test/fixtures/scryfall";

// 18 real lines from Scryfall's Default Cards file (Oct 28, 2026), picked for awkward
// cases: 16 paper printings, one digital-only printing and one brand-new preview that
// Scryfall hadn't listed for any game yet. Prices are still in them, as in the real
// file.
export const fixtureLines: string[] = readFileSync(`${dir}/default-cards.jsonl`, "utf8")
  .trim()
  .split("\n");

// The sets those printings belong to, one of them digital-only, and the full symbol list.
export const fixtureSetList = JSON.parse(readFileSync(`${dir}/sets.json`, "utf8")) as {
  data: Record<string, unknown>[];
};
export const fixtureSymbolList = JSON.parse(readFileSync(`${dir}/symbology.json`, "utf8")) as {
  data: Record<string, unknown>[];
};

// Scryfall's type catalogs as it answered them (Nov 1, 2026), by name: the types t:
// matches whole (research note §2, "t: and the types Scryfall knows"). 561 types in
// all; Communicator joined the artifact types after Oct 31.
export interface TypeCatalog {
  object: "catalog";
  uri: string;
  total_values: number;
  data: string[];
}
export const fixtureTypeCatalogs = Object.fromEntries(
  TYPE_CATALOGS.map((name) => [
    name,
    JSON.parse(readFileSync(`${dir}/catalogs/${name}.json`, "utf8")) as TypeCatalog,
  ]),
) as Record<TypeCatalogName, TypeCatalog>;

export const ids = {
  bolt: "e768c957-3a1f-42f5-853a-96942f645df5",
  split: "f98f4538-5b5b-475d-b98f-49d01dae6f04",
  transform: "11bf83bb-c95b-4b4f-9a56-ce7a1816307a",
  reversible: "018830b2-dff9-45f3-9cc2-dc5b2eec0e54",
  token: "076f934b-a244-45f1-bcb3-7c5e882e9911",
  etched: "02f960f2-1324-4d48-bab7-c46b836a8907",
  japaneseOnly: "00177fcf-92af-475a-a7f5-11ab645388a5",
  noTcgplayer: "04ab3fa9-13b2-42da-bdf7-1df93e4e3e08",
  digital: "001f2658-9631-4ae8-a83b-3e922e243481",
  notInPaper: "445de44d-8af9-4ea3-b165-9e8eb8939820",
} as const;

export const PAPER_PRINTINGS = 16;
export const PAPER_SETS = 16;
export const SYMBOLS = 84;

export function line(id: string): string {
  const found = fixtureLines.find((candidate) => candidate.includes(`"id":"${id}"`));
  if (!found) throw new Error(`no fixture printing ${id}`);
  return found;
}

export function syntheticId(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

// A made-up paper printing, cloned from Lightning Bolt with a new ID and number,
// and `changes` on top.
export function syntheticPrinting(n: number, changes: Record<string, unknown> = {}): string {
  const bolt = JSON.parse(line(ids.bolt)) as Record<string, unknown>;
  return JSON.stringify({
    ...bolt,
    id: syntheticId(n),
    set: "m11",
    collector_number: `s${n}`,
    ...changes,
  });
}

// `count` made-up paper printings, cloned from Lightning Bolt with new IDs and numbers.
export function syntheticLines(count: number, seed = 0): string[] {
  return Array.from({ length: count }, (_, i) => syntheticPrinting(seed + i));
}

export interface FakeScryfallState {
  lines: string[];
  sets: Record<string, unknown>[];
  symbols: Record<string, unknown>[];
  updatedAt: string;
  // Each type catalog's answer, by name.
  catalogs: Record<string, unknown>;
  // Split the set list over two pages, as Scryfall may.
  pagedSets?: boolean;
  // How many cards a page of Scryfall's search holds. Its search answers every query
  // with every line, in order.
  cardsPerPage: number;
}

export interface FakeRequest {
  url: string;
  userAgent: string | null;
  accept: string | null;
}

// A fetch that answers like Scryfall's API and file host, from `state`.
// Change `state` between runs to simulate a new day's data.
export function fakeScryfall(overrides: Partial<FakeScryfallState> = {}) {
  const state: FakeScryfallState = {
    lines: fixtureLines,
    sets: fixtureSetList.data,
    symbols: fixtureSymbolList.data,
    updatedAt: "2026-10-28T09:05:49.381+00:00",
    catalogs: fixtureTypeCatalogs,
    cardsPerPage: 175,
    ...overrides,
  };
  const requests: FakeRequest[] = [];
  const fileUri = () =>
    `https://data.scryfall.io/default-cards/default-cards-${state.updatedAt.slice(0, 10)}.jsonl.gz`;
  const file = () => gzipSync(state.lines.join("\n") + "\n");

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({ url, userAgent: headers.get("user-agent"), accept: headers.get("accept") });
    const json = (body: unknown) => Response.json(body);
    const half = Math.ceil(state.sets.length / 2);

    if (url === "https://api.scryfall.com/bulk-data/default_cards") {
      return json({
        object: "bulk_data",
        type: "default_cards",
        updated_at: state.updatedAt,
        jsonl_download_uri: fileUri(),
        compressed_size: file().length,
      });
    }
    if (url === "https://api.scryfall.com/sets") {
      return state.pagedSets
        ? json({
            object: "list",
            has_more: true,
            next_page: "https://api.scryfall.com/sets?page=2",
            data: state.sets.slice(0, half),
          })
        : json({ object: "list", has_more: false, data: state.sets });
    }
    if (url === "https://api.scryfall.com/sets?page=2") {
      return json({ object: "list", has_more: false, data: state.sets.slice(half) });
    }
    if (url === "https://api.scryfall.com/symbology") {
      return json({ object: "list", has_more: false, data: state.symbols });
    }
    if (url.startsWith("https://api.scryfall.com/cards/search?")) {
      const page = Number(new URL(url).searchParams.get("page") ?? "1");
      const size = state.cardsPerPage;
      return json({
        object: "list",
        total_cards: state.lines.length,
        has_more: page * size < state.lines.length,
        data: state.lines.slice((page - 1) * size, page * size).map((line) => JSON.parse(line)),
      });
    }
    const catalog = /^https:\/\/api\.scryfall\.com\/catalog\/([a-z-]+)$/.exec(url)?.[1];
    if (catalog && catalog in state.catalogs) return json(state.catalogs[catalog]);
    if (url === fileUri()) return new Response(file());
    return new Response("not found", { status: 404 });
  };

  return { state, requests, fetch };
}
