// Text reaches Postgres exactly as it was read, or is refused before it gets there.
// Postgres itself is the judge of what it can store.
import { Writable } from "node:stream";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { rows } from "@/db/query";
import { copyRows, createStaging, type StagingRow } from "@/db/staging";
import { parseOrThrow, unstorableText } from "@/lib/parse";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { catalogShape, printingShape } from "@/lib/scryfall/shapes";
import { withTestDatabase } from "../import-helpers";
import { fixtureLines, ids, line } from "../scryfall-fixtures";
import { runs } from "./runs";

const database = withTestDatabase();

// What COPY's text format gives a meaning, alone, doubled and as the two characters that
// spell it, beside text of every width.
const awkward = fc.string({
  unit: fc.oneof(
    { arbitrary: fc.constantFrom("\\", "\t", "\n", "\r", "\r\n"), weight: 4 },
    { arbitrary: fc.constantFrom("\\t", "\\n", "\\N", "\\.", "\\x41", "\\101"), weight: 2 },
    { arbitrary: fc.constantFrom('"', "'", ",", "\b", "\f", "\v", "\u007f", "null"), weight: 1 },
    { arbitrary: fc.constantFrom("a", "é", "\u2028", "漢", "🂡"), weight: 2 },
  ),
  maxLength: 6,
});
const json = fc
  .oneof(awkward, fc.array(awkward, { maxLength: 2 }), fc.record({ note: awkward }))
  .map((value) => JSON.stringify(value));

// Reads COPY's text format as Postgres's manual describes it. A raw carriage return is an
// error there, as it may be half of a line's end.
function decodeCopy(text: string): (string | null)[][] {
  const named: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
  const decode = (field: string) =>
    field === "\\N"
      ? null
      : field.replace(/\\([0-7]{1,3}|x[0-9a-fA-F]{1,2}|[^])/g, (_, code: string) => {
          if (/^[0-7]/.test(code)) return String.fromCharCode(parseInt(code, 8));
          if (/^x./.test(code)) return String.fromCharCode(parseInt(code.slice(1), 16));
          return named[code] ?? code;
        });
  if (text.includes("\r")) throw new Error("literal carriage return found in data");
  return text
    .split("\n")
    .slice(0, -1)
    .map((row) => row.split("\t").map(decode));
}

describe("rows staged for an import", () => {
  // A tab or a new line in a value once split its row (#19).
  it("are written so that COPY reads back each row, column and character", async () => {
    const table = fc.integer({ min: 1, max: 4 }).chain((columns) =>
      fc.array(
        fc.array(fc.oneof(awkward, json, fc.integer()), {
          minLength: columns,
          maxLength: columns,
        }),
        { maxLength: 6 },
      ),
    );
    await fc.assert(
      fc.asyncProperty(table, async (given) => {
        const sent: Buffer[] = [];
        const client = {
          query: () =>
            new Writable({
              write: (chunk: Buffer, _encoding, done) => {
                sent.push(chunk);
                done();
              },
            }),
        } as unknown as Client;
        const columns = Object.fromEntries((given[0] ?? ["a"]).map((_, i) => [`c${i}`, "text"]));
        await copyRows(client)({ name: "staged", columns }, given);
        expect(decodeCopy(Buffer.concat(sent).toString("utf8"))).toEqual(
          given.map((row) => row.map(String)),
        );
      }),
      runs(300),
    );
  });

  it("are read back from Postgres exactly as given", async () => {
    const table = {
      name: "properties_staging",
      columns: { n: "integer", note: "text", other: "text", data: "jsonb" },
      primaryKey: "n",
    };
    await database.db.withSession(async (db, stage) => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.tuple(awkward, awkward, json), { maxLength: 40, size: "max" }),
          async (given) => {
            await createStaging(db, { table });
            const staged = given.map((row, n): StagingRow => [n, ...row]);
            await stage(table, staged);
            const stored = await rows(
              db,
              sql`SELECT n, note, other, data FROM properties_staging ORDER BY n`,
            );
            expect(stored).toEqual(
              given.map(([note, other, data], n) => ({ n, note, other, data: JSON.parse(data) })),
            );
          },
        ),
        runs(25),
      );
    });
  });
});

// Text whose JSON is hard to tell from an escape Postgres refuses: runs of backslashes
// before the letters of one, and the characters themselves, whole and in halves.
const nearlyBad = fc.string({
  unit: fc.oneof(
    { arbitrary: fc.constantFrom("\\", "\\\\", "u0000", "ud800", "udfff", "\\u0000"), weight: 6 },
    { arbitrary: fc.constantFrom("a", " ", '"', "\n", "\u0001", "é", "🂡", "\uE000"), weight: 4 },
    { arbitrary: fc.constantFrom("\0", "\uD800", "\uDBFF", "\uDC00", "\uDFFF"), weight: 1 },
  ),
  maxLength: 4,
});
const { nested } = fc.letrec<{ nested: unknown }>((tie) => ({
  nested: fc.oneof(
    { depthSize: "small", maxDepth: 3 },
    { arbitrary: nearlyBad, weight: 3 },
    { arbitrary: fc.constantFrom(null, true, 0, 1.5), weight: 1 },
    { arbitrary: fc.array(tie("nested"), { maxLength: 3 }), weight: 2 },
    {
      arbitrary: fc
        .array(fc.tuple(nearlyBad, tie("nested")), { maxLength: 3 })
        .map((entries) => Object.fromEntries(entries)),
      weight: 3,
    },
  ),
}));

// Which of these JSON texts Postgres stores as jsonb and gives back the same.
async function storedByPostgres(texts: string[]): Promise<boolean[]> {
  const answers = await database.rows<{ stored: unknown; valid: boolean }>(sql`
    SELECT pg_input_is_valid(t, 'jsonb') AS valid,
      CASE WHEN pg_input_is_valid(t, 'jsonb') THEN t::jsonb::text END AS stored
    FROM json_array_elements_text(${JSON.stringify(texts)}::text::json) WITH ORDINALITY AS e(t, n)
    ORDER BY n`);
  return answers.map(({ stored, valid }, i) => {
    if (!valid) return false;
    expect(JSON.parse(stored as string)).toEqual(JSON.parse(texts[i]!));
    return true;
  });
}

const hasBadText = (value: unknown): boolean => {
  if (typeof value === "string") {
    return [...value].some((char) => /^[\0\uD800-\uDFFF]$/.test(char));
  }
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(([key, inner]) => hasBadText(key) || hasBadText(inner));
};

describe("text Postgres can't store as JSON", () => {
  // One printing with U+0000 in it once failed every night's run (#797).
  it("is found in a value exactly when Postgres refuses it, at any depth and in any key", async () => {
    const seen = { bad: 0, values: 0 };
    await fc.assert(
      fc.asyncProperty(fc.array(nested, { minLength: 20, maxLength: 60 }), async (values) => {
        const stored = await storedByPostgres(values.map((value) => JSON.stringify(value)));
        const found = values.map((value) => unstorableText(value));
        expect(found.map((problem) => problem === undefined)).toEqual(stored);
        for (const problem of found) expect(hasBadText(problem)).toBe(false);
        seen.values += values.length;
        seen.bad += stored.filter((each) => !each).length;
      }),
      runs(40),
    );
    expect(seen.bad).toBeGreaterThan(seen.values / 20);
    expect(seen.bad).toBeLessThan(seen.values / 2);
  });

  const paper = JSON.parse(line(ids.bolt)) as Record<string, unknown>;
  const digital = JSON.parse(line(ids.digital)) as Record<string, unknown>;
  // Changes to a printing, each in a field we keep, one we drop or one Scryfall added.
  const changes = fc.record(
    {
      artist: nearlyBad,
      flavor_text: nearlyBad,
      added: nested,
      legalities: fc.tuple(nearlyBad, nearlyBad).map(([key, value]) => ({ [key]: value })),
      prices: fc.record({ usd: nearlyBad }),
      purchase_uris: fc.dictionary(nearlyBad, nearlyBad, { maxKeys: 2 }),
      set: nearlyBad.filter((text) => text !== ""),
    },
    { requiredKeys: [] },
  );

  it("sets aside a printing exactly when the part we keep holds some, and any other is stored whole", async () => {
    const seen = { odd: 0, stored: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.boolean(), changes), { minLength: 5, maxLength: 25 }),
        async (printings) => {
          const results = printings.map(([inPaper, change], i) => {
            const value: Record<string, unknown> = { ...(inPaper ? paper : digital), ...change };
            const kept = inPaper
              ? { ...value, prices: null, purchase_uris: null }
              : { set: value.set };
            return {
              value,
              odd: hasBadText(kept),
              result: processPrintingLine(JSON.stringify(value), i + 1),
            };
          });
          for (const { odd, result, value } of results) {
            expect(result.kind === "odd", JSON.stringify(value)).toBe(odd);
            if (result.kind === "odd") {
              expect(result.odd.id).toBe(value.id);
              expect(hasBadText(result.odd)).toBe(false);
              seen.odd++;
            }
          }
          const whole = results.flatMap(({ value, result }) =>
            result.kind === "printing" ? [{ value, json: result.printing.json }] : [],
          );
          expect(await storedByPostgres(whole.map((each) => each.json))).not.toContain(false);
          for (const { value, json } of whole) {
            const { prices: _prices, purchase_uris: _links, ...kept } = value;
            expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(kept)));
            seen.stored++;
          }
        },
      ),
      runs(25),
    );
    expect(seen.odd).toBeGreaterThan(10);
    expect(seen.stored).toBeGreaterThan(10);
  });
});

// Shapes that check what is under a key they don't know, so a bad key ends up in the
// path of the problem they report.
const lists = z.array(z.record(z.string(), z.number()));
const SHAPES: { shape: z.ZodType; wrap: (bad: string, other: string) => unknown }[] = [
  { shape: z.record(z.string(), z.number()), wrap: (bad) => ({ [bad]: "text" }) },
  { shape: lists, wrap: (bad, other) => [{ fine: 1 }, { [bad]: other }] },
  {
    shape: z.record(z.string(), z.record(z.string(), z.number())),
    wrap: (bad, other) => ({ [other]: { fine: 1, [bad]: null } }),
  },
  { shape: z.strictObject({}), wrap: (bad, other) => ({ [bad]: 1, [other]: 1 }) },
  {
    shape: printingShape,
    wrap: (bad) => ({ ...(JSON.parse(fixtureLines[0]!) as object), legalities: { [bad]: 1 } }),
  },
  {
    shape: catalogShape,
    wrap: (bad) => ({ object: "catalog", total_values: 2, data: [bad, bad] }),
  },
];

describe("the message a refused value fails its import with", () => {
  // One that quoted a key with U+0000 in it kept the failed run out of the log (#797).
  it("can always be stored, whatever keys and text the value holds", async () => {
    const seen = { bad: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...SHAPES),
        fc.array(fc.tuple(nearlyBad, nearlyBad), { minLength: 5, maxLength: 10 }),
        async ({ shape, wrap }, texts) => {
          const messages = texts.map(([bad, other]) => {
            if (hasBadText([bad, other])) seen.bad++;
            try {
              parseOrThrow(shape, wrap(bad, other), "A test file");
            } catch (error) {
              return (error as Error).message;
            }
            throw new Error(`${JSON.stringify([bad, other])} was taken`);
          });
          expect(messages.filter(hasBadText).map((each) => JSON.stringify(each))).toEqual([]);
          expect(messages.every((each) => each.startsWith("A test file: "))).toBe(true);
          const logged = await database.rows<{ message: string }>(sql`
            SELECT message FROM json_array_elements_text(${JSON.stringify(messages)}::text::json)
              WITH ORDINALITY AS e(message, n) ORDER BY n`);
          expect(logged.map(({ message }) => message)).toEqual(messages);
        },
      ),
      runs(60),
    );
    expect(seen.bad).toBeGreaterThan(20);
  });
});
