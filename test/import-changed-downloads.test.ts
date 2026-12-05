// Each import, run on a download changed the way upstream data goes wrong, keeps four
// promises:
// - --check and the real run agree: both pass, or both fail.
// - A failed run logs one failed run.
// - On empty tables, a run's counts equal the rows it stored.
// - It stops asking: no run makes CAP requests.
// Five fixes on Nov 29 (#795, #801, #803, #805, #806) each met one of these changes.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHttpClient } from "@/lib/http-client";
import { checkPrices, importPrices } from "@/lib/mtgjson/import";
import { checkScryfall, importScryfall } from "@/lib/scryfall/import";
import { checkTags, importTagFile } from "@/lib/scryfall/tag-import";
import { openTestDatabase, resetScryfall, resetTags, type TestDatabase } from "./db";
import { cardIdentifierLines, fakeMtgjson } from "./mtgjson-fixtures";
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

// What a fresh run's counts must match in the database.
type Counts = Record<string, number> & { printings?: { added: number } };
const STORED: Record<Source, (counts: Counts) => Promise<string[]>> = {
  tags: async (c) => {
    const tags = await count(sql`SELECT count(*)::int AS n FROM tag`);
    const taggings = await count(sql`SELECT count(*)::int AS n FROM tagging`);
    const problems = [];
    if (c.tags !== c.tagsAdded || c.tagsAdded !== tags) {
      problems.push(`reported ${c.tags} tags read and ${c.tagsAdded} added, but stored ${tags}`);
    }
    if (c.taggings !== c.taggingsAdded || c.taggingsAdded !== taggings) {
      problems.push(
        `reported ${c.taggings} taggings read and ${c.taggingsAdded} added, but stored ${taggings}`,
      );
    }
    return problems;
  },
  scryfall: async (c) => {
    const printings = await count(sql`SELECT count(*)::int AS n FROM card_printing`);
    const added = c.printings?.added;
    return c.kept !== added || added !== printings
      ? [`reported ${c.kept} printings kept and ${added} added, but stored ${printings}`]
      : [];
  },
  prices: async (c) => {
    const prices = await count(sql`SELECT count(*)::int AS n FROM card_price`);
    return c.added !== prices ? [`reported ${c.added} prices added, but stored ${prices}`] : [];
  },
};

interface Case {
  name: string;
  source: Source;
  // The download, changed.
  fetch: () => Fetch;
  // Runs before the checked run, on the same tables.
  before?: () => Promise<void>;
  // False when an earlier run already filled the tables the counts describe.
  fresh?: boolean;
}

const opponent = tagIds.opponentSacrificeMatters;
const tagsWith = (lines: string[]) => fakeScryfallTags({ oracle_tags: lines }).fetch;
const firstPrinting = JSON.parse(fixtureLines[0]!) as Record<string, unknown> & { id: string };
const scryfallWith = (lines: string[]) => fakeScryfall({ lines }).fetch;
const trk = fixtureSetList.data.find((set) => set.code === "trk") as Record<string, unknown>;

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
  },
  {
    name: "tags: a line twice",
    source: "tags",
    fetch: () =>
      tagsWith([tagLine(opponent), tagLine(opponent), tagLine(tagIds.synergySacrificeSelf)]),
  },
  {
    name: "tags: a truncated download",
    source: "tags",
    fetch: () => {
      const fake = fakeScryfallTags();
      const file = fake.file("oracle_tags");
      return async (input, init) =>
        String(input) === fake.fileUri("oracle_tags")
          ? new Response(file.subarray(0, Math.floor(file.length / 2)))
          : fake.fetch(input, init);
    },
  },
  {
    name: "card file: a line twice",
    source: "scryfall",
    fetch: () => scryfallWith([...fixtureLines, fixtureLines[0]!]),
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
  },
  {
    name: "card file: a line again, its ID in capitals",
    source: "scryfall",
    fetch: () =>
      scryfallWith([
        ...fixtureLines,
        JSON.stringify({ ...firstPrinting, id: firstPrinting.id.toUpperCase() }),
      ]),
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
        updatedAt: "2026-10-29T09:05:49.381+00:00",
      }).fetch,
  },
  {
    name: "prices: an MTGJSON ID listed twice",
    source: "prices",
    before: () => loadScryfall(),
    fetch: () =>
      fakeMtgjson({ cardIdentifiers: [...cardIdentifierLines, cardIdentifierLines.at(-1)!] }).fetch,
  },
];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const failedRuns = () =>
  count(sql`SELECT count(*)::int AS n FROM import_run WHERE status = 'failed'`);

describe("imports on changed downloads", { timeout: 60_000 }, () => {
  it.each(CASES)("$name", async ({ source, fetch, before, fresh = true }) => {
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
    if ((checkError === undefined) === runFailed) {
      problems.push(
        checkError === undefined
          ? `--check passed, but the run ${run.status}: ${run.error}`
          : `--check failed (${checkError}), but the run ${run.status}`,
      );
    }
    const logged = (await failedRuns()) - failedBefore;
    if (runFailed && logged !== 1) {
      problems.push(`the run ${run.status} and logged ${logged} failed runs, not 1`);
    }
    if (fake.total() >= CAP) {
      const [url, times] = fake.most();
      problems.push(`made ${fake.total()} requests, ${times} of them to ${url}`);
    }
    if (!runFailed && fresh) problems.push(...(await STORED[source]((run.counts ?? {}) as Counts)));
    expect(problems).toEqual([]);
  });
});
