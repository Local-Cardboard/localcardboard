import { sql } from "drizzle-orm";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { inArea, isDistance, isOnEarth, parseArea, type Area, type LatLng } from "@/db/geography";
import type { Db } from "@/db/query";
import { shop } from "@/db/schema";
import { search } from "@/db/search/engine";
import { checkDeck } from "@/lib/deck/check";
import { runs } from "./runs";
import { emptyCatalogue } from "./sql-results-catalogue";
import { databaseRuns } from "./sql-results-model";

const METRES_PER_MILE = 1609.344;

// The next number up or down from one.
function beside(value: number, step: 1n | -1n): number {
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, value);
  bits.setBigInt64(0, bits.getBigInt64(0) + step);
  return bits.getFloat64(0);
}
const around = (value: number) => [beside(value, -1n), value, beside(value, 1n)];

const notNumbers = fc.constantFrom<unknown>("36", "", true, false, null, undefined, [36], {});
const odd = fc.constantFrom(NaN, Infinity, -Infinity, 0, -0, Number.MIN_VALUE, Number.MAX_VALUE);
const degrees = fc.oneof(
  { weight: 4, arbitrary: fc.double({ min: -90, max: 90, noNaN: true }) },
  { weight: 2, arbitrary: fc.constantFrom(...[90, -90, 180, -180].flatMap(around)) },
  { weight: 1, arbitrary: fc.double() },
  { weight: 1, arbitrary: odd },
  { weight: 1, arbitrary: notNumbers },
);
const LONGEST = Number.MAX_VALUE / METRES_PER_MILE;
const miles = fc.oneof(
  { weight: 3, arbitrary: fc.double({ min: 0, max: 500, noNaN: true }) },
  { weight: 2, arbitrary: fc.constantFrom(...around(LONGEST), 1e308, -1, Number.MIN_VALUE) },
  { weight: 1, arbitrary: fc.double() },
  { weight: 1, arbitrary: odd },
  { weight: 1, arbitrary: notNumbers },
);

const within = (value: unknown, limit: number) =>
  typeof value === "number" && value >= -limit && value <= limit;
const onEarth = ({ lat, lng }: Record<"lat" | "lng", unknown>) =>
  within(lat, 90) && within(lng, 180);
const isLength = (value: unknown) =>
  typeof value === "number" && value > 0 && value * METRES_PER_MILE < Infinity;

// A database that only counts what is asked of it, and answers nothing.
function untouched(): { db: Db; asked: () => number } {
  let asked = 0;
  const refuse = () => {
    asked++;
    return Promise.reject(new Error("asked the database"));
  };
  return { db: { execute: refuse, transaction: refuse } as unknown as Db, asked: () => asked };
}

const here = emptyCatalogue();

describe("a search area", () => {
  it("is taken only with a place on the earth and a distance above 0 in finite metres, and refused before any query (#796)", async () => {
    await fc.assert(
      fc.asyncProperty(degrees, degrees, miles, async (lat, lng, distance) => {
        const place = { lat, lng } as LatLng;
        const area = { place, miles: distance } as Area;
        expect(isOnEarth(place)).toBe(onEarth(place));
        expect(isDistance(area.miles)).toBe(isLength(distance));

        const taken = onEarth(place) && isLength(distance);
        const name = "Forest";
        const deck = { entries: [{ line: 1, quantity: 1, name, section: "main" as const }] };
        for (const ask of [
          (db: Db) => search(db, { text: "forest", area }),
          (db: Db) => checkDeck(db, deck as unknown as Parameters<typeof checkDeck>[1], { area }),
        ]) {
          const { db, asked } = untouched();
          const error: unknown = await ask(db).then(
            () => undefined,
            (thrown: unknown) => thrown,
          );
          expect(error).toBeInstanceOf(Error);
          expect(error instanceof RangeError).toBe(!taken);
          expect(asked() > 0).toBe(taken);
        }
      }),
      runs(300),
    );
  });

  it("reads back from its text as typed, or names the half that is wrong (#796)", () => {
    fc.assert(
      fc.property(fc.double(), fc.double(), miles, (lat, lng, distance) => {
        const [place, length] = [`${lat},${lng}`, String(distance)];
        const read = parseArea(place, length);
        // As in the text, where -0 is 0.
        const typed = { lat: Number(String(lat)), lng: Number(String(lng)) };
        if (!onEarth(typed)) expect(read).toEqual({ invalid: "place", value: place });
        else if (!isLength(Number(length)))
          expect(read).toEqual({ invalid: "miles", value: length });
        else expect(read).toEqual({ area: { place: typed, miles: Number(length) } });
      }),
      runs(300),
    );
  });

  it("keeps its place in PostGIS, and reaches the shop there and no shop beyond its miles (#796)", async () => {
    // A degree of latitude is 110.6 km or more. A metre less for rounding.
    const nearest = (a: number, b: number) => Math.abs(a - b) * 110_500 - 1;
    await fc.assert(
      fc.asyncProperty(
        fc.record({ lat: degrees, lng: degrees }).filter(onEarth),
        fc.double({ min: -90, max: 90, noNaN: true }),
        miles.filter(isLength),
        async (at, other, distance) => {
          const place = at as LatLng;
          const reach = inArea(sql`shop.location`, { place, miles: distance as number });
          const far = { lat: other, lng: place.lng };
          const [row] = await here.database.rows<{ stored: string; here: boolean; there: boolean }>(
            sql`SELECT ${sql.param(place, shop.location)} AS stored,
              (SELECT ${reach} FROM (SELECT ${sql.param(place, shop.location)} AS location) shop) AS here,
              (SELECT ${reach} FROM (SELECT ${sql.param(far, shop.location)} AS location) shop) AS there`,
          );
          const { lat, lng } = shop.location.mapFromDriverValue(row!.stored) as LatLng;
          // -0 is sent as 0.
          expect([lat, lng]).toEqual([place.lat + 0, place.lng + 0]);
          expect(row!.here).toBe(true);
          const metres = (distance as number) * METRES_PER_MILE;
          if (nearest(place.lat, other) > metres) expect(row!.there).toBe(false);
        },
      ),
      databaseRuns(60),
    );
  });
});
