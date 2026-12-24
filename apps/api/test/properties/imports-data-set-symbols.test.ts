import { sql } from "drizzle-orm";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createHttpClient } from "@/lib/http-client";
import { importSetSymbols } from "@/lib/scryfall/set-symbols";
import { resetScryfall } from "../db";
import { withTestDatabase } from "../import-helpers";
import { fixtureSetList, syntheticId } from "../scryfall-fixtures";
import { loadSets } from "../search-fixtures";
import { runs } from "./runs";

// Whatever Scryfall's symbol host answers: a body of any size and type, in any pieces.

const database = withTestDatabase(resetScryfall);

const LIMIT = 500_000;
const HOST = "https://svgs.scryfall.io/sets/";
const SVG = "<svg></svg>";
const m11 = fixtureSetList.data.find(({ code }) => code === "m11")!;

// Gives each piece only when it is asked for, and counts what was taken of it.
function counted(pieces: Iterable<Uint8Array>) {
  const seen = { taken: 0, cancelled: 0 };
  const left = pieces[Symbol.iterator]();
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const next = left.next();
        if (next.done) return controller.close();
        seen.taken += next.value.byteLength;
        controller.enqueue(next.value);
      },
      cancel() {
        seen.cancelled += 1;
      },
    },
    { highWaterMark: 0 },
  );
  return { seen, body };
}

// Stands in for a reply without end. A reader that takes this much never stops in time.
const ENDLESS = 6;
const piece = new Uint8Array(LIMIT / 2).fill(0x20);
piece.set(new TextEncoder().encode(SVG));
const endless = Array.from({ length: ENDLESS }, () => piece);

// Loads a set for each name and imports their symbols from these replies.
async function importFrom(replies: Record<string, () => Response>) {
  await database.rows(sql`DELETE FROM card_set`);
  await database.rows(sql`DELETE FROM set_symbol`);
  // A symbol that failed in a run before is asked for last.
  await database.rows(sql`DELETE FROM import_run`);
  await loadSets(
    database,
    Object.keys(replies).map((name, i) =>
      JSON.stringify({
        ...m11,
        id: syntheticId(i),
        code: `t${i}`,
        icon_svg_uri: `${HOST}${name}.svg?1`,
      }),
    ),
  );
  const asked: string[] = [];
  const fetch = async (input: string | URL | Request) => {
    const name = String(input).slice(HOST.length).split(".")[0]!;
    asked.push(name);
    return replies[name]!();
  };
  const client = createHttpClient({ fetch, sleep: async () => {} });
  const outcome = await importSetSymbols({ db: database.db, client });
  const stored = await database.rows<{ name: string; svg: string }>(
    sql`SELECT name, svg FROM set_symbol ORDER BY name`,
  );
  return { outcome, asked, stored: new Map(stored.map(({ name, svg }) => [name, svg])) };
}

const sentAs = (body: BodyInit | null, type: string | null) =>
  new Response(body, type === null ? {} : { headers: { "Content-Type": type } });

interface Body {
  // How many bytes the whole body has.
  bytes: number;
  letter: string;
  start: "" | "\ufeff";
  // An SVG, one with text Postgres can't store, or none.
  holds: "<svg>" | "<svg>\0" | "<sv";
  // What its last bytes are: an SVG's end, or nothing.
  end: "</svg>" | "</svg>\n" | "";
  // A byte that is no UTF-8, at the end.
  broken: boolean;
  cuts: number[];
}
function bytesOf({ bytes, letter, start, holds, end, broken }: Body): Uint8Array {
  const head = start + holds;
  const room = Math.max(0, bytes - Buffer.byteLength(head + end));
  const letters = letter.repeat(Math.floor(room / Buffer.byteLength(letter)));
  const whole = Buffer.from(
    head + letters.padEnd(letters.length + (room % Buffer.byteLength(letter))) + end,
  );
  if (broken) whole[Math.min(bytes, whole.length) >> 1] = 0xc3;
  return new Uint8Array(whole.subarray(0, bytes));
}

describe("the body of a set's symbol", () => {
  // The whole reply was once held before its size was looked at, in characters (#1167).
  it("is saved as it reads whole when it has 500,000 bytes or fewer, and is stopped at once when it has more", async () => {
    const bodies = fc.record<Body>({
      bytes: fc.constantFrom(0, 1, 8, 13, 30, 499_999, 500_000, 500_001, 500_001, 1_400_000),
      letter: fc.constantFrom("a", "é", "€", "\u{1f409}"),
      start: fc.constantFrom("", "", "\ufeff"),
      holds: fc.constantFrom("<svg>", "<svg>", "<svg>", "<svg>", "<svg>\0", "<sv"),
      end: fc.constantFrom("</svg>", "</svg>", "</svg>\n", ""),
      broken: fc.constantFrom(false, false, false, true),
      cuts: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { maxLength: 5 }),
    });
    await fc.assert(
      fc.asyncProperty(bodies, async (each) => {
        const whole = bytesOf(each);
        const cuts = [0, ...each.cuts.map((cut) => Math.floor(cut * whole.length)), whole.length];
        const pieces = cuts
          .toSorted((a, b) => a - b)
          .slice(1)
          .map((end, i, ends) => whole.slice(ends[i - 1] ?? 0, end));
        const { seen, body } = counted(pieces);
        const { outcome, stored } = await importFrom({
          asked: () => sentAs(body, "image/svg+xml"),
          first: () => sentAs(SVG, "image/svg+xml"),
        });

        const text = await new Response(whole.slice()).text();
        let problem: unknown;
        if (whole.length > LIMIT) problem = `larger than ${LIMIT} bytes`;
        // Half a letter, which a lenient reader would store as a question mark.
        else if (text.includes("\ufffd")) problem = expect.stringContaining("utf-8");
        else if (!text.includes("<svg>")) problem = "holds no <svg>";
        else if (!text.trimEnd().endsWith("</svg>")) problem = "is cut short";
        else if (text.includes("\0")) {
          problem = "has U+0000 or half of a surrogate pair, which Postgres can't store";
        }
        expect(outcome).toMatchObject({
          status: "succeeded",
          counts: { problems: problem === undefined ? [] : [{ symbol: "asked", problem }] },
        });
        expect(stored.get("first")).toBe(SVG);
        expect(stored.get("asked") === (problem === undefined ? text : undefined)).toBe(true);

        const tooLarge = whole.length > LIMIT;
        expect(seen.cancelled).toBe(tooLarge ? 1 : 0);
        // Up to and with the piece that passes the limit.
        let read = 0;
        for (const { length } of pieces) if (read <= LIMIT) read += length;
        expect(seen.taken).toBe(tooLarge ? read : whole.length);
      }),
      {
        ...runs(12),
        examples: [
          [
            {
              bytes: 1_400_000,
              letter: "\u{1f409}",
              start: "",
              holds: "<svg>",
              end: "</svg>",
              broken: false,
              cuts: [0.2, 0.4, 0.6],
            },
          ],
        ],
      },
    );
  });
});

const RIGHT = [
  ...["image/svg+xml", "image/svg+xml; charset=utf-8", " image/svg+xml ;charset=x"],
  "IMAGE/SVG+XML",
];
const WRONG = {
  "": "no type",
  "text/html": "text/html",
  "text/html; charset=utf-8": "text/html",
  "application/octet-stream": "application/octet-stream",
  "image/svg": "image/svg",
  "image/svg+xmlx": "image/svg+xmlx",
  "text/html; image/svg+xml": "text/html",
};
type Reply = { type: string | null; body: "a symbol" | "a page" | "without end" | "none" };

const problemOf = ({ type, body }: Reply): string | undefined => {
  if (type === null || !RIGHT.includes(type)) {
    const named = type === null ? "no type" : WRONG[type as keyof typeof WRONG];
    return `sent as ${named}, not image/svg+xml`;
  }
  if (body === "without end") return "larger than 500000 bytes";
  return body === "a symbol" ? undefined : "holds no <svg>";
};

describe("the reply for a set's symbol", () => {
  // A page sent in place of a symbol was once read to its end (#1167).
  it("is never read when it isn't sent as an SVG, and costs no other symbol", async () => {
    const reply = fc.record<Reply>({
      type: fc.oneof(fc.constantFrom(...RIGHT), fc.constantFrom(null, ...Object.keys(WRONG))),
      body: fc.constantFrom("a symbol", "a symbol", "a symbol", "a page", "without end", "none"),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(reply, { minLength: 1, maxLength: 14, size: "max" }),
        async (replies) => {
          const names = replies.map((_, i) => `s${String.fromCharCode(97 + i)}`);
          const bodies = replies.map(({ body }) => {
            const text = new TextEncoder().encode(body === "a symbol" ? SVG : "<html>");
            return counted(body === "without end" ? endless : [text]);
          });
          const { outcome, asked, stored } = await importFrom(
            Object.fromEntries(
              replies.map(({ type, body }, i) => [
                names[i]!,
                () => sentAs(body === "none" ? null : bodies[i]!.body, type),
              ]),
            ),
          );

          const problems: { symbol: string; problem: string }[] = [];
          const saved: string[] = [];
          let expectAsked = 0;
          for (const [i, name] of names.entries()) {
            if (problems.length === 10) break;
            expectAsked += 1;
            const problem = problemOf(replies[i]!);
            if (problem === undefined) saved.push(name);
            else problems.push({ symbol: name, problem });
          }
          expect(asked).toEqual(names.slice(0, expectAsked));
          expect(outcome).toMatchObject({
            status: saved.length > 0 ? "succeeded" : "failed",
            counts: { wanted: names.length, problems, notAsked: names.length - expectAsked },
          });
          expect(stored).toEqual(new Map(saved.map((name) => [name, SVG])));

          for (const [i, { type, body }] of replies.entries()) {
            if (body === "none") continue;
            const { seen } = bodies[i]!;
            if (i >= expectAsked) expect(seen).toEqual({ taken: 0, cancelled: 0 });
            else if (!RIGHT.includes(type!)) expect(seen).toEqual({ taken: 0, cancelled: 1 });
            else if (body === "without end")
              expect(seen).toEqual({ taken: LIMIT + piece.length, cancelled: 1 });
            else expect(seen.cancelled).toBe(0);
          }
        },
      ),
      { ...runs(24), examples: [[[{ type: "text/html", body: "without end" }]]] },
    );
  });
});
