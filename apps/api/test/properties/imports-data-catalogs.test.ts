import { sql } from "drizzle-orm";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { replaceTypes } from "@/db/scryfall";
import { search } from "@/db/search/engine";
import type { HttpClient } from "@/lib/http-client";
import { fetchBulkListing, fetchTypeCatalogs } from "@/lib/scryfall/api";
import { resetScryfall } from "../db";
import { withTestDatabase } from "../import-helpers";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings } from "../search-fixtures";
import { runs } from "./runs";

// What Scryfall says outside its card file: the lists of types that t: matches whole, and
// the card file's address. Both are stored as text.

const database = withTestDatabase(resetScryfall);

// Written out: read from the import, a name left out there would be left out here too.
const CATALOGS = [
  "card-types",
  "supertypes",
  "artifact-types",
  "battle-types",
  "creature-types",
  "enchantment-types",
  "land-types",
  "planeswalker-types",
  "spell-types",
];

// Scryfall's API with these answers, by the last part of the address.
const answering = (answers: Record<string, unknown>): HttpClient => ({
  getJson: async (url) => {
    const answer = answers[url.split("/").at(-1)!];
    if (answer === undefined) throw new Error(`${url}: HTTP 404`);
    return answer;
  },
  getText: () => expect.unreachable("asked for a page"),
  getResponse: () => expect.unreachable("asked for a page"),
  getBytes: () => expect.unreachable("asked for a file"),
  download: () => expect.unreachable("asked for a file"),
});

// Half of a surrogate pair is stored as U+FFFD, and U+0000 is refused (#797).
const UNSTORABLE = ["\0", "\ud83d", "\udc09", "\udc09\ud83d"];
const STORABLE = ["\u{1f409}", "\ufffd", "\\ud83d", "Æ"];
const holds = (text: string, parts: string[]) => parts.some((part) => text.includes(part));
const canBeStored = (text: string) => !holds(text.replaceAll("\u{1f409}", ""), UNSTORABLE);

const typeName = fc.oneof(
  { weight: 12, arbitrary: fc.constantFrom("Desert", "Forest", "Elf", "ELF", "Time Lord") },
  { weight: 2, arbitrary: fc.constantFrom(...STORABLE).map((part) => `Gob${part}lin`) },
  { weight: 1, arbitrary: fc.constantFrom(...UNSTORABLE).map((part) => `Gob${part}lin`) },
  { weight: 1, arbitrary: fc.constantFrom("", " ", " Elf", "Elf ", "\tElf", null, 7, ["Elf"]) },
);
const isType = (name: unknown) =>
  typeof name === "string" && name !== "" && name.trim() === name && canBeStored(name);

describe("a type catalog", () => {
  it("is stored exactly as Scryfall sent it, or refused by its name before anything is saved", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...CATALOGS),
        fc.oneof(
          { weight: 3, arbitrary: fc.uniqueArray(typeName, { minLength: 1, maxLength: 5 }) },
          { weight: 1, arbitrary: fc.array(typeName, { maxLength: 6 }) },
          {
            weight: 1,
            arbitrary: fc
              .shuffledSubarray(["Desert", "Forest", "Elf"], { minLength: 1 })
              .map((names) => [...names, names[0]!]),
          },
        ),
        fc.constantFrom(0, 0, 0, 0, 0, 0, 0, 1, -1),
        async (catalog, data, miscounted) => {
          const good = { object: "catalog", total_values: 1, data: ["Bat"] };
          const answers = {
            ...Object.fromEntries(CATALOGS.map((name) => [name, good])),
            [catalog]: { object: "catalog", total_values: data.length + miscounted, data },
          };
          const reading = fetchTypeCatalogs(answering(answers));
          const fits =
            data.length > 0 &&
            data.every(isType) &&
            new Set(data).size === data.length &&
            miscounted === 0;
          if (!fits) {
            await expect(reading).rejects.toThrow(`Scryfall type catalog ${catalog}: `);
            return;
          }
          const counts = await replaceTypes(database.db, await reading);
          const stored = await database.rows<{ catalog: string; types: string[] }>(sql`
            SELECT catalog, array_agg(type) AS types FROM card_type GROUP BY catalog`);
          expect(new Map(stored.map((row) => [row.catalog, new Set(row.types)]))).toEqual(
            new Map(CATALOGS.map((name) => [name, new Set(name === catalog ? data : ["Bat"])])),
          );
          expect(counts).toEqual(
            Object.fromEntries(CATALOGS.map((name) => [name, name === catalog ? data.length : 1])),
          );
        },
      ),
      {
        ...runs(80),
        examples: [
          ["land-types", ["Desert", "Forest", "Desert"], 0],
          ["creature-types", ["Elf", "Gob\ud83dlin"], 0],
        ],
      },
    );
  });

  // Losing a whole catalog once failed no test (#432).
  it("makes t: match each of its types whole, and a word of no catalog anywhere in the type line", async () => {
    // Vowels, then a letter of the catalog's own: no type lies inside another's words.
    const stem = fc.string({ unit: fc.constantFrom(..."aeiou"), minLength: 5, maxLength: 7 });
    const place = fc.constantFrom(
      (type: string) => type,
      (type: string) => `${type} Creature`,
      (type: string) => `Legendary Creature — ${type}`,
      (type: string) => `Land — Gate ${type} // Sorcery`,
    );
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(...CATALOGS.map(() => stem)),
        place,
        place,
        fc.constantFrom("Capital", "lower", "UPPER"),
        fc.nat(CATALOGS.length - 1),
        async (stems, wholeIn, longerIn, spelling, shortened) => {
          await resetScryfall(database);
          const types = stems.map((letters, i) => `${letters}${"bcdfhjkmp"[i]!}z`);
          const spelled = types.map((type) => {
            if (spelling === "UPPER") return type.toUpperCase();
            return spelling === "lower" ? type : type[0]!.toUpperCase() + type.slice(1);
          });
          await loadPrintings(
            database,
            spelled.flatMap((type, i) => [
              printing(2 * i, `Whole ${i}`, wholeIn(type)),
              printing(2 * i + 1, `Longer ${i}`, longerIn(`${type}ling`)),
            ]),
          );
          const answers = CATALOGS.map((name, i) => [
            name,
            { object: "catalog", total_values: 1, data: [spelled[i]!] },
          ]);
          const read = await fetchTypeCatalogs(answering(Object.fromEntries(answers)));
          await replaceTypes(database.db, read);

          const found: Record<string, string[]> = {};
          for (const [i, name] of CATALOGS.entries()) found[name] = await cardsOf(types[i]!);
          expect(found).toEqual(
            Object.fromEntries(CATALOGS.map((name, i) => [name, [`Whole ${i}`]])),
          );
          expect(await cardsOf(types[shortened]!.slice(0, -1))).toEqual([
            `Longer ${shortened}`,
            `Whole ${shortened}`,
          ]);
        },
      ),
      runs(3),
    );
  });
});

const printing = (n: number, name: string, typeLine: string) =>
  syntheticPrinting(n, { oracle_id: syntheticId(1000 + n), name, type_line: typeLine });

async function cardsOf(type: string): Promise<string[]> {
  const result = await search(database.db, {
    text: `t:${type} include:extras include:unstocked`,
  });
  if (!result.ok) throw new Error(`t:${type}: refused (${result.message})`);
  return result.cards.map(({ name }) => name).sort();
}

describe("the address of Scryfall's card file", () => {
  it("is stored exactly as Scryfall sent it, or refused before it is asked for", async () => {
    const part = fc.constantFrom("a", "-", "%20", ...STORABLE, ...UNSTORABLE);
    await fc.assert(
      fc.asyncProperty(fc.array(part, { maxLength: 5 }), async (parts) => {
        const address = `https://data.scryfall.io/${parts.join("")}.jsonl.gz`;
        const listing = {
          type: "default_cards",
          updated_at: "2026-10-28T09:05:49.381+00:00",
          jsonl_download_uri: address,
          compressed_size: 1,
        };
        const reading = fetchBulkListing(answering({ default_cards: listing }), "default_cards");
        if (!canBeStored(address)) {
          await expect(reading).rejects.toThrow(/^Scryfall bulk listing: jsonl_download_uri/);
          return;
        }
        const { jsonl_download_uri: read } = await reading;
        const [stored] = await database.rows(sql`SELECT ${read}::text AS address`);
        expect(stored).toEqual({ address });
      }),
      { ...runs(80), examples: [[["a", "\ud83d"]]] },
    );
  });
});
