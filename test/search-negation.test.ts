import { beforeEach, describe, expect, it } from "vitest";
import { WORD_GROUPS } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { readSearch } from "@/lib/search/reader";
import { everyBuiltListedValue, searchWords } from "@/lib/search/words";
import { database, everyPrinting, searchData } from "./search-data";
import {
  copyLines,
  criteriaLines,
  editedLine,
  fixturePrinting,
  idIn,
  layoutLines,
  loadPrices,
  loadStock,
  lookLines,
  manaLines,
  printingId,
  searchLines,
  setListLines,
  setsLines,
  statsLines,
  testShops,
  testTags,
  textLines,
  TWO_CARD_REVERSIBLE_ID,
  twoCardReversibleLine,
} from "./search-fixtures";

// A condition that is null for a printing or copy finds it neither way
// (docs/agents/search-words.md, "Otherwise never null"), as -is:meldpart (#546),
// -oracleid:/-is:related (#568) and back-only flavour names (#664) did.

function uniqueLines(lines: string[]): string[] {
  const seen = new Set<string>();
  return lines.filter((line) => {
    const { id } = fixturePrinting(line);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// Two-faced printing with a flavour name on its back face alone, so flavorName.front is
// null while flavorName.folded matches "bolt" (#664).
function backFlavorNameLine(): string {
  const delver = criteriaLines.find((line) => line.includes("Delver of Secrets"))!;
  const [front, back] = (JSON.parse(delver) as { card_faces: Record<string, unknown>[] })
    .card_faces;
  return editedLine(delver, 991, {
    card_faces: [front, { ...back, flavor_name: "Back-Only Bolt" }],
  });
}

const fixtures = uniqueLines([
  ...searchLines,
  ...statsLines,
  ...manaLines,
  ...textLines,
  ...setsLines,
  ...lookLines,
  ...criteriaLines,
  ...layoutLines,
  ...copyLines,
  twoCardReversibleLine(),
  backFlavorNameLine(),
]);

// Copy words that return NEEDS_A_COPY on the printing side: without a copy, neither the
// term nor its negation matches.
const NEEDS_COPY_WORDS = new Set(["shop", "shopprice"]);

// Probes for every built non-display search word that takes values outside
// everyBuiltListedValue(), exercising plain, quoted, regex and stat-comparison forms.
const FREE_WORD_PROBES: Record<string, string[]> = {
  name: ["bolt", "name:bolt", '"bolt"', '"a"', '!"Lightning Bolt"', "name:/bolt/"],
  c: ["c:r", "c=r", "c>=rg", "c:c", "c:m", "c=2"],
  id: ["id:r", "id=r", "id<=rg", "id:c"],
  m: ["m:R", "m>=RR", "m:{G/W}"],
  mv: ["mv:1", "mv>2", "mv:even", "mv=pow"],
  devotion: ["devotion:r", "devotion>=rr"],
  produces: ["produces:w", "produces=wu", "produces:c"],
  pow: ["pow:2", "pow>tou", "pow:*"],
  tou: ["tou:2", "tou>=pow"],
  pt: ["pt:4", "pt>mv"],
  loy: ["loy:3", "loy>=mv"],
  t: ["t:creature", "t:/creature/"],
  o: ["o:draw", "o:/draw/"],
  fo: ["fo:flying", "fo:/flying/"],
  kw: ["kw:flying"],
  ft: ["ft:fire", "ft:/fire/"],
  s: ["s:m11", "s:m11,zen"],
  cn: ["cn:100", "cn>50", 'cn:"15b"', "cn:tou"],
  oracleid: ["oracleid:4457ed35-7c10-48c8-9776-456485fdf070"],
  b: ["b:zen"],
  g: ["g:ecl"],
  edhrec: ["edhrec<1000", "edhrec>tou"],
  year: ["year:2020", "year>2015"],
  date: ["date>2020-01-01", "date:zen"],
  a: ["a:avon"],
  artists: ["artists:2", "artists>1"],
  wm: ["wm:orzhov"],
  border: ["border:black"],
  prints: ["prints>1"],
  sets: ["sets>1"],
  paperprints: ["paperprints>1"],
  papersets: ["papersets>1"],
  illustrations: ["illustrations>1"],
  in: ["in:zen", "in:core", "in:paper", "in:rare"],
  art: ["art:squirrel"],
  function: ["function:burn"],
  lang: ["lang:en", "lang:ja", "lang:any"],
  usd: ["usd<5", "usd>tou"],
  usdfoil: ["usdfoil<5", "usdfoil>tou"],
  shopprice: ["shopprice<5", "shopprice>tou"],
  shop: ["shop:test-downtown"],
};

const COMPARABLE_LISTED_PROBES: Record<string, string[]> = {
  r: ["r>uncommon", "r<=rare"],
};

const COPY_WORD_PROBES: Record<string, string[]> = {
  foil: ["is:foil"],
  nonfoil: ["is:nonfoil"],
  etched: ["is:etched"],
  lang: ["lang:en", "lang:ja", "lang:any"],
  usd: ["usd<5", "usd>tou"],
  shopprice: ["shopprice<5", "shopprice>tou"],
  shop: ["shop:test-downtown"],
};

// Not the display options: each comes after a broader search, as one finds nothing alone.
const listedTerms = everyBuiltListedValue().filter((text) => !text.includes(" "));

function expectSingleTerms(probes: Record<string, string[]>): void {
  for (const probe of Object.values(probes).flat()) {
    const reading = readSearch(probe);
    expect(reading.ok, probe).toBe(true);
    if (reading.ok) expect(reading.terms, probe).toHaveLength(1);
  }
}

describe("negation coverage", () => {
  it("probes every built non-display free-value search word as a single term", () => {
    const freeWords = Object.entries(searchWords)
      .filter(([, spec]) => {
        if (spec.kind === "display-option" || spec.noData) return false;
        const hasBuiltListed = Object.values(spec.values ?? {}).some(
          (value) => value.built && !value.noData,
        );
        return Boolean(spec.built && (!hasBuiltListed || spec.otherValues));
      })
      .map(([word]) => word)
      .sort();
    expect(Object.keys(FREE_WORD_PROBES).sort()).toEqual(freeWords);
    expectSingleTerms(FREE_WORD_PROBES);
  });

  it("probes every listed word that accepts ordering comparisons as a single term", () => {
    const comparable = Object.entries(searchWords)
      .filter(([, spec]) => {
        if (spec.kind === "display-option" || spec.noData || spec.otherValues) return false;
        const hasBuiltListed = Object.values(spec.values ?? {}).some(
          (value) => value.built && !value.noData,
        );
        if (!hasBuiltListed) return false;
        return !spec.comparisons || spec.comparisons.some((c) => c !== ":" && c !== "=");
      })
      .map(([word]) => word)
      .sort();
    expect(Object.keys(COMPARABLE_LISTED_PROBES).sort()).toEqual(comparable);
    expectSingleTerms(COMPARABLE_LISTED_PROBES);
  });

  it("probes every copy word's pair condition as a single term", () => {
    const copyWords = WORD_GROUPS.flatMap((group) => [
      ...Object.keys(group.copyConditions ?? {}),
      ...Object.keys(group.copyIsWords ?? {}),
    ]).sort();
    expect(Object.keys(COPY_WORD_PROBES).sort()).toEqual(copyWords);
    expectSingleTerms(COPY_WORD_PROBES);
  });
});

describe("a search term and its negation", () => {
  searchData({
    sets: setListLines,
    printings: fixtures,
    tags: testTags,
    control: "Lightning Bolt",
  });

  beforeEach(async () => {
    await loadShops(database.db, testShops);
    await loadPrices(database, [
      { scryfallId: printingId("Shock"), finish: "nonfoil", price: "1.00" },
      { scryfallId: printingId("Boltwing Marauder"), finish: "nonfoil", price: "3.00" },
      { scryfallId: printingId("Lightning Bolt", "m11"), finish: "foil", price: "12.00" },
      { scryfallId: idIn(copyLines, "Swords to Plowshares"), finish: "etched", price: "8.00" },
    ]);
  });

  it("together find every printing once for every listed value", async () => {
    const every = await everyPrinting("-is:contentwarning");
    const broken: string[] = [];
    for (const text of listedTerms) {
      const found = [...(await everyPrinting(text)), ...(await everyPrinting(`-${text}`))];
      if (found.sort().join("\n") !== every.join("\n")) broken.push(text);
    }
    expect(broken).toEqual([]);
  }, 60_000);

  it("together find every printing once for every free-value and comparable search word", async () => {
    const every = await everyPrinting("-is:contentwarning", { expectNoWarnings: true });
    const broken: string[] = [];
    const probes = [
      ...Object.entries(FREE_WORD_PROBES)
        .filter(([word]) => !NEEDS_COPY_WORDS.has(word))
        .flatMap(([, terms]) => terms),
      ...Object.values(COMPARABLE_LISTED_PROBES).flat(),
    ];
    for (const text of probes) {
      const found = [
        ...(await everyPrinting(text, { expectNoWarnings: true })),
        ...(await everyPrinting(`-${text}`, { expectNoWarnings: true })),
      ];
      if (found.sort().join("\n") !== every.join("\n")) broken.push(text);
    }
    expect(broken).toEqual([]);
  }, 60_000);

  it("matches nothing unstocked for words that need a copy, negated or not", async () => {
    const probes = [...NEEDS_COPY_WORDS].flatMap((word) => FREE_WORD_PROBES[word]!);
    for (const text of probes) {
      expect(await everyPrinting(text, { expectNoWarnings: true }), text).toEqual([]);
      expect(await everyPrinting(`-${text}`, { expectNoWarnings: true }), `-${text}`).toEqual([]);
    }
  });

  // One copy per stocked printing so pair and NOT(pair) partition the stocked rows.
  it("together find every stocked copy once for every copy word's pair condition", async () => {
    await loadStock(database, [
      {
        shop: "test-downtown",
        scryfallId: printingId("Shock"),
        finish: "nonfoil",
        lang: "en",
        shopPrice: null,
      },
      {
        shop: "test-downtown",
        scryfallId: printingId("Lightning Bolt", "m11"),
        finish: "foil",
        lang: "en",
        shopPrice: "2.00",
      },
      {
        shop: "test-downtown",
        scryfallId: idIn(copyLines, "Swords to Plowshares"),
        finish: "etched",
        lang: "ja",
        shopPrice: "10.00",
      },
      {
        shop: "test-downtown",
        scryfallId: printingId("Boltwing Marauder"),
        finish: "nonfoil",
        lang: "en",
        shopPrice: "3.00",
      },
      {
        shop: "test-midtown",
        scryfallId: idIn(statsLines, "Tarmogoyf"),
        finish: "nonfoil",
        lang: "en",
        shopPrice: null,
      },
      {
        shop: "test-downtown",
        scryfallId: TWO_CARD_REVERSIBLE_ID,
        finish: "nonfoil",
        lang: "en",
        shopPrice: null,
      },
    ]);
    const stocked = { includeUnstocked: false, expectNoWarnings: true };
    const everyStocked = await everyPrinting("-is:contentwarning", stocked);
    expect(everyStocked).toHaveLength(6);
    const broken: string[] = [];
    for (const text of Object.values(COPY_WORD_PROBES).flat()) {
      const found = [
        ...(await everyPrinting(text, stocked)),
        ...(await everyPrinting(`-${text}`, stocked)),
      ];
      if (found.sort().join("\n") !== everyStocked.join("\n")) broken.push(text);
    }
    expect(broken).toEqual([]);
  });
});
