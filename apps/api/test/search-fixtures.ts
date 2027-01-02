import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import type { Condition, Finish } from "@/db/schema";
import { cardName, refreshCardNames } from "@/db/card-names";
import { rebuildFromPrintings, replaceTypes } from "@/db/scryfall";
import { loadShops } from "@/db/shops";
import { type ShopStockLine, writeShopStock } from "@/db/stock";
import { createHttpClient } from "@/lib/http-client";
import { importPrices } from "@/lib/mtgjson/import";
import { processPrintingLine } from "@/lib/scryfall/printings";
import type { TypeCatalogs } from "@/lib/scryfall/api";
import { importScryfall } from "@/lib/scryfall/import";
import { setShape, TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import { importTagFile } from "@/lib/scryfall/tag-import";
import { TAG_FILES } from "@/lib/scryfall/tags";
import { resetScryfall, resetShops, type TestDatabase } from "./db";
import { testShop } from "./fixtures";
import {
  cardIdentifierLines,
  fakeMtgjson,
  identifierRow,
  priceLines,
  priceRow,
  tokenIdentifierLines,
} from "./mtgjson-fixtures";
import {
  fakeScryfall,
  fixtureTypeCatalogs,
  ids,
  line as scryfallLine,
  syntheticId,
} from "./scryfall-fixtures";
import { fakeScryfallTags } from "./tag-fixtures";

// 24 real printings for name search, colours, mana and stats (#55–#57).
export const searchLines: string[] = jsonLines("test/fixtures/search/printings.jsonl");

// 4 more real printings for the stats words (#56).
export const statsLines: string[] = jsonLines("test/fixtures/search/stats.jsonl");

// 8 more real printings for the mana cost and devotion words (#57).
export const manaLines: string[] = jsonLines("test/fixtures/search/mana.jsonl");

// 10 more real printings for the type line and text words (#39).
export const textLines: string[] = jsonLines("test/fixtures/search/text.jsonl");

// 12 more real printings for the set, rarity, format and date words (#40).
export const setsLines: string[] = jsonLines("test/fixtures/search/sets.jsonl");

// Sets from Scryfall's set list for setsLines and a few with no printing here (#167).
export const setListLines: string[] = jsonLines("test/fixtures/search/set-list.jsonl");

// 24 more real printings for the words on who drew a printing and how it looks (#41).
export const lookLines: string[] = jsonLines("test/fixtures/search/look.jsonl");

// 17 more real printings for the is: words (#43).
export const criteriaLines: string[] = jsonLines("test/fixtures/search/criteria.jsonl");

// 2 more real printings for has:related (#97).
export const relatedLines: string[] = jsonLines("test/fixtures/search/related.jsonl");

// 16 more real printings for the layout words (#85).
export const layoutLines: string[] = jsonLines("test/fixtures/search/layouts.jsonl");

// A made-up reversible card whose sides are different cards, so its printing has no
// oracle ID: Mechtitan's reversible printing (sld 1969, in layoutLines)
// with its back given another card's oracle ID. No real printing is one (Nov 4, 2026).
export const TWO_CARD_REVERSIBLE_ID = syntheticId(189);
const MECHTITAN = "Mechtitan // Mechtitan";
export function twoCardReversibleLine(): string {
  const mechtitan = layoutLines.find((line) => fixturePrinting(line).name === MECHTITAN)!;
  const [front, back] = (JSON.parse(mechtitan) as { card_faces: object[] }).card_faces;
  const otherCard = { ...back, oracle_id: "22222222-2222-4222-8222-222222222222" };
  return editedLine(mechtitan, 189, { card_faces: [front, otherCard] });
}

// 23 more real printings for the is: words that follow the type line (#87).
export const typeRuleLines: string[] = jsonLines("test/fixtures/search/type-rules.jsonl");

// 2 more real printings for the representative printing's pick (#164).
export const representativeLines: string[] = jsonLines("test/fixtures/search/representative.jsonl");

// 9 more real printings for how t: matches a type Scryfall knows (#101).
export const typeWordLines: string[] = jsonLines("test/fixtures/search/type-words.jsonl");

// 7 real printings, a pair for each type catalog no other search test covers (#432).
export const typeCatalogLines: string[] = jsonLines("test/fixtures/search/type-catalogs.jsonl");
// 4 real printings for the types a card's rules text gives it (#102).
export const rulesTypeLines: string[] = jsonLines("test/fixtures/search/rules-types.jsonl");
// 14 real printings for the kinds-of-set words (#90).
export const setKindLines: string[] = jsonLines("test/fixtures/search/set-kinds.jsonl");
export const setKindSetLines: string[] = jsonLines("test/fixtures/search/set-kinds-sets.jsonl");

// One more real printing for the picture words (#93).
export const pictureLines: string[] = jsonLines("test/fixtures/search/picture.jsonl");

// 4 more real printings for the frame and border is: words (#94).
export const frameLines: string[] = jsonLines("test/fixtures/search/frames.jsonl");

// 23 more real printings for the stat and mana is: words (#88).
export const statManaRuleLines: string[] = jsonLines("test/fixtures/search/stat-mana-rules.jsonl");

// 23 real printings for the commander-role words (#130).
export const commanderRoleLines: string[] = jsonLines("test/fixtures/search/commander-roles.jsonl");

// 21 real printings for the card-shape words (#131).
export const cardShapeLines: string[] = jsonLines("test/fixtures/search/card-shapes.jsonl");

// 15 real printings for the printing nicknames (#132).
export const printingNicknameLines: string[] = jsonLines(
  "test/fixtures/search/printing-nicknames.jsonl",
);

// 6 real printings for the lists and flags (#89).
export const flagLines: string[] = jsonLines("test/fixtures/search/flags.jsonl");

// 9 more real printings for the extras hidden by default (#98).
export const extrasLines: string[] = jsonLines("test/fixtures/search/extras.jsonl");
export const extrasSetLines: string[] = jsonLines("test/fixtures/search/extras-sets.jsonl");

// Card-name autocomplete's test cards (npm run eval:suggest -- --write-cards): a real
// printing, trimmed, of each card the golden list's answers name, with their sets.
export const suggestCardLines: string[] = jsonLines("test/fixtures/suggest-cards.jsonl");
export const suggestSetLines: string[] = jsonLines("test/fixtures/suggest-sets.jsonl");

function jsonLines(path: string): string[] {
  return readFileSync(path, "utf8").trim().split("\n");
}

// The fixture printing of `name`, in `set` when the card has several.
export function searchLine(name: string, set?: string): string {
  const found = searchLines.filter((line) => {
    const printing = JSON.parse(line) as { name: string; set: string };
    return printing.name === name && (set === undefined || printing.set === set);
  });
  if (found.length !== 1) throw new Error(`${found.length} fixture printings of ${name} ${set}`);
  return found[0]!;
}

// A made-up printing: `base` with a new Scryfall ID and collector number, and
// `changes` on top. A key set to undefined is left out. One moved to another set names
// that set's ID too (setIdOf), as a printing's own set is the one its ID names.
export function editedLine(base: string, n: number, changes: Record<string, unknown>): string {
  const movedSet = typeof changes.set === "string" ? { set_id: setIdOf(changes.set) } : {};
  return JSON.stringify({
    ...(JSON.parse(base) as Record<string, unknown>),
    id: syntheticId(n),
    collector_number: `s${n}`,
    ...movedSet,
    ...changes,
  });
}

let fixtureSetIds: Map<string, string> | undefined;

// The ID of the fixture set with this code, or for a code no fixture set has, one made
// from the code, which a made-up set of that code takes as its own.
export function setIdOf(code: string): string {
  fixtureSetIds ??= new Map(
    readdirSync("test/fixtures", { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith("-sets.jsonl") || path.endsWith("set-list.jsonl"))
      .flatMap((path) => jsonLines(`test/fixtures/${path}`))
      .map((line) => JSON.parse(line) as { code: string; id: string })
      .map((set) => [set.code, set.id]),
  );
  const hex = Buffer.from(code).toString("hex").padStart(12, "0").slice(-12);
  return fixtureSetIds.get(code) ?? `00000000-0000-4000-a000-${hex}`;
}

// A made-up set that goes by its code, with `changes` on top.
export const setLine = (code: string, changes: Record<string, unknown> = {}): string =>
  JSON.stringify({
    ...(JSON.parse(setListLines[0]!) as Record<string, unknown>),
    id: setIdOf(code),
    code,
    name: code,
    arena_code: undefined,
    mtgo_code: undefined,
    ...changes,
  });

// Loads a snapshot of sets and printings by running the Scryfall import through the fake
// Scryfall, with Scryfall's type catalogs (#426): printings, sets, keywords, types and
// digital-only printings are what the import stores. The digital-only printings are lines
// of the same card file (#427). Every printing must be kept but those: a line the import
// would skip, as an odd record or as not in paper, fails the load, as does a digital line
// the import keeps.
export async function importSnapshot(
  database: TestDatabase,
  snapshot: { sets?: string[]; printings: string[]; digitalPrintings?: string[] },
): Promise<void> {
  const digital = snapshot.digitalPrintings ?? [];
  const fake = fakeScryfall({
    lines: [...snapshot.printings, ...digital],
    sets: (snapshot.sets ?? []).map((line) => JSON.parse(line) as Record<string, unknown>),
  });
  const client = createHttpClient({
    fetch: fake.fetch,
    sleep: async () => {},
  });
  const outcome = await importScryfall({ db: database.db, client });
  if (outcome.status !== "succeeded") {
    throw new Error(
      `fixture snapshot: ${outcome.status === "failed" ? outcome.error : "unchanged"}`,
    );
  }
  const { digitalSkipped = 0, oddRecords = [] } = outcome.counts;
  const skipped = [
    ...(digitalSkipped !== digital.length
      ? [`${digitalSkipped} not in paper, of ${digital.length} digital lines`]
      : []),
    ...(oddRecords.length > 0 ? [JSON.stringify(oddRecords)] : []),
  ];
  if (skipped.length > 0) {
    throw new Error(`fixture printings the Scryfall import skipped: ${skipped.join("; ")}`);
  }
}

// Loads printings the way the Scryfall import keeps them: each must pass its shape check,
// and only the stored object goes in. Then the save's own derived steps run on them
// (#427): kw: knows the keywords of the printings held and of `digital`, the
// digital-only printings, which the print counts read too; t: knows Scryfall's type
// catalogs. Each call's digital-only printings replace an earlier call's, as a card
// file's do.
export async function loadPrintings(
  database: TestDatabase,
  lines: string[],
  { digital = [] }: { digital?: string[] } = {},
): Promise<void> {
  const kept = lines.map((line, i) => {
    const result = processPrintingLine(line, i + 1);
    if (result.kind !== "printing")
      throw new Error(`fixture line ${i + 1}: ${JSON.stringify(result)}`);
    return result.printing.json;
  });
  const skipped = digital.map((line, i) => {
    const result = processPrintingLine(line, i + 1);
    if (result.kind !== "digital")
      throw new Error(`fixture digital line ${i + 1}: ${JSON.stringify(result)}`);
    return result;
  });
  if (kept.length > 0) {
    const rows = sql.join(
      kept.map((json) => sql`(${json}::text::jsonb)`),
      sql`, `,
    );
    await database.rows(sql`INSERT INTO card_printing (data) VALUES ${rows}`);
  }
  await rebuildFromPrintings(database.db, {
    digitalKeywords: new Set(skipped.flatMap((result) => result.keywords)),
    digitalPrintings: skipped.map((result) => result.printing),
    oddIds: [],
  });
  await replaceTypes(
    database.db,
    Object.fromEntries(
      Object.entries(fixtureTypeCatalogs).map(([catalog, { data }]) => [catalog, data]),
    ) as TypeCatalogs,
  );
  await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
}

// Loads sets the way the Scryfall import keeps them: each must pass its shape check.
export async function loadSets(database: TestDatabase, lines: string[]): Promise<void> {
  const kept = lines.map((line) => JSON.stringify(setShape.parse(JSON.parse(line))));
  const rows = sql.join(
    kept.map((json) => sql`(${json}::text::jsonb)`),
    sql`, `,
  );
  await database.rows(sql`INSERT INTO card_set (data) VALUES ${rows}`);
}

// A real digital-only printing whose one keyword, Specialize, only digital printings list.
export const digitalKeywordLines: string[] = jsonLines(
  "test/fixtures/search/digital-only-keywords.jsonl",
);

// The Scryfall ID of the fixture printing of `name`, in `set` when it has several.
export function printingId(name: string, set?: string): string {
  return (JSON.parse(searchLine(name, set)) as { id: string }).id;
}

// The origin for distance and radius checks.
export const testPoint = { lat: 36.154, lng: -95.9928 };

// The ten-mile radius includes the downtown and midtown shops and excludes Oklahoma City.
export const testArea = { place: testPoint, miles: 10 };

// Test shops, by how far each is from the test point in a straight line.
export const testShops = [
  // About 0.7 miles.
  testShop("test-downtown", {
    name: "Test Downtown Games",
    location: { lat: 36.1539, lng: -95.9808, source: "manual" },
  }),
  // About 5.6 miles.
  testShop("test-midtown", {
    name: "Test Midtown Cards",
    location: { lat: 36.0742, lng: -95.9839, source: "manual" },
  }),
  // About 98 miles.
  testShop("test-oklahoma-city", {
    name: "Test OKC Collectibles",
    city: "Oklahoma City",
    location: { lat: 35.4676, lng: -97.5164, source: "manual" },
  }),
  // Downtown, but not listed.
  testShop("test-unlisted", {
    name: "Test Unlisted Hobby",
    listed: false,
    location: { ...testPoint, source: "manual" },
  }),
];

export interface TestStockLine {
  shop: string;
  scryfallId: string;
  finish?: Finish;
  condition?: Condition;
  lang?: string;
  // Null when the shop says only whether it has the printing.
  quantity?: number | null;
  // Only for a line with no count; with one, the count decides.
  inStock?: boolean;
  shopPrice?: string | null;
}

// Writes made-up stock lines through the stock module, from the source "test", one
// shop's whole stock at a time (only tests and the dev seeder write made-up stock). Each shop is named by slug; by default a line is one Near Mint English
// nonfoil copy at $1.00. Each call replaces the named shops' earlier test stock: it
// arrives after the last call's, even in the same millisecond. Gives the
// time it arrived.
let lastArrival = 0;
export async function loadStock(database: TestDatabase, lines: TestStockLine[]): Promise<Date> {
  lastArrival = Math.max(Date.now(), lastArrival + 1);
  const arrivedAt = new Date(lastArrival);
  for (const shop of new Set(lines.map((line) => line.shop))) {
    const shopLines = lines.filter((line) => line.shop === shop);
    await writeShopStock(database.db, {
      shop,
      source: "test",
      arrivedAt,
      lines: shopLines.map((line): ShopStockLine => {
        const quantity = line.quantity === undefined ? 1 : line.quantity;
        return {
          scryfallId: line.scryfallId,
          finish: line.finish ?? "nonfoil",
          condition: line.condition ?? "near_mint",
          lang: line.lang ?? "en",
          shopPrice: line.shopPrice === undefined ? "1.00" : line.shopPrice,
          ...(quantity === null ? { inStock: line.inStock ?? true } : { quantity }),
        };
      }),
    });
  }
  return arrivedAt;
}

// Every test shop with a website of its own, the search printings, and a Lightning Bolt (LEA)
// in stock at Downtown.
export async function loadShopsWithStock(database: TestDatabase, shopPrice?: string) {
  await resetShops(database);
  await resetScryfall(database);
  const shops = testShops.map((entry) => ({ ...entry, website: `https://${entry.slug}.example/` }));
  await loadShops(database.db, shops);
  await loadPrintings(database, searchLines);
  await refreshCardNames(database.db);
  const scryfallId = printingId("Lightning Bolt", "lea");
  await loadStock(database, [{ shop: "test-downtown", scryfallId, shopPrice }]);
}

// One nonfoil, near mint, English copy at $1.00, with `changes` on top.
export const stockLine = (scryfallId: string, changes: object = {}) =>
  ({
    scryfallId,
    finish: "nonfoil",
    condition: "near_mint",
    lang: "en",
    shopPrice: "1.00",
    quantity: 1,
    ...changes,
  }) as ShopStockLine;

// Marks printings missing, as the Scryfall import does when Scryfall stops listing
// them. The full card database has none (Oct 30, 2026), so only a
// fixture can show one.
export async function markMissing(database: TestDatabase, scryfallIds: string[]): Promise<void> {
  const ids = sql.join(
    scryfallIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await database.rows(
    sql`UPDATE card_printing SET missing_since = '2026-10-30' WHERE scryfall_id IN (${ids})`,
  );
  await database.rows(sql`SELECT pg_stat_force_next_flush()`);
  await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
}

// 21 real printings for the kinds of promo (#91).
export const promoKindLines: string[] = jsonLines("test/fixtures/search/promo-kinds.jsonl");

// 6 real printings for Universes Beyond and the special foils (#92).
export const specialFoilLines: string[] = jsonLines("test/fixtures/search/special-foils.jsonl");

// 24 real printings for is:default and is:atypical (#95).
export const defaultLines: string[] = jsonLines("test/fixtures/search/default.jsonl");
export const defaultSetLines: string[] = jsonLines("test/fixtures/search/default-sets.jsonl");

// 2 real printings for the copy words (#107).
export const copyLines: string[] = jsonLines("test/fixtures/search/copies.jsonl");

// The Scryfall ID of the one printing of `name` among `lines`.
export function idIn(lines: string[], name: string): string {
  const found = lines
    .map((line) => JSON.parse(line) as { id: string; name: string })
    .filter((printing) => printing.name === name);
  if (found.length !== 1) throw new Error(`${found.length} fixture printings of ${name}`);
  return found[0]!.id;
}

export interface TestMarketPrice {
  scryfallId: string;
  finish: Finish;
  price: string;
}

// Loads TCGplayer market prices, one per printing and finish, by running the price import
// through the fake MTGJSON (#428): each printing gets a made-up MTGJSON ID and a row in
// the card ID list, and each price a row in the price file, so only what the import stores
// goes in. A price the import wouldn't store, in a finish the
// printing doesn't come in, say, fails the load. Skip empty files because the
// importer rejects files without TCGplayer prices.
export async function loadPrices(database: TestDatabase, prices: TestMarketPrice[]): Promise<void> {
  if (prices.length === 0) return;
  const printings = [...new Set(prices.map((p) => p.scryfallId))];
  const fake = fakeMtgjson({
    prices: [
      priceLines[0]!,
      ...prices.map((p) =>
        priceRow({
          uuid: mtgjsonId(p.scryfallId),
          finish: MTGJSON_FINISH[p.finish],
          price: p.price,
        }),
      ),
    ],
    cardIdentifiers: [
      cardIdentifierLines[0]!,
      ...printings.map((scryfallId) => identifierRow({ uuid: mtgjsonId(scryfallId), scryfallId })),
    ],
    tokenIdentifiers: [tokenIdentifierLines[0]!],
  });
  const outcome = await importPrices({
    db: database.db,
    client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
  });
  if (outcome.status !== "succeeded") {
    throw new Error(`fixture prices: ${outcome.status === "failed" ? outcome.error : "unchanged"}`);
  }
  const { oddRecords } = outcome.counts;
  const stored = await database.rows<{ scryfall_id: string; finish: Finish }>(
    sql`SELECT scryfall_id, finish FROM card_price`,
  );
  const storedPairs = new Set(stored.map((row) => `${row.scryfall_id} ${row.finish}`));
  const refused = prices
    .filter((p) => !storedPairs.has(`${p.scryfallId} ${p.finish}`))
    .map((p) => `${p.finish} ${p.scryfallId}`);
  const problems = [...refused, ...oddRecords.map((record) => JSON.stringify(record))];
  if (problems.length > 0) {
    throw new Error(
      `fixture prices the price import refused (a printing not loaded, or a finish it doesn't come in): ${problems.join("; ")}`,
    );
  }
}

// MTGJSON's finish words, by Scryfall's.
const MTGJSON_FINISH: Record<Finish, string> = {
  nonfoil: "normal",
  foil: "foil",
  etched: "etched",
};

// A made-up MTGJSON ID for a fixture printing, the same every time: a version 5 UUID, as
// MTGJSON's are, from the Scryfall ID.
function mtgjsonId(scryfallId: string): string {
  const hex = createHash("sha1").update(scryfallId).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

// A small tag tree for the tag words (#117–#122), tagging
// searchLines' printings. Made up, with Scryfall's own slugs, labels and aliases where a
// later ticket searches one. Each tag is its own entry, so a ticket can add tags or
// taggings without touching the others'. A tagging is a card's name in searchLines (its
// oracle ID for a function tag; for an art tag its picture, `#1` for its back face's),
// or an ID we hold no printing of, as the tag files carry.
export interface TestTag {
  id: string;
  kind: TagKind;
  slug: string;
  // The slug, as most of Scryfall's labels are, unless given.
  label?: string;
  aliases?: string[];
  // The broader tags of the same kind, by slug; the child tags follow from these.
  parents?: string[];
  taggings?: string[];
}

// An oracle ID no printing in the fixtures has.
const UNHELD_ORACLE_ID = "11111111-1111-4111-8111-111111111111";

export const testTags: TestTag[] = [
  // Function tags. A three-level chain, each level tagged: removal > burn > flashback-burn.
  { id: syntheticId(9001), kind: "function", slug: "removal", taggings: ["Abrupt Decay"] },
  {
    id: syntheticId(9002),
    kind: "function",
    slug: "burn",
    parents: ["removal"],
    // Lightning Bolt's two printings, and not Emeritus of Conflict // Lightning Bolt, a
    // card of its own with a face of that name.
    taggings: ["Lightning Bolt", "Shock", "Fire // Ice", UNHELD_ORACLE_ID],
  },
  {
    id: syntheticId(9003),
    kind: "function",
    slug: "flashback-burn",
    parents: ["burn"],
    taggings: ["Firebolt"],
  },
  // A parent with no taggings of its own, as on Scryfall (Scryfall's IDs).
  {
    id: "22aee825-b6ba-4175-8056-5f88fce1205a",
    kind: "function",
    slug: "sacrifice-matters",
    label: "sacrifice matters",
    aliases: ["synergy-sacrifice", "thank you for your sacrifice"],
  },
  {
    id: "af82f37d-a37d-4363-8c1c-6be4fbe1830f",
    kind: "function",
    slug: "synergy-sacrifice-self",
    parents: ["sacrifice-matters"],
    taggings: ["Westvale Abbey // Ormendahl, Profane Prince"],
  },
  // No taggings and no children.
  { id: syntheticId(9004), kind: "function", slug: "typal-eye" },
  // Tag names (#120): Scryfall's charm, with its alias modal-1/3, and a made-up tag with
  // an accented label and a non-Latin alias, which no function tag on Scryfall has.
  {
    id: "661d86a1-780b-49a1-8f2b-bb1222f61bba",
    kind: "function",
    slug: "charm",
    aliases: ["modal-1/3"],
    taggings: ["Fire // Ice"],
  },
  {
    id: syntheticId(9301),
    kind: "function",
    slug: "ninjutsu-matters",
    label: "ninjútsu matters",
    aliases: ["忍術"],
    taggings: ["Agents of HYDRA"],
  },

  // For child tags (#119). Two paths from two-paths down to one tag, as a tag on
  // Scryfall can have up to 10 parents.
  { id: syntheticId(9201), kind: "function", slug: "two-paths" },
  { id: syntheticId(9202), kind: "function", slug: "two-paths-left", parents: ["two-paths"] },
  { id: syntheticId(9203), kind: "function", slug: "two-paths-right", parents: ["two-paths"] },
  {
    id: syntheticId(9204),
    kind: "function",
    slug: "two-paths-bottom",
    parents: ["two-paths-left", "two-paths-right"],
    taggings: ["Shock"],
  },
  // A loop, which Scryfall's files don't hold: each is the other's parent.
  {
    id: syntheticId(9205),
    kind: "function",
    slug: "loop-a",
    parents: ["loop-b"],
    taggings: ["Aether Vial"],
  },
  {
    id: syntheticId(9206),
    kind: "function",
    slug: "loop-b",
    parents: ["loop-a"],
    taggings: ["Azorius Signet"],
  },

  // Art tags. animal > mammal > squirrel, animal untagged, as on Scryfall.
  { id: syntheticId(9101), kind: "art", slug: "animal" },
  {
    id: syntheticId(9102),
    kind: "art",
    slug: "mammal",
    parents: ["animal"],
    taggings: ["Ulvenwald Captive // Ulvenwald Abomination#1"],
  },
  {
    id: syntheticId(9103),
    kind: "art",
    slug: "squirrel",
    aliases: ["chipmunk"],
    parents: ["mammal"],
    taggings: ["Sprouting Thrinax"],
  },
  // A slug a function tag has too.
  { id: syntheticId(9104), kind: "art", slug: "burn", taggings: ["Boltwing Marauder"] },
  {
    id: "c75bcfff-b06a-4a73-92d0-c425f0546696",
    kind: "art",
    slug: "doppelganger",
    label: "doppelgänger",
    taggings: ["Glint-Eye Nephilim"],
  },
  {
    id: "4b766a07-b141-4cf0-a853-129e9a828d32",
    kind: "art",
    slug: "zettai-ryoiki",
    aliases: ["絶対領域"],
    taggings: ["Agent Venom"],
  },
  // Two tags whose names are the same once hyphens are dropped.
  { id: syntheticId(9105), kind: "art", slug: "sundial", taggings: ["Aether Vial"] },
  { id: syntheticId(9106), kind: "art", slug: "sun-dial", taggings: ["Azorius Signet"] },
  // No taggings and no children (Scryfall's ID).
  { id: "4798a711-5c1a-458d-9211-055207e5d0fe", kind: "art", slug: "zircon" },

  // For art tags (#118): one of a card's two pictures, Lightning Bolt lea's, the first
  // of its printings in searchLines, and not m11's.
  { id: syntheticId(9401), kind: "art", slug: "lightning-bolt-art", taggings: ["Lightning Bolt"] },
  // An alias with an apostrophe, as on Scryfall (made-up ID).
  {
    id: syntheticId(9402),
    kind: "art",
    slug: "kolaghan-clan",
    aliases: ["kolaghan's clan"],
    taggings: ["Boltwing Marauder"],
  },
];

// Loads tags and their taggings through the tag import and the fake Scryfall (#429), as
// the nightly run does: each tag a line of its kind's tag file, its child tags following
// from the file's child lists, and each tagging found in `lines`. A kind with no tags
// has no file, as the import fails a file that holds none. Throws if the import skips a
// tag, so a fixture it refuses is fixed rather than tested on.
export async function importTags(
  database: TestDatabase,
  tags: TestTag[],
  lines: string[],
): Promise<void> {
  const fileLines = (kind: TagKind) =>
    tags.filter((tag) => tag.kind === kind).map((tag) => tagFileLine(tag, tags, lines));
  const fake = fakeScryfallTags({ oracle_tags: fileLines("function"), art_tags: fileLines("art") });
  const client = createHttpClient({
    fetch: fake.fetch,
    sleep: async () => {},
  });
  for (const kind of TAG_KINDS) {
    if (!tags.some((tag) => tag.kind === kind)) continue;
    const outcome = await importTagFile({ kind, db: database.db, client });
    if (outcome.status !== "succeeded") {
      throw new Error(
        `fixture ${kind} tags: ${outcome.status === "failed" ? outcome.error : "unchanged"}`,
      );
    }
    if (outcome.counts.oddRecords.length > 0) {
      throw new Error(
        `fixture ${kind} tags the tag import skipped: ${JSON.stringify(outcome.counts.oddRecords)}`,
      );
    }
  }
}

// A test tag as a line of Scryfall's tag file of its kind: its parents and children by
// ID, the children those tags of its kind that name it a parent.
function tagFileLine(tag: TestTag, tags: TestTag[], lines: string[]): string {
  const sameKind = tags.filter((other) => other.kind === tag.kind);
  const idOf = (slug: string) => {
    const found = sameKind.find((other) => other.slug === slug);
    if (!found) throw new Error(`no test ${tag.kind} tag ${slug}`);
    return found.id;
  };
  const { lineType, taggedColumn } = TAG_FILES[tag.kind];
  return JSON.stringify({
    object: "tag",
    id: tag.id,
    label: tag.label ?? tag.slug,
    slug: tag.slug,
    type: lineType,
    description: null,
    parent_ids: (tag.parents ?? []).map(idOf),
    child_ids: sameKind
      .filter((child) => child.parents?.includes(tag.slug))
      .map((child) => child.id),
    aliases: tag.aliases ?? [],
    taggings: (tag.taggings ?? []).map((target) => ({
      [taggedColumn]: taggedId(tag.kind, target, lines),
    })),
  });
}

export function tagId(kind: TagKind, slug: string): string {
  const found = testTags.find((tag) => tag.kind === kind && tag.slug === slug);
  if (!found) throw new Error(`no ${kind} test tag ${slug}`);
  return found.id;
}

// The oracle or illustration ID a test tagging names.
export function taggedId(kind: TagKind, target: string, lines: string[]): string {
  if (/^[0-9a-f-]{36}$/.test(target)) return target;
  const [name, face] = target.split("#");
  const found = lines
    .map((line) => JSON.parse(line) as TaggedPrinting)
    .find((printing) => printing.name === name);
  if (!found) throw new Error(`no fixture printing of ${name}`);
  const front = found.illustration_id ?? found.card_faces?.[0]?.illustration_id;
  const picture = face === undefined ? front : found.card_faces?.[Number(face)]?.illustration_id;
  const id = kind === "function" ? found.oracle_id : picture;
  if (!id) throw new Error(`no ${kind} tagging target in ${target}`);
  return id;
}

interface TaggedPrinting {
  name: string;
  oracle_id?: string;
  illustration_id?: string;
  card_faces?: { illustration_id?: string }[];
}

// 19 real printings for the words about a card's printing history (#42).
export const historyLines: string[] = jsonLines("test/fixtures/search/history.jsonl");

// The history cards' names, as search shows them.
export const SHIVAN = "Shivan Dragon";
export const LANDING = "Legion's Landing // Adanto, the First Fort";
export const WHITEOUT = "Whiteout";
export const HAG = "Brine Hag";

// What the history tests read of a fixture line.
interface FixturePrinting {
  id: string;
  name: string;
  set: string;
  collector_number: string;
}

export const fixturePrinting = (line: string) => JSON.parse(line) as FixturePrinting;

// A fixture line's printing as "name set number", as everyPrinting (search-data.ts)
// gives it.
export function shown(line: string): string {
  const printing = fixturePrinting(line);
  return `${printing.name} ${printing.set} ${printing.collector_number}`;
}

// The Scryfall ID of the history fixture printing in `set` at collector number `number`.
export function historyId(set: string, number: string): string {
  const found = historyLines
    .map(fixturePrinting)
    .find((printing) => printing.set === set && printing.collector_number === number);
  if (!found) throw new Error(`no history fixture printing ${set} ${number}`);
  return found.id;
}

// The 16 sets of historyLines' printings, for in: (#124).
export const historySetLines: string[] = jsonLines("test/fixtures/search/history-sets.jsonl");

// The print counts read digital-only printings too (#166), from what the Scryfall import
// keeps of them, so they are lines of the card file (#427). These are real ones, from
// Scryfall's card file (Nov 1, 2026), kept as our import stores a printing (without
// prices and purchase links), of the history cards and 2 more: Shivan Dragon's 4 on
// Magic Online and Arena, in prm (twice), me4 and j21, digital sets all; Whiteout's in
// me2; Mardu Hateblade's ktk 16y, on Arena alone, in a paper set; and Acid Rain's in
// me4. Brine Hag's is made up, a variation as Grafted Identity mid 57† is on Arena.
export const historyDigitalLines: string[] = [
  ...jsonLines("test/fixtures/search/digital-only-history.jsonl"),
  brineHagOnArena(),
];

function brineHagOnArena(): string {
  const paper = historyLines.find((line) => fixturePrinting(line).name === HAG)!;
  return editedLine(paper, 166, {
    digital: true,
    games: ["arena"],
    variation: true,
    variation_of: fixturePrinting(paper).id,
  });
}

// The paper printings of Mardu Hateblade and Acid Rain, and the ktk set.
export const digitalHistoryLines: string[] = jsonLines(
  "test/fixtures/search/digital-history.jsonl",
);
export const digitalHistorySetLines: string[] = jsonLines(
  "test/fixtures/search/digital-history-sets.jsonl",
);
export const HATEBLADE = "Mardu Hateblade";
export const ACID_RAIN = "Acid Rain";

// 2 more real printings and their sets for in: (#42 review).
export const planechaseLines: string[] = jsonLines("test/fixtures/search/planechase.jsonl");
export const planechaseSetLines: string[] = jsonLines("test/fixtures/search/planechase-sets.jsonl");

// 7 more real printings for the first-print words (#125).
export const firstPrintLines: string[] = jsonLines("test/fixtures/search/first-prints.jsonl");

// 15 more real printings for the new: words (#126).
export const newPrintingLines: string[] = jsonLines("test/fixtures/search/new-printings.jsonl");

// 8 real printings for the land nicknames (#127).
export const landListLines: string[] = jsonLines("test/fixtures/search/land-lists.jsonl");

// The complete page for an unstocked search, in the default name order.
export function matchingPrintings(...printingIds: string[]) {
  return {
    ok: true,
    warnings: [],
    total: printingIds.length,
    leftOut: 0,
    page: 1,
    cards: printingIds.map((scryfallId) => ({ printing: { scryfallId } })),
  };
}

// The mana tests already have Shock, Wasteland and Kitchen Finks. The daemon's
// suggestion fixtures omit produced_mana and need all six printings.
const shock = searchLine("Shock");
const wasteland = searchLine("Wasteland");
const finks = manaLines.find((row) => fixturePrinting(row).name === "Kitchen Finks")!;
const jinnie = scryfallLine(ids.reversible);
const ishgard = typeRuleLines.find((row) => fixturePrinting(row).name.startsWith("Ishgard,"))!;
const plargg = statManaRuleLines.find((row) => fixturePrinting(row).name.startsWith("Plargg,"))!;
export const manaFaceLines = [ishgard, jinnie, plargg];
export const daemonManaLines = [shock, wasteland, finks, ...manaFaceLines];

// The empty filter checks that every intended printing is eligible on each path.
function manaCases(group: string, matches: Record<string, string[]>) {
  const base = `(${group}) include:unstocked unique:prints`;
  return Object.entries(matches).map(([term, rows]) => ({
    text: term ? `${term} ${base}` : base,
    expected: matchingPrintings(...rows.map((row) => fixturePrinting(row).id)),
  }));
}

export const manaSearches = {
  produced: manaCases("!shock or !wasteland", {
    "": [shock, wasteland],
    "produces<0": [],
    "produces<=0": [shock],
    "produces!=0": [wasteland],
  }),
  costs: manaCases("ishgard or jinniefay or !wasteland", {
    "": [ishgard, jinnie, wasteland],
    "m<{W}": [wasteland],
    "m<={W}": [wasteland],
    "m={R/G}{G}{G/W}": [jinnie],
    "m={3}{W}{W}": [ishgard],
    "mv=0": [ishgard, wasteland],
  }),
  permanents: manaCases("ishgard or !kitchenfinks or plargg", {
    "": [ishgard, finks, plargg],
    "devotion:{W}": [finks, plargg],
    "devotion<{W}": [ishgard, plargg],
  }),
  hybrid: manaCases("jinniefay or !kitchenfinks", {
    "": [jinnie, finks],
    "devotion={G/W}{G/W}": [finks],
    "devotion<={G/W}{G/W}": [finks],
    "devotion={R/W}{R/W}": [jinnie, finks],
  }),
};
