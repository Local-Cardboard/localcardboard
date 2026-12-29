import { eq, sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArea, milesBetween, parseArea } from "@/db/geography";
import { shop } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { readArea } from "@/lib/command-args";
import { readUrlArea } from "@/lib/search-area";
import { openTestDatabase, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { runs } from "./runs";

const MOST = Number.MAX_VALUE;

// Ways to type a number, each read back as the same double.
const spelled = (value: number) =>
  fc
    .tuple(fc.constantFrom("", " ", "\t", "\u00a0"), fc.boolean(), fc.constantFrom("", " "))
    .map(([before, exponent, after]) => {
      const digits = exponent && Number.isFinite(value) ? value.toExponential() : String(value);
      return `${before}${digits}${after}`;
    });

const typedNumber = (value: fc.Arbitrary<number>) =>
  value.chain((number) => spelled(number).map((text) => ({ number, text })));

// A number of degrees, often at a limit or just past one, and sometimes no number at all.
const degrees = (limit: number) =>
  typedNumber(
    fc.oneof(
      { arbitrary: fc.double({ min: -limit, max: limit, noNaN: true }), weight: 5 },
      {
        arbitrary: fc.constantFrom(
          ...[limit, -limit, -0, limit + 1e-7, -limit - 1e-7, 90.00000000000001, 999],
          ...[Infinity, -Infinity, NaN],
        ),
        weight: 2,
      },
      { arbitrary: fc.double({ noNaN: true }), weight: 1 },
    ),
  );

const miles = typedNumber(
  fc.oneof(
    { arbitrary: fc.double({ min: 0, max: 5_000, noNaN: true, minExcluded: true }), weight: 4 },
    {
      arbitrary: fc.constantFrom(0, -0, -5, 5e-324, 1e305, 1.2e305, MOST, -MOST, Infinity, NaN),
      weight: 2,
    },
    { arbitrary: fc.double({ noNaN: true }), weight: 1 },
  ),
);

const METRES_PER_MILE = 1609.344;

// The command line and the website read an area the same way, through parseArea.
function expectReads(place: string, typedMiles: string, expected: ReturnType<typeof parseArea>) {
  expect(parseArea(place, typedMiles)).toEqual(expected);
  expect(readUrlArea(new URLSearchParams({ place, miles: typedMiles }))).toEqual(expected);
  const command = () => readArea(place, typedMiles);
  if ("invalid" in expected) expect(command).toThrow(`--${expected.invalid} takes`);
  else expect(command()).toEqual(expected.area);
}

describe("a typed search area", () => {
  it("is read exactly when its place is on the earth and its distance can be measured (#697)", () => {
    fc.assert(
      fc.property(degrees(90), degrees(180), miles, (lat, lng, distance) => {
        const place = `${lat.text},${lng.text}`;
        const onEarth =
          lat.number >= -90 && lat.number <= 90 && lng.number >= -180 && lng.number <= 180;
        const measurable = distance.number > 0 && distance.number <= MOST / METRES_PER_MILE;
        // A typed -0 is spelled 0.
        const area = {
          place: { lat: lat.number + 0, lng: lng.number + 0 },
          miles: distance.number,
        };
        expectReads(
          place,
          distance.text,
          !onEarth
            ? { invalid: "place", value: place }
            : measurable
              ? { area }
              : { invalid: "miles", value: distance.text },
        );
      }),
      {
        ...runs(400),
        examples: [
          [
            { number: 999, text: "999" },
            { number: 999, text: "999" },
            { number: 10, text: "10" },
          ],
        ],
      },
    );
  });

  it("refuses a place once either half is missing, blank or split again (#697)", () => {
    const inside = (limit: number) =>
      typedNumber(fc.double({ min: -limit, max: limit, noNaN: true })).map(({ text }) => text);
    const blank = fc.string({ unit: fc.constantFrom(" ", "\t", "\n", "\u00a0"), maxLength: 3 });
    const broken = fc
      .tuple(inside(90), inside(180), blank)
      .chain(([lat, lng, space]) =>
        fc.constantFrom(
          ...[`${space},${lng}`, `${lat},${space}`, `${space},${space}`, space, lat],
          ...[`${lat},${lng},`, `,${lat},${lng}`, `${lat},,${lng}`, `${lat},${lng},${lng}`],
          ...[`${lat} ${lng}`, `${lat};${lng}`],
        ),
      );
    fc.assert(
      fc.property(broken, (place) => {
        expectReads(place, "10", { invalid: "place", value: place });
      }),
      { ...runs(200), examples: [[","], ["36.154,"], [" ,1"], ["1, "], [""], [",,"]] },
    );
  });

  it("refuses miles that are not a number above 0 (#697)", () => {
    const words = fc.oneof(
      fc.constantFrom("", " ", "abc", "10mi", "ten", "1,5", "1 5", "--5", "1e400", "NaN"),
      fc.string({ unit: fc.constantFrom(..."abcdmi"), minLength: 1, maxLength: 6 }),
      fc.double({ max: 0, noNaN: true }).map(String),
    );
    fc.assert(
      fc.property(words, (typed) => {
        expectReads("36.154,-95.9928", typed, { invalid: "miles", value: typed });
      }),
      runs(100),
    );
  });
});

describe("a place in Postgres", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetShops(database);
  });

  afterAll(async () => {
    await resetShops(database);
    await database.close();
  });

  it("is kept as typed, and is in an area exactly when its distance is within the miles (#697)", async () => {
    const point = fc.record({
      lat: fc.oneof(
        fc.double({ min: -90, max: 90, noNaN: true }),
        fc.constantFrom(90, -90, 89.99999999999999, 36.154),
      ),
      lng: fc.oneof(
        fc.double({ min: -180, max: 180, noNaN: true }),
        fc.constantFrom(180, -180, 179.99999999999997, -95.9928),
      ),
    });
    const distance = fc.oneof(
      fc.double({ min: 0, max: 13_000, minExcluded: true, noNaN: true }),
      // The last is the longest whose metres are a finite number.
      fc.constantFrom(5e-324, 1e305, 1.1170347264862674e305),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(point, { minLength: 1, maxLength: 12 }),
        point,
        distance,
        async (locations, place, limit) => {
          const typed = parseArea(`${place.lat},${place.lng}`, String(limit));
          if (!("area" in typed) || !typed.area) throw new Error("the area was refused");
          await resetShops(database);
          await loadShops(
            database.db,
            locations.map((at, k) =>
              testShop(`test-shop-${k}`, { location: { ...at, source: "manual" } }),
            ),
          );
          const found = await database.db
            .select({
              slug: shop.slug,
              location: shop.location,
              inside: sql<boolean>`${inArea(shop.location, typed.area)}`,
              miles: milesBetween(shop.location, place),
            })
            .from(shop)
            .where(eq(shop.listed, true));
          expect(found).toHaveLength(locations.length);
          for (const { slug, location, inside, miles: away } of found) {
            const at = locations[Number(slug.slice("test-shop-".length))]!;
            expect(location).toEqual({ lat: at.lat + 0, lng: at.lng + 0 });
            // ST_DWithin and ST_Distance may round the last digits differently.
            if (Math.abs(away - limit) > 1e-6) expect(inside).toBe(away < limit);
          }
        },
      ),
      {
        ...runs(12),
        // Shops about 3 and 17 miles away.
        examples: [
          [[36.2, 36.4].map((lat) => ({ lat, lng: -95.9928 })), { lat: 36.154, lng: -95.9928 }, 10],
        ],
      },
    );
  });
});
