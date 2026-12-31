import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isDistance, isOnEarth, type Area, type LatLng } from "@/db/geography";
import type { Db } from "@/db/query";
import { search } from "@/db/search/engine";
import { checkDeck } from "@/lib/deck/check";
import { runs } from "./runs";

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
});
