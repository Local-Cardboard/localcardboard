import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readDate } from "@/lib/search/dates";
import { readManaCost } from "@/lib/search/mana";
import { asked, COMPARISONS } from "./reader-syntax-helpers";
import { runs } from "./runs";

const comparison = fc.constantFrom(...COMPARISONS);
const padded = (value: number, length: number) => String(value).padStart(length, "0");

const isLeap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const daysIn = (year: number, month: number) =>
  month === 2 ? (isLeap(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;

describe("a date: value", () => {
  it("as a year is that whole year, the years before 1000 too (#550)", () => {
    for (let year = 0; year <= 9999; year += 1) {
      const typed = padded(year, 4);
      expect(readDate(typed)).toEqual({ first: `${typed}-01-01`, last: `${typed}-12-31` });
    }
  });

  it("as a month or a day is that month or day, in the same four-digit year", () => {
    const year = fc.oneof(
      fc.constantFrom(0, 1, 9, 10, 69, 70, 99, 100, 999, 1000, 1899, 1900, 1993, 2000, 2026, 9999),
      fc.integer({ min: 0, max: 9999 }),
    );
    const day = fc.oneof(fc.constantFrom(1, 28, 29, 30, 31), fc.integer({ min: 1, max: 31 }));
    fc.assert(
      fc.property(year, fc.integer({ min: 1, max: 12 }), day, (y, m, d) => {
        const month = `${padded(y, 4)}-${padded(m, 2)}`;
        const last = daysIn(y, m);
        expect(readDate(month)).toEqual({ first: `${month}-01`, last: `${month}-${last}` });
        // A day past its month's end runs into the next month.
        const read =
          d <= last
            ? `${month}-${padded(d, 2)}`
            : `${padded(y, 4)}-${padded(m + 1, 2)}-${padded(d - last, 2)}`;
        expect(readDate(`${month}-${padded(d, 2)}`)).toEqual({ first: read, last: read });
      }),
      runs(500),
    );
  });
});

describe("the generic mana in an m: value", () => {
  it("is the exact sum of its numbers, of any size (#560)", async () => {
    const digits = fc.oneof(
      fc.constantFrom("0", "1", "15", "16", "1000000", "9".repeat(400)),
      fc
        .constantFrom(2n ** 53n - 1n, 2n ** 53n, 2n ** 53n + 1n, 10n ** 21n, 2n ** 120n)
        .map(String),
      fc.string({ unit: fc.constantFrom(..."0123456789"), minLength: 1, maxLength: 40 }),
    );
    // Two numbers side by side are one, so a symbol or braces keep them apart.
    const part = fc.record({
      number: digits,
      braced: fc.boolean(),
      symbol: fc.constantFrom("W", "u", "{2/W}", "X", "{r}", "{W/P}"),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(part, { minLength: 1, maxLength: 2 }),
        comparison,
        async (parts, op) => {
          const cost = parts
            .map(({ number, braced, symbol }) => (braced ? `{${number}}` : number) + symbol)
            .join("");
          const sum = parts.reduce((total, { number }) => total + BigInt(number), 0n);
          const read = readManaCost(cost);
          expect(read.ok && String(read.value.generic)).toBe(sum.toString());
          // Written out in full, as no `1e+21` or `Infinity` is a number Postgres and the
          // search daemon both read. Zero generic mana skips the generic-sum SubPlan, so it
          // sends no numeric parameter.
          if (sum > 0n) {
            const { printing } = (await asked(`m${op}${cost}`)) as {
              printing: { params: unknown[] };
            };
            expect(printing.params).toContain(sum.toString());
          }
        },
      ),
      {
        ...runs(200),
        examples: [
          [[{ number: "9".repeat(400), braced: false, symbol: "W" }], ">="],
          [[{ number: "9007199254740993", braced: true, symbol: "W" }], "="],
        ],
      },
    );
  });
});
