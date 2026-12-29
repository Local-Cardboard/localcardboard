import fc from "fast-check";
import { expect, it } from "vitest";
import { conditions, finishes } from "@/db/schema";
import { fastParseStockFile, stockFile, stockLineFields } from "@/lib/stock-file";
import { runs } from "./properties/runs";

// Values a field could take or refuse, each tried in every field.
const value = fc.oneof(
  fc.constantFrom(...finishes, ...conditions),
  fc.constantFrom("", " ", "en", "0.25", "Foil", "a\0", "\ud83c", "\udfb2\ud83c", "\u{1F3B2}"),
  fc.constantFrom(0, -0, 1, -3, 1.5, 2 ** 31, 2 ** 53 - 1, 2 ** 53, -(2 ** 53), 1e300),
  fc.constantFrom(true, false, null, [], {}, ["en"], { en: 1 }),
  fc.string({ unit: "binary", maxLength: 3 }),
);

const good = fc.record({
  scryfallId: fc.uuid(),
  finish: fc.constantFrom(...finishes),
  condition: fc.constantFrom(...conditions),
  lang: fc.constantFrom("en", "ja"),
  shopPrice: fc.constantFrom("0.25", null),
});
const count = fc.oneof(
  fc.record({ quantity: fc.integer() }),
  fc.record({ quantity: fc.constantFrom(2 ** 53 - 1, 2 ** 53, 1.5) }),
  fc.record({ inStock: fc.boolean() }),
  fc.record({ quantity: fc.integer(), inStock: fc.boolean() }),
  fc.constant({}),
);
// The names come from the schema, so a field added to it alone fails here.
const change = fc.record({
  key: fc.constantFrom(...Object.keys(stockLineFields.shape), "Lang", "__proto__", "constructor"),
  value: fc.option(value, { nil: undefined }),
});

const line = fc
  .tuple(good, count, fc.array(change, { maxLength: 2 }))
  .map(([fields, counted, changes]) => {
    const entries = new Map<string, unknown>(Object.entries({ ...fields, ...counted }));
    for (const { key, value: changed } of changes) {
      if (changed === undefined) entries.delete(key);
      else entries.set(key, changed);
    }
    // JSON.parse makes "__proto__" a field of its own, as in a real file.
    const text = [...entries].map(
      ([key, each]) => `${JSON.stringify(key)}:${JSON.stringify(each)}`,
    );
    return JSON.parse(`{${text.join(",")}}`) as unknown;
  });

it("reads a stock file quickly just when the schema takes it, and to the same lines", () => {
  let taken = 0;
  let refused = 0;
  fc.assert(
    fc.property(
      fc.oneof({ weight: 9, arbitrary: fc.array(line, { maxLength: 3 }) }, value),
      (file) => {
        const checked = stockFile.safeParse(file);
        expect(fastParseStockFile(file)).toEqual(checked.success ? checked.data : null);
        if (checked.success) taken++;
        else refused++;
      },
    ),
    runs(2_000),
  );
  expect(Math.min(taken, refused)).toBeGreaterThan(100);
});
