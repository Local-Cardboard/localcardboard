// Scryfall's paged lists, read whole or refused before anything is saved.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { HttpClient } from "@/lib/http-client";
import { fetchSets, fetchSymbols } from "@/lib/scryfall/api";
import { runs } from "./runs";

type Page = { data: unknown[]; has_more: boolean; next_page?: string | null };

// Answers each address with the page there, and records what it was asked for.
function answering(pageAt: (url: string) => Page | undefined, atMost = 100) {
  const asked: string[] = [];
  const client = {
    getJson: async (url: string) => {
      asked.push(url);
      if (asked.length > atMost) throw new Error("the list was read without end");
      return pageAt(url);
    },
  } as unknown as HttpClient;
  return { client, asked };
}

const settled = <T>(work: Promise<T>) =>
  work.then(
    (value) => ({ value }),
    (error: Error) => ({ error: error.message }),
  );

const uuid = (n: number, upper = false) => {
  const id = `00000000-0000-4000-8000-${n.toString(16).padStart(12, "a")}`;
  return upper ? id.toUpperCase() : id;
};
const setOf = (n: number, changes: Record<string, unknown> = {}) => ({
  object: "set",
  id: uuid(n),
  code: `s${n}`,
  name: `Set ${n}`,
  set_type: "expansion",
  released_at: "2026-01-01",
  icon_svg_uri: `https://svgs.scryfall.io/sets/s${n}.svg`,
  digital: false,
  ...changes,
});
const symbolOf = (n: number, changes: Record<string, unknown> = {}) => ({
  object: "card_symbol",
  symbol: `{${n}}`,
  english: `${n} mana`,
  svg_uri: `https://svgs.scryfall.io/card-symbols/${n}.svg`,
  represents_mana: true,
  ...changes,
});

interface List {
  path: string;
  fetch: (client: HttpClient) => Promise<unknown[]>;
  entry: (n: number, changes?: Record<string, unknown>) => Record<string, unknown>;
  what: string;
}
const LISTS: Record<"sets" | "symbols", List> = {
  sets: { path: "/sets", fetch: fetchSets, entry: setOf, what: "Scryfall set list" },
  symbols: {
    path: "/symbology",
    fetch: fetchSymbols,
    entry: symbolOf,
    what: "Scryfall symbol list",
  },
};
const anyList = fc.constantFrom(...Object.values(LISTS));

// Ways to write one page's address. The first page's has no query to be empty.
const written = fc.constantFrom(
  (url: string) => url,
  (url: string) => `${url}#x`,
  (url: string) => url.replace("api.scryfall.com", "API.Scryfall.COM"),
  (url: string) => url.replace("api.scryfall.com", "api.scryfall.com:443"),
  (url: string) => (url.includes("?") ? url : `${url}?`),
  (url: string) => (url.includes("?") ? url : `${url}?#x`),
);

describe("a paged list", () => {
  // A list whose second page led back to its first was once read without end (#801).
  it("is read page by page, each once, and refused at the first link back", async () => {
    const seen = { loops: 0, runs: 0 };
    const pages = fc.integer({ min: 1, max: 6 }).chain((count) =>
      fc.array(
        fc.record({
          next: fc.oneof(
            { arbitrary: fc.constant("following" as const), weight: 4 },
            { arbitrary: fc.nat(count - 1), weight: 2 },
            { arbitrary: fc.constant("none" as const), weight: 1 },
          ),
          write: written,
        }),
        { minLength: count, maxLength: count },
      ),
    );
    await fc.assert(
      fc.asyncProperty(anyList, pages, async ({ path, fetch, entry, what }, links) => {
        const address = (page: number) =>
          `https://api.scryfall.com${path}${page === 0 ? "" : `?page=${page + 1}`}`;
        const follows = links.map(({ next }, page) => {
          if (next === "none") return undefined;
          if (next !== "following") return next;
          return page + 1 < links.length ? page + 1 : undefined;
        });
        const { client, asked } = answering((url) => {
          const page = links.findIndex((_, each) => address(each) === url);
          if (page === -1) return undefined;
          const next = follows[page];
          return {
            data: [entry(page)],
            has_more: next !== undefined,
            next_page: next === undefined ? null : links[page]!.write(address(next)),
          };
        }, links.length + 1);

        const walk: number[] = [];
        let page: number | undefined = 0;
        while (page !== undefined && !walk.includes(page)) {
          walk.push(page);
          page = follows[page];
        }
        const outcome = await settled(fetch(client));
        expect(asked).toEqual(walk.map(address));
        if (page === undefined) {
          expect(outcome).toEqual({ value: walk.map((each) => entry(each)) });
        } else {
          expect(outcome).toEqual({
            error: `${what}: page ${walk.length} links back to ${address(page)}, already read`,
          });
          seen.loops++;
        }
        seen.runs++;
      }),
      runs(300),
    );
    expect(seen.loops).toBeGreaterThan(seen.runs / 10);
  });
});

describe("the set list", () => {
  // Two sets with one ID or code failed only at the save, after the card file (#806).
  it("is refused exactly when two paper sets share an ID or a code, or a code has a capital", async () => {
    const seen = { refused: 0, runs: 0 };
    const listed = fc.record({
      id: fc.nat(11),
      upperId: fc.boolean(),
      code: fc.nat(11),
      upperCode: fc.integer({ min: 0, max: 9 }).map((n) => n === 0),
      digital: fc.integer({ min: 0, max: 3 }).map((n) => n === 0),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(listed, { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 1, max: 4 }),
        async (entries, perPage) => {
          const sets = entries.map(({ id, upperId, code, upperCode, digital }) =>
            setOf(id, {
              id: uuid(id, upperId),
              code: upperCode ? `C${code}` : `c${code}`,
              digital,
            }),
          );
          const { client } = answering((url) => {
            const page = Number(new URL(url).searchParams.get("page") ?? 1);
            const more = page * perPage < sets.length;
            return {
              data: sets.slice((page - 1) * perPage, page * perPage),
              has_more: more,
              ...(more && { next_page: `https://api.scryfall.com/sets?page=${page + 1}` }),
            };
          });

          const paper = entries.filter(({ digital }) => !digital);
          const pairs = paper.flatMap((one, i) => paper.slice(i + 1).map((other) => [one, other]));
          const refused =
            pairs.some(([one, other]) => one!.id === other!.id || one!.code === other!.code) ||
            paper.some(({ upperCode }) => upperCode);
          const outcome = await settled(fetchSets(client));
          if (refused) {
            expect(outcome).toEqual({ error: expect.stringMatching(/^Scryfall set list: sets? /) });
            seen.refused++;
          } else {
            expect(outcome).toEqual({ value: sets.filter(({ digital }) => !digital) });
          }
          seen.runs++;
        },
      ),
      runs(300),
    );
    expect(seen.refused).toBeGreaterThan(seen.runs / 10);
    expect(seen.refused).toBeLessThan((seen.runs * 9) / 10);
  });
});

const BAD = /[\0\p{Surrogate}]/u;
const badText = fc
  .tuple(
    fc.string({ maxLength: 3 }),
    fc.constantFrom("\0", "\uD83D", "\uDE00", "\uDE00\uD83D"),
    fc.constantFrom("", "x", "é"),
  )
  .map((parts) => parts.join(""));

// Where in an entry the text goes: a field Scryfall documents, or one it added since,
// nested, as a value or as a key.
const place = fc.oneof(
  fc.constantFrom("name", "code", "block", "parent_set_code").map((field) => ({ field })),
  fc.array(fc.constantFrom("a", "b", "0"), { minLength: 1, maxLength: 3 }).map((under) => ({
    under,
    asKey: false,
  })),
  fc.array(fc.constantFrom("a", "b"), { minLength: 1, maxLength: 2 }).map((under) => ({
    under,
    asKey: true,
  })),
);

describe("text Postgres can't store in a list", () => {
  // Half a surrogate pair in a set's name reached Postgres, whose error named nothing (#797).
  it("is refused naming the entry and the field, and ignored on a digital-only set", async () => {
    await fc.assert(
      fc.asyncProperty(
        anyList,
        fc.integer({ min: 1, max: 5 }),
        fc.nat(),
        place,
        badText,
        fc.boolean(),
        async (list, count, pick, where, bad, digital) => {
          const isSets = list === LISTS.sets;
          const at = pick % count;
          const field =
            "field" in where
              ? isSets
                ? where.field
                : where.field === "code"
                  ? "symbol"
                  : "english"
              : undefined;
          const changes: Record<string, unknown> = isSets && digital ? { digital: true } : {};
          let path: string;
          if (field) {
            changes[field] = bad;
            path = field;
          } else {
            const { under, asKey } = where as { under: string[]; asKey: boolean };
            const inner = asKey ? { [bad]: "fine" } : bad;
            const names = ["added", ...under];
            changes.added = under.reduceRight<unknown>((value, key) => ({ [key]: value }), inner);
            path = [...names, ...(asKey ? [JSON.stringify(bad)] : [])].join(".");
          }
          const entries = Array.from({ length: count }, (_, i) =>
            list.entry(i, i === at ? changes : {}),
          );
          const half = Math.ceil(count / 2);
          const { client } = answering((url) =>
            url.includes("page=2")
              ? { data: entries.slice(half), has_more: false }
              : {
                  data: entries.slice(0, half),
                  has_more: true,
                  next_page: `https://api.scryfall.com${list.path}?page=2`,
                },
          );

          const outcome = await settled(list.fetch(client));
          if (isSets && digital) {
            expect(outcome).toEqual({ value: entries.filter((_, i) => i !== at) });
            return;
          }
          const key = isSets ? "code" : "symbol";
          const named = field === key ? JSON.stringify(bad) : `'${isSets ? `s${at}` : `{${at}}`}'`;
          expect(outcome).toEqual({
            error: `${list.what}: ${isSets ? "set" : "symbol"} ${named}: ${path}: has U+0000 or half of a surrogate pair, which Postgres can't store`,
          });
          expect((outcome as { error: string }).error).not.toMatch(BAD);
        },
      ),
      runs(300),
    );
  });
});
