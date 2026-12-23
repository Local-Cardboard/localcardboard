// The checks this repo keeps as tests: what each lets through, and what it catches. Each law
// runs the real test file on data made here.
import { readdirSync, readFileSync } from "node:fs";
import { inspect } from "node:util";
import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import * as words from "@/lib/search/words";
import type { ValueSpec } from "@/lib/search/words";
import { inventoryRoutes, type ShopEntry } from "@/lib/shop-file";
import * as fixtures from "../fixtures";
import { readShopFile, testShop } from "../fixtures";
import { type CollectedTest, collectTests } from "./collected-tests";
import { runs } from "./runs";

// What a failed test shows: its message, and in full the value the message shortens.
async function failure(test: CollectedTest): Promise<string | undefined> {
  try {
    await test.run();
    return undefined;
  } catch (error) {
    return `${String(error)} ${inspect((error as { actual?: unknown }).actual)}`;
  }
}

describe("the shop file's own tests", () => {
  const file: ShopEntry[] = [];
  let tests: CollectedTest[];
  let rules: CollectedTest;

  beforeAll(async () => {
    file.push(testShop("one"));
    const collected = await collectTests("../shop-file.test.ts", {
      "./fixtures": { ...fixtures, readShopFile: () => file },
      // Git compares the file on disk with main, which says nothing about this one.
      "./pr-change": { thisChange: () => undefined },
    });
    tests = collected.tests.filter(({ name }) => name.startsWith("data/shops.json > "));
    rules = collected.named("follows the shop file's rules");
  });

  // Just inside, on and past each side of the box Oklahoma lies in.
  const inside = {
    lat: fc.constantFrom(33.6001, 36.154, 36.9999),
    lng: fc.constantFrom(-102.9999, -95.9928, -94.4001),
  };
  const outside = fc.oneof(
    fc.constantFrom(33.6, 33.5999, 37, 37.0001).map((lat) => ({ lat })),
    fc.constantFrom(-103, -103.0001, -94.4, -94.3999).map((lng) => ({ lng })),
  );
  const hours: ShopEntry["hours"] = {
    ...{ mon: [], tue: [], wed: [["12:00", "01:00"]], thu: [], fri: [], sat: [], sun: [] },
  };
  const schedule: Partial<ShopEntry> = {
    hours,
    scheduleCheckedOn: "2026-10-28",
  };

  type Edit = (shops: ShopEntry[]) => ShopEntry[];
  const change =
    (at: number, by: (shop: ShopEntry) => Partial<ShopEntry>): Edit =>
    (shops) =>
      shops.map((shop, i) => (i === at % shops.length ? { ...shop, ...by(shop) } : shop));
  const at = fc.nat(30);
  const allowed: fc.Arbitrary<Edit> = fc.oneof(
    fc.record(inside).map((where): Edit => (shops) => [
      ...shops,
      testShop(`new-shop-${shops.length}`, { location: { ...where, source: "manual" } }),
    ]),
    at.map(
      (by): Edit =>
        (shops) =>
          shops.map((_, i) => shops[(i + by) % shops.length]!),
    ),
    at.map((n) => change(n, ({ listed }) => ({ listed: !listed }))),
    fc.constant<Edit>((shops) => shops.map((shop) => ({ ...shop, listed: false }))),
    fc
      .tuple(at, fc.constantFrom(...inventoryRoutes))
      .map(([n, inventoryRoute]) => change(n, () => ({ inventoryRoute }))),
    fc
      .tuple(at, fc.constantFrom("America/Denver", "America/Phoenix", "America/Indiana/Knox"))
      .map(([n, timeZone]) => change(n, () => ({ timeZone }))),
    at.map((n) => change(n, () => schedule)),
    at.map((n) => change(n, () => ({ hours: undefined, weeklyEvents: undefined }))),
  );
  const start = fc.oneof(
    fc
      .integer({ min: 1, max: 20 })
      .map((n) => Array.from({ length: n }, (_, i) => testShop(`shop-${i}`))),
    fc.constant(readShopFile() as ShopEntry[]),
  );
  const edited = fc
    .tuple(start, fc.array(allowed, { maxLength: 10 }))
    .map(([shops, edits]) => edits.reduce((now, edit) => edit(now), shops));

  // They pinned 16 shops, all listed and none with an inventory route, so adding a shop or
  // hiding one turned CI red (#188).
  it("pass after any allowed edits, in any number and order", async () => {
    expect(tests.length).toBeGreaterThan(5);
    await fc.assert(
      fc.asyncProperty(edited, async (shops) => {
        file.splice(0, Infinity, ...shops);
        for (const test of tests) expect(await failure(test), test.name).toBeUndefined();
      }),
      runs(40),
    );
  }, 120_000);

  it("name the shop that repeats a slug or lies outside Oklahoma", async () => {
    const wrong = fc.oneof(
      fc.constantFrom(0, -1).map((of) => (shops: ShopEntry[]) => ({ slug: shops.at(of)!.slug })),
      outside.map((where) => () => ({
        slug: "wrong-shop",
        location: { lat: 36, lng: -96, source: "manual" as const, ...where },
      })),
      fc.constant(() => ({ slug: "wrong-shop", state: "TX" })),
    );
    await fc.assert(
      fc.asyncProperty(edited, wrong, at, async (shops, make, place) => {
        const shop = testShop("wrong-shop", make(shops));
        file.splice(0, Infinity, ...shops);
        file.splice(place % (shops.length + 1), 0, shop);
        expect(await failure(rules)).toContain(shop.slug);
      }),
      runs(100),
    );
  }, 120_000);
});

describe("the word list's test", () => {
  // The words as the test lists them: each word, unless all its values are its own, and each
  // value, with what marks it.
  type Marked = { name: string; spec: ValueSpec };
  const listed = (
    list: Record<string, ValueSpec & { values?: Record<string, ValueSpec>; otherValues?: unknown }>,
  ) =>
    Object.entries(list).flatMap(([word, spec]): Marked[] => [
      ...(!spec.values || spec.otherValues ? [{ name: word, spec }] : []),
      ...Object.entries(spec.values ?? {}).map(([value, valueSpec]) => ({
        name: `${word}:${value}`,
        spec: valueSpec,
      })),
    ]);

  // It looped over the words not built yet, of which there were none, so it checked nothing
  // (LOC-67).
  it("fails on any word or value left unmarked or marked twice, naming it", async () => {
    const copy = Object.fromEntries(
      Object.entries(words.searchWords).map(([word, spec]) => [
        word,
        {
          ...spec,
          ...(spec.values && {
            values: Object.fromEntries(
              Object.entries(spec.values).map(([value, one]) => [value, { ...one }]),
            ),
          }),
        },
      ]),
    );
    const { named } = await collectTests("../search-word-list.test.ts", {
      "@/lib/search/words": { ...words, searchWords: copy },
    });
    const marks = named("marks every word and value either built or as having no data");
    expect(await failure(marks)).toBeUndefined();

    const entries = listed(copy);
    expect(entries.length).toBeGreaterThan(400);
    for (const { name, spec } of entries) {
      const { built, noData } = spec;
      expect(Boolean(built), name).toBe(!noData);
      Object.assign(spec, { built: undefined, noData: undefined });
      expect((await failure(marks)) ?? "it passed", "unmarked").toContain(`'${name}'`);
      Object.assign(spec, { built: true, noData: noData ?? "none" });
      expect((await failure(marks)) ?? "it passed", "marked twice").toContain(`'${name}'`);
      Object.assign(spec, { built, noData });
    }
    expect(await failure(marks)).toBeUndefined();
  });
});

describe("a test that starts a compiler", () => {
  // The type check of the contract took over Vitest's default 5 s on a slow runner (#1043).
  it("has 30 seconds or more", async () => {
    const compiler = /apiBin\("(tsc|next|drizzle-kit)"\)/;
    const files = readdirSync("test").filter(
      (file) => file.endsWith(".test.ts") && compiler.test(readFileSync(`test/${file}`, "utf8")),
    );
    const starting: Pick<CollectedTest, "name" | "limitMs">[] = [];
    for (const file of files) {
      // A test can start it through a function of its file.
      const helpers = readFileSync(`test/${file}`, "utf8")
        .split(/^(?=(?:async )?function |const )/m)
        .filter((part) => compiler.test(part) && !/^\s*it\(/m.test(part))
        .map((part) => /^(?:async )?(?:function|const) (\w+)/.exec(part)?.[1]);
      const { tests } = await collectTests(`../${file}`);
      starting.push(
        ...tests.filter(
          ({ source }) =>
            compiler.test(source.replaceAll(/\(0, *\w+\.(\w+)\)/g, "$1")) ||
            helpers.some((helper) => helper && source.includes(`${helper}(`)),
        ),
      );
    }
    expect(starting.map(({ name }) => name).join()).toMatch(/typechecks with the example client/);
    for (const { name, limitMs = 5_000 } of starting)
      expect(limitMs, name).toBeGreaterThanOrEqual(30_000);
  });
});
