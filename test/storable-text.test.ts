// Text Postgres can't store never reaches a write. Postgres text and jsonb refuse U+0000,
// jsonb refuses half of a surrogate pair, and Node writes half a pair sent as text as
// U+FFFD without a word. Four fixes on Nov 29 (#792, #794, #797, #802) each closed one
// reader in its own way, so this checks what reaches the write, not how a reader stops it.
//
// For each reader that feeds a write: take a valid input, put each bad character into each
// string in it, one at a time, and run the reader. The reader must refuse the input (throw,
// or set the line aside as odd), or hand on only text Postgres can store. Fields a reader
// drops may hold anything.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writtenCards } from "@/db/written-cards";
import { deckListShape } from "@/lib/deck/deck-list";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { readTags, TagTally } from "@/lib/scryfall/tags";
import { parseShopFile } from "@/lib/shop-file";

const BAD = { "U+0000": "\0", "a lone high surrogate": "\uD800", "a lone low surrogate": "\uDC00" };
const UNSTORABLE = /[\0\p{Surrogate}]/u;
const REFUSED = Symbol("refused");
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Path = (string | number)[];

function* stringPaths(value: Json, path: Path = []): Generator<Path> {
  if (typeof value === "string") yield path;
  else if (Array.isArray(value))
    for (const [i, item] of value.entries()) yield* stringPaths(item, [...path, i]);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) yield* stringPaths(item, [...path, key]);
  }
}

const textAt = (value: Json, path: Path) =>
  path.reduce<Json>((inner, key) => (inner as Record<string | number, Json>)[key]!, value);

function withBad(value: Json, path: Path, bad: string): Json {
  const copy = structuredClone(value);
  let parent = copy as Record<string | number, Json>;
  for (const key of path.slice(0, -1)) parent = parent[key] as Record<string | number, Json>;
  const last = path.at(-1)!;
  const text = parent[last] as string;
  const middle = Math.ceil(text.length / 2);
  parent[last] = text.slice(0, middle) + bad + text.slice(middle);
  return copy;
}

// Where `value` holds a key or string Postgres can't store. A reader decodes what it sends
// as JSON first, as Postgres reads its escapes; other text is only text.
function unstorableAt(value: unknown, path = "(value)"): string | undefined {
  if (typeof value === "string") return UNSTORABLE.test(value) ? path : undefined;
  if (typeof value !== "object" || value === null) return undefined;
  for (const [key, inner] of Object.entries(value)) {
    if (UNSTORABLE.test(key)) return `${path}.${JSON.stringify(key)}`;
    const found = unstorableAt(inner, `${path}.${key}`);
    if (found) return found;
  }
  return undefined;
}

const dialect = new PgDialect();
const fixtures = new URL("./fixtures/", import.meta.url);
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "storable-text-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function firstLine(file: string): Json {
  return JSON.parse(readFileSync(new URL(file, fixtures), "utf8").split("\n")[0]!) as Json;
}

// Each reader that feeds a write: a valid input, and what the reader hands on toward
// Postgres (or REFUSED).
const READERS: { name: string; input: Json; read: (input: Json) => Promise<unknown> }[] = [
  {
    name: "shop file",
    input: [
      {
        slug: "test-downtown-games",
        name: "Test Downtown Games",
        street: "1 Test St",
        city: "Tulsa",
        state: "OK",
        postalCode: "74103",
        phone: "(918) 555-0100",
        website: "https://example.com/shop",
        location: { lat: 36.154, lng: -95.9928, source: "manual" },
        timeZone: "America/Chicago",
        inventoryRoute: "none",
        listed: true,
        hours: { mon: [], tue: [["12:00", "21:00"]], wed: [], thu: [], fri: [], sat: [], sun: [] },
        weeklyEvents: [
          {
            day: "fri",
            startsAt: "18:00",
            format: "commander",
            name: "Friday Night Magic",
            feeCents: 500,
            note: "Bring a deck",
          },
        ],
        scheduleCheckedOn: "2026-11-01",
      },
    ],
    read: async (input) => {
      try {
        return parseShopFile(input);
      } catch {
        return REFUSED;
      }
    },
  },
  {
    name: "deck list",
    input: {
      source: {
        kind: "moxfield",
        publicId: "abc123",
        name: "Test deck",
        format: "commander",
        visibility: "public",
      },
      entries: [
        {
          section: "main",
          quantity: 1,
          name: "Sol Ring",
          setCode: "cmm",
          collectorNumber: "410",
          lang: "en",
          finish: "nonfoil",
        },
        { section: "commander", quantity: 1, name: "Atraxa, Praetors' Voice" },
      ],
      leftOut: [{ kind: "unparsed-line", label: "line 3", detail: "1x ???" }],
    },
    // A deck isn't saved: its entries go to Postgres as the card lookup's parameters. Each
    // one the query casts to jsonb is JSON. The pattern knows the $n::jsonb spelling: a
    // lookup that casts another way needs its spelling added here.
    read: async (input) => {
      const deck = deckListShape.safeParse(input);
      if (!deck.success) return REFUSED;
      const { sql, params } = dialect.sqlToQuery(writtenCards(deck.data.entries));
      const json = new Set([...sql.matchAll(/\$(\d+)::(?:text::)?jsonb/g)].map(([, n]) => n));
      expect(json.size, "the card lookup sends a jsonb parameter").toBeGreaterThan(0);
      return params.map((param, i) =>
        json.has(String(i + 1)) ? JSON.parse(String(param)) : param,
      );
    },
  },
  {
    name: "card file",
    input: firstLine("scryfall/default-cards.jsonl"),
    // A printing is staged as jsonb.
    read: async (input) => {
      const result = processPrintingLine(JSON.stringify(input), 1);
      if (result.kind !== "printing") return result.kind === "odd" ? REFUSED : result;
      return {
        ...result,
        printing: { ...result.printing, json: JSON.parse(result.printing.json) },
      };
    },
  },
  {
    name: "tag file",
    input: (() => {
      const tag = firstLine("scryfall-tags/oracle-tags.jsonl") as { taggings: Json[] } & Record<
        string,
        Json
      >;
      return { ...tag, description: "A test description", taggings: tag.taggings.slice(0, 2) };
    })(),
    read: async (input) => {
      const path = join(dir, "oracle-tags.jsonl.gz");
      writeFileSync(path, gzipSync(`${JSON.stringify(input)}\n`));
      const tags: unknown[] = [];
      try {
        for await (const tag of readTags("function", path, new TagTally())) tags.push(tag);
      } catch {
        return REFUSED;
      }
      return tags.length === 0 ? REFUSED : tags;
    },
  },
];

describe("text Postgres can't store", () => {
  it.each(READERS)("$name: refused, or kept out of the write", async ({ name, input, read }) => {
    const valid = await read(input);
    expect(valid, `${name}: the valid input must be read`).not.toBe(REFUSED);
    expect(unstorableAt(valid), `${name}: the valid input must be storable`).toBeUndefined();

    const reached: string[] = [];
    let tried = 0;
    for (const path of stringPaths(input)) {
      for (const [label, bad] of Object.entries(BAD)) {
        tried += 1;
        const changed = withBad(input, path, bad);
        expect(textAt(changed, path), `${name}: ${path.join(".")} holds ${label}`).toContain(bad);
        const out = await read(changed);
        const at = out === REFUSED ? undefined : unstorableAt(out);
        if (at) reached.push(`${name}: ${label} in ${path.join(".")} reached the write at ${at}`);
      }
    }
    expect(tried).toBeGreaterThan(0);
    // The first few name the bug; the count says how wide it is.
    expect(
      reached.slice(0, 6),
      `${name}: ${reached.length} of ${tried} bad inputs reached the write`,
    ).toEqual([]);
  });

  it("takes plain text that looks like JSON as text", async () => {
    const shopFile = READERS.find(({ name }) => name === "shop file")!;
    const [shop] = shopFile.input as Record<string, Json>[];
    const out = await shopFile.read([{ ...shop, name: String.raw`{"literal":"\u0000"}` }]);
    expect(out).not.toBe(REFUSED);
    expect(unstorableAt(out)).toBeUndefined();
  });
});
