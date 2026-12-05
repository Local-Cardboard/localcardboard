// Each import, run on a download changed the way upstream data goes wrong, keeps its
// promises:
// - --check and the real run both take the download, or both refuse it, as the case
//   expects. A refusal names the problem, and logs one failed run.
// - A run that takes it shows the change reached the step meant for it: an odd record on
//   the changed line, a repeated line counted, a set's code handed on.
// - On empty tables, what a run reports added is what it stored, and it stored something.
// - It stops asking: no run makes CAP requests.
// Five fixes on Nov 29 (#795, #801, #803, #805, #806) each met one of these changes.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHttpClient } from "@/lib/http-client";
import { checkPrices, importPrices } from "@/lib/mtgjson/import";
import { checkScryfall, importScryfall } from "@/lib/scryfall/import";
import { checkTags, importTagFile } from "@/lib/scryfall/tag-import";
import { openTestDatabase, resetScryfall, resetTags, type TestDatabase } from "./db";
import { cardIdentifierLines, fakeMtgjson, IDENTIFIER_ROWS } from "./mtgjson-fixtures";
import { fakeScryfall, fixtureLines, fixtureSetList } from "./scryfall-fixtures";
import { changedTagLine, fakeScryfallTags, tagIds, tagLine } from "./tag-fixtures";

const CAP = 200;
type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type Client = ReturnType<typeof createHttpClient>;
type Source = "tags" | "scryfall" | "prices";
type Outcome = { status: string; error?: string; counts?: Record<string, unknown> };

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
});
afterAll(async () => {
  await database.close();
});

const count = async (query: ReturnType<typeof sql>) =>
  (await database.rows<{ n: number }>(query))[0]!.n;
const clientOf = (fetch: Fetch) => createHttpClient({ fetch, sleep: async () => {} });

// A fetch that counts what it is asked, and answers 404 from the CAP-th request on.
function capped(fetch: Fetch) {
  const asked = new Map<string, number>();
  let total = 0;
  const wrapped: Fetch = async (input, init) => {
    total += 1;
    const url = String(input);
    asked.set(url, (asked.get(url) ?? 0) + 1);
    if (total >= CAP) return new Response("request cap", { status: 404 });
    return fetch(input, init);
  };
  const most = () => [...asked].sort((a, b) => b[1] - a[1])[0]!;
  return { fetch: wrapped, total: () => total, most };
}

const CHECK: Record<Source, (client: Client) => Promise<unknown>> = {
  tags: (client) => checkTags(client),
  scryfall: (client) => checkScryfall(client),
  prices: (client) => checkPrices(client),
};
const RUN: Record<Source, (client: Client) => Promise<Outcome>> = {
  tags: (client) => importTagFile({ kind: "function", db: database.db, client }),
  scryfall: (client) => importScryfall({ db: database.db, client }),
  prices: (client) => importPrices({ db: database.db, client }),
};

async function loadScryfall() {
  const outcome = await importScryfall({ db: database.db, client: clientOf(fakeScryfall().fetch) });
  if (outcome.status === "failed")
    throw new Error(`the first Scryfall run failed: ${outcome.error}`);
}

type Counts = Record<string, number> & {
  oddRecords?: { line: number; id?: string }[];
  printings?: { added: number };
  sets?: { added: number; markedMissing: number };
};
type Check = (counts: Counts) => string[] | Promise<string[]>;

// On empty tables, what a run reports added is what it stored, and it stored something.
const STORED: Record<Source, Check> = {
  tags: async (c) => {
    const tags = await count(sql`SELECT count(*)::int AS n FROM tag`);
    const taggings = await count(sql`SELECT count(*)::int AS n FROM tagging`);
    return c.tagsAdded === tags && c.taggingsAdded === taggings && tags > 0 && taggings > 0
      ? []
      : [
          `reported ${c.tagsAdded} tags and ${c.taggingsAdded} taggings added, but stored ${tags} and ${taggings}`,
        ];
  },
  scryfall: async (c) => {
    const printings = await count(sql`SELECT count(*)::int AS n FROM card_printing`);
    return c.printings?.added === printings && printings > 0
      ? []
      : [`reported ${c.printings?.added} printings added, but stored ${printings}`];
  },
  prices: async (c) => {
    const prices = await count(sql`SELECT count(*)::int AS n FROM card_price`);
    return c.added === prices && prices > 0
      ? []
      : [`reported ${c.added} prices added, but stored ${prices}`];
  },
};

const oddAt =
  (line: number, id: string): Check =>
  (c) =>
    c.oddRecords?.some((odd) => odd.line === line && odd.id?.toLowerCase() === id.toLowerCase())
      ? []
      : [`line ${line} isn't listed as odd under ${id}`];
// TagTally counts only the tags a run applies: none an odd record names, whichever line
// comes first (#795).
const countsOnlyApplied: Check = (c) =>
  c.tags === c.tagsAdded && c.taggings === c.taggingsAdded
    ? []
    : [
        `reported ${c.tags} tags and ${c.taggings} taggings read, but applied ${c.tagsAdded} and ${c.taggingsAdded}`,
      ];
const oneRepeat: Check = (c) =>
  c.repeated === 1 ? [] : [`reported ${c.repeated} repeated lines, not 1`];

interface Case {
  name: string;
  source: Source;
  // The download, changed.
  fetch: () => Fetch;
  // Runs before the checked run, on the same tables.
  before?: () => Promise<void>;
  // False when an earlier run already filled the tables the counts describe.
  fresh?: boolean;
  // The error --check and the run must give, when they must refuse the download.
  refuses?: RegExp;
  // When they must take it: what shows the change reached the step meant for it.
  reached?: Check[];
}

const opponent = tagIds.opponentSacrificeMatters;
const tagsWith = (lines: string[]) => fakeScryfallTags({ oracle_tags: lines }).fetch;
const firstPrinting = JSON.parse(fixtureLines[0]!) as Record<string, unknown> & { id: string };
const scryfallWith = (lines: string[]) => fakeScryfall({ lines }).fetch;
const trk = fixtureSetList.data.find((set) => set.code === "trk") as Record<string, unknown>;
// A day after the fixture's card file, so the second run reads a newer file.
const nextDay = new Date(Date.parse(fakeScryfall().state.updatedAt) + 86_400_000)
  .toISOString()
  .replace("Z", "+00:00");

const CASES: Case[] = [
  {
    name: "tags: an odd line before its valid line",
    source: "tags",
    fetch: () =>
      tagsWith([
        changedTagLine(opponent, { slug: "" }),
        tagLine(opponent),
        tagLine(tagIds.synergySacrificeSelf),
      ]),
    reached: [oddAt(1, opponent), countsOnlyApplied],
  },
  {
    name: "tags: an odd line before its valid line, the ID in capitals",
    source: "tags",
    fetch: () =>
      tagsWith([
        changedTagLine(opponent, { id: opponent.toUpperCase(), slug: "" }),
        tagLine(opponent),
        tagLine(tagIds.synergySacrificeSelf),
      ]),
    reached: [oddAt(1, opponent), countsOnlyApplied],
  },
  {
    name: "tags: a line twice",
    source: "tags",
    fetch: () =>
      tagsWith([tagLine(opponent), tagLine(opponent), tagLine(tagIds.synergySacrificeSelf)]),
    reached: [oddAt(2, opponent)],
  },
  {
    name: "card file: a line twice",
    source: "scryfall",
    fetch: () => scryfallWith([...fixtureLines, fixtureLines[0]!]),
    reached: [oneRepeat],
  },
  {
    name: "card file: a line twice, the second changed",
    source: "scryfall",
    // set_name is a top-level field on every printing, so the changed line still passes
    // the shape check.
    fetch: () =>
      scryfallWith([
        ...fixtureLines,
        JSON.stringify({
          ...firstPrinting,
          set_name: `${String(firstPrinting.set_name)} (changed)`,
        }),
      ]),
    reached: [oddAt(1, firstPrinting.id)],
  },
  {
    name: "card file: a line again, its ID in capitals",
    source: "scryfall",
    fetch: () =>
      scryfallWith([
        ...fixtureLines,
        JSON.stringify({ ...firstPrinting, id: firstPrinting.id.toUpperCase() }),
      ]),
    reached: [oneRepeat],
  },
  {
    name: "set list: next_page loops back to its own page",
    source: "scryfall",
    fetch: () => {
      const fake = fakeScryfall();
      return async (input, init) => {
        const { href, pathname, search } = new URL(String(input));
        return pathname === "/sets" && !search
          ? Response.json({
              object: "list",
              has_more: true,
              next_page: href,
              data: fake.state.sets,
            })
          : fake.fetch(input, init);
      };
    },
    refuses: /set list.*links back/,
  },
  {
    name: "set list: a new set takes a dropped set's code",
    source: "scryfall",
    before: () => loadScryfall(),
    fresh: false,
    fetch: () =>
      fakeScryfall({
        sets: fixtureSetList.data.map((set) =>
          set === trk ? { ...trk, id: "00000000-0000-4000-8000-000000000900" } : set,
        ),
        lines: fixtureLines.filter((line) => !line.includes(`"set_id":"${String(trk.id)}"`)),
        updatedAt: nextDay,
      }).fetch,
    // The dropped set keeps its row and its code, and the new set takes the code too
    // (decision 145).
    reached: [
      async (c) => {
        const holders = await count(
          sql`SELECT count(*)::int AS n FROM card_set WHERE code = ${String(trk.code)}`,
        );
        return c.sets?.added === 1 && c.sets.markedMissing === 1 && holders === 2
          ? []
          : [
              `added ${c.sets?.added} sets and marked ${c.sets?.markedMissing} missing, and ${holders} sets hold its code, not 1, 1 and 2`,
            ];
      },
    ],
  },
  {
    name: "prices: an MTGJSON ID listed twice",
    source: "prices",
    before: () => loadScryfall(),
    fetch: () =>
      fakeMtgjson({ cardIdentifiers: [...cardIdentifierLines, cardIdentifierLines.at(-1)!] }).fetch,
    reached: [
      (c) =>
        c.identifierRows === IDENTIFIER_ROWS + 1
          ? []
          : [`read ${c.identifierRows} ID rows, not ${IDENTIFIER_ROWS + 1}`],
    ],
  },
];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const failedRuns = () =>
  count(sql`SELECT count(*)::int AS n FROM import_run WHERE status = 'failed'`);

describe("imports on changed downloads", { timeout: 60_000 }, () => {
  // A loop, not it.each, so a case's whole name shows when it fails.
  for (const { name, source, fetch, before, fresh = true, refuses, reached } of CASES) {
    it(name, async () => {
      await resetScryfall(database);
      await resetTags(database);
      await before?.();

      const fake = capped(fetch());
      const client = clientOf(fake.fetch);
      let checkError: string | undefined;
      try {
        await CHECK[source](client);
      } catch (error) {
        checkError = message(error);
      }
      const failedBefore = await failedRuns();
      let run: Outcome;
      try {
        run = await RUN[source](client);
      } catch (error) {
        run = { status: "threw", error: message(error) };
      }
      const runFailed = run.status === "failed" || run.status === "threw";

      const problems: string[] = [];
      const logged = (await failedRuns()) - failedBefore;
      if (refuses) {
        if (!refuses.test(checkError ?? "")) {
          problems.push(`--check should refuse it with ${refuses}, but ${checkError ?? "passed"}`);
        }
        if (!runFailed || !refuses.test(run.error ?? "")) {
          problems.push(
            `the run should refuse it with ${refuses}, but ${run.status}: ${run.error}`,
          );
        }
        if (logged !== 1)
          problems.push(`the run ${run.status} and logged ${logged} failed runs, not 1`);
      } else {
        if (checkError !== undefined)
          problems.push(`--check should take it, but failed: ${checkError}`);
        if (run.status !== "succeeded") {
          problems.push(
            `the run should take it, but ${run.status}${run.error ? `: ${run.error}` : ""}`,
          );
        } else {
          const counts = run.counts as Counts;
          for (const check of reached ?? []) problems.push(...(await check(counts)));
          if (fresh) problems.push(...(await STORED[source](counts)));
        }
      }
      if (fake.total() >= CAP) {
        const [url, times] = fake.most();
        problems.push(`made ${fake.total()} requests, ${times} of them to ${url}`);
      }
      expect(problems).toEqual([]);
    });
  }
});
