// What an import that fails leaves behind, checked with the real imports, each on a second
// night's file that changes what players see. LCB_PROOFS=full takes the whole of each domain,
// and a normal run a part of it. Each test names its bounds. It stands for runImport
// (src/db/import-run.ts), the saves of card files, prices, tags and rulings (src/db/), the
// text checks on what each source sends (src/lib/parse.ts) and applyTags' lock.
import { hash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { connectForImport } from "@/db/client";
import type { RunOutcome } from "@/db/import-run";
import { rows, type Db } from "@/db/query";
import { createStaging, insertRows } from "@/db/staging";
import { applyTags, TAG_STAGING } from "@/db/tags";
import { createHttpClient } from "@/lib/http-client";
import { importPrices } from "@/lib/mtgjson/import";
import { importScryfall } from "@/lib/scryfall/import";
import { importRulings } from "@/lib/scryfall/rulings";
import { TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import { importTagFile } from "@/lib/scryfall/tag-import";
import { TagTally } from "@/lib/scryfall/tags";
import { hasRealPostgres, resetScryfall, resetTags } from "../db";
import { dayAfter, withTestDatabase } from "../import-helpers";
import { fakeMtgjson, pricesOn } from "../mtgjson-fixtures";
import {
  fakeScryfall,
  fixtureLines,
  fixtureSetList,
  fixtureSymbolList,
  syntheticId,
  syntheticPrinting,
} from "../scryfall-fixtures";
import { artTagLines, fakeScryfallTags, functionTagLines } from "../tag-fixtures";

const full = process.env.LCB_PROOFS === "full";

const database = withTestDatabase();

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type Night = Pick<RunOutcome<Record<string, unknown>>, "status"> & { error?: string };
// Loads a first night's file, and returns a run of the second.
type FirstNight = () => Promise<() => Promise<Night>>;
const client = (fake: { fetch: Fetch }) =>
  createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
const importing = (fake: { fetch: Fetch }) => ({
  ...{ db: database.db, client: client(fake), allowMissing: true },
});

const ruling = (n: number, comment = `Ruling ${n}.`) =>
  JSON.stringify({
    ...{ object: "ruling", oracle_id: syntheticId(n), source: "wotc" },
    ...{ published_at: "2020-01-01", comment },
  });
function fakeRulings(lines: string[], updatedAt = "2026-10-28T21:00:39.000+00:00") {
  const state = { lines, updatedAt };
  const uri = "https://data.scryfall.io/rulings/rulings.jsonl.gz";
  const file = () => gzipSync(`${state.lines.join("\n")}\n`);
  const fetch: Fetch = async (input) =>
    String(input) === uri
      ? new Response(file())
      : Response.json({
          ...{ object: "bulk_data", type: "rulings", updated_at: state.updatedAt },
          ...{ jsonl_download_uri: uri, compressed_size: file().length },
        });
  return { state, fetch };
}

// A line of the file with some fields changed.
const changed = (line: string, changes: Record<string, unknown>) =>
  JSON.stringify({ ...(JSON.parse(line) as object), ...changes });

const succeed = async (run: Promise<Night>) => {
  const night = await run;
  if (night.status !== "succeeded") throw new Error(`the first night: ${night.error}`);
};

// Each second night adds, changes and drops something, and has an odd line or two. The price
// build is for the card file's printings.
const sources = {
  "a card file": async () => {
    const fake = fakeScryfall();
    const run = () => importScryfall(importing(fake));
    await succeed(run());
    Object.assign(fake.state, {
      updatedAt: dayAfter(fake.state.updatedAt),
      lines: [
        ...fixtureLines.slice(1, -1).map((line) => changed(line, { artist: "Someone else" })),
        syntheticPrinting(1, { keywords: ["A new keyword"] }),
        "not JSON",
      ],
      sets: fixtureSetList.data.map((set) => ({ ...set, name: `${String(set.name)} again` })),
    });
    return run;
  },
  "a price build": async () => {
    const fake = fakeMtgjson();
    const run = () => importPrices(importing(fake));
    await succeed(run());
    Object.assign(fake.state, {
      ...{ date: "2026-10-29", version: "5.3.0+20261029" },
      prices: pricesOn("2026-10-29")
        .map((line) => line.replace(",0.25,", ",0.35,"))
        .filter((_, at) => at % 20 !== 5),
    });
    return run;
  },
  "a tag file": async () => {
    const fake = fakeScryfallTags();
    const run = () => importTagFile({ ...importing(fake), kind: "function" });
    await succeed(run());
    Object.assign(fake.state, {
      updatedAt: dayAfter(fake.state.updatedAt),
      oracle_tags: [
        ...functionTagLines.slice(1).map((line) => changed(line, { label: "another label" })),
        changed(functionTagLines[1]!, { id: syntheticId(1), slug: "a-new-tag" }),
      ],
    });
    return run;
  },
  "a rulings file": async () => {
    const fake = fakeRulings([1, 2, 3].map((n) => ruling(n)));
    const run = () => importRulings(importing(fake));
    await succeed(run());
    Object.assign(fake.state, {
      updatedAt: dayAfter(fake.state.updatedAt),
      lines: [ruling(2, "Reworded."), ruling(3), ruling(4)],
    });
    return run;
  },
} satisfies Record<string, FirstNight>;
type Source = keyof typeof sources;

// Every test starts from the four first nights, or from what another test loaded over them.
const secondNights = new Map<Source, () => Promise<Night>>();
beforeAll(async () => {
  await resetTags(database);
  await resetScryfall(database);
  await database.rows(sql`TRUNCATE card_price, card_rulings`);
  for (const [name, firstNight] of Object.entries(sources)) {
    secondNights.set(name as Source, await firstNight());
  }
});

// Every table but the run log, down to its times.
async function tables(): Promise<Record<string, string>> {
  const names = await database.rows<{ name: string }>(
    sql`SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        AND table_name NOT IN ('import_run', 'spatial_ref_sys') ORDER BY 1`,
  );
  const digests = names.map(({ name }) => {
    const table = sql.identifier(name);
    return sql`SELECT ${name}::text AS name,
      coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS digest FROM ${table} t`;
  });
  const held = await database.rows<{ name: string; digest: string }>(
    sql`${sql.join(digests, sql` UNION ALL `)} ORDER BY name`,
  );
  return Object.fromEntries(held.map(({ name, digest }) => [name, digest]));
}

const lastRun = async () =>
  (
    await database.rows<{ id: number; status: string; error: string | null }>(
      sql`SELECT id::int, status, error FROM import_run ORDER BY id DESC LIMIT 1`,
    )
  )[0]!;

// Bounds: one failure at each statement a run sends on its own session, from its lock to its
// COMMIT. A normal run fails only the COMMIT, when all of the save is in the transaction.
describe.runIf(hasRealPostgres)("an import that fails at any statement", () => {
  it.each(Object.keys(sources) as Source[])(
    "leaves every table as it was, and logs the failure: %s",
    async (source) => {
      const run = secondNights.get(source)!;
      const before = await tables();
      const query = Client.prototype.query;
      let sent = 0;
      let failed: number | undefined;
      let fails: (text: unknown) => boolean;
      const spy = vi.spyOn(Client.prototype, "query").mockImplementation(function (
        this: Client,
        ...args: unknown[]
      ) {
        sent += 1;
        const [asked] = args;
        if (
          !failed &&
          fails(typeof asked === "string" ? asked : (asked as { text: string }).text)
        ) {
          failed = sent;
          throw new Error("a made-up failure");
        }
        return Reflect.apply(query, this, args) as never;
      } as never);
      onTestFinished(() => spy.mockRestore());

      const wrong: string[] = [];
      const failWhen = async (when: typeof fails) => {
        [sent, failed, fails] = [0, undefined, when];
        const logged = (await lastRun()).id;
        const night = await run();
        expect.assert(failed);
        const entry = await lastRun();
        if (night.status !== "failed") wrong.push(`${failed}: ${night.status}`);
        if (JSON.stringify(await tables()) !== JSON.stringify(before)) {
          wrong.push(`${failed}: changed a table`);
        }
        if (entry.id <= logged || !entry.error?.includes("a made-up failure")) {
          wrong.push(`${failed}: logged ${JSON.stringify(entry)}`);
        }
        return failed;
      };
      const commit = await failWhen((text) => text === "commit");
      expect(commit).toBeGreaterThan(12);
      for (let at = 1; full && at < commit; at++) await failWhen(() => sent === at);
      expect(wrong).toEqual([]);

      // Without a failure the night changes the tables.
      fails = () => false;
      failed = undefined;
      expect(await run()).toMatchObject({ status: "succeeded" });
      expect(await tables()).not.toEqual(before);
    },
    120_000,
  );
});

describe("text no Postgres column can store", () => {
  // U+0000 and each half of a surrogate pair, alone, after a field's own text and in its place.
  const added = ["\0", "\ud83c", "\udccf"];
  type Path = (string | number)[];

  // Every place in a JSON value that holds text, an object's own keys aside.
  function textsIn(value: unknown): Path[] {
    if (typeof value === "string") return [[]];
    if (value === null || typeof value !== "object") return [];
    return Object.entries(value).flatMap(([key, held]) =>
      textsIn(held).map((path) => [Array.isArray(value) ? Number(key) : key, ...path]),
    );
  }
  function withText<T>(value: T, path: Path, change: (text: string) => string): T {
    if (path.length === 0) return change(value as string) as T;
    const [key, ...rest] = path;
    const copy = (Array.isArray(value) ? [...value] : { ...value }) as Record<string, unknown>;
    copy[key!] = withText(copy[key!], rest, change);
    return copy as T;
  }
  // The value with each of its texts spoiled in each of the six ways, or a few of those from
  // all over it in a normal run.
  const spoiled = <T>(value: T, some: number): T[] => {
    const all = textsIn(value).flatMap((path) =>
      added
        .flatMap((bad) => [(text: string) => text + bad, () => bad])
        .map((change) => withText(value, path, change)),
    );
    if (full) return all;
    return Array.from({ length: some }, (_, n) => all[Math.floor((n * all.length) / some)]!);
  };
  // A run may have 10 odd records.
  const inParts = <T>(list: T[], size: number) =>
    Array.from({ length: Math.ceil(list.length / size) }, (_, n) =>
      list.slice(n * size, (n + 1) * size),
    );

  // The run must be in the log, whatever became of it.
  async function expectLogged(what: string, run: Promise<Night>) {
    const before = (await lastRun()).id;
    const night = await run;
    const entry = await lastRun();
    expect(entry.id > before && entry.status, `${what}: ${night.error}`).toBe(night.status);
    return night.status;
  }
  const forced = (fake: { fetch: Fetch }) => ({ ...importing(fake), force: true });

  it("in any field of a card file or its lists still leaves a run in the log", async () => {
    const run = (state: Parameters<typeof fakeScryfall>[0]) =>
      importScryfall(forced(fakeScryfall(state)));
    const ended = new Set<string>();
    const lines = ["Fire // Ice", "Jinnie Fay"]
      .flatMap((name) => {
        const line = fixtureLines.find((each) => each.includes(`"name":"${name}`))!;
        return spoiled(JSON.parse(line) as Record<string, unknown>, 5);
      })
      // Each has its own ID, so none is odd only for being listed twice.
      .map((printing, n) =>
        JSON.stringify(
          String(printing.id).length === 36 ? { ...printing, id: syntheticId(n) } : printing,
        ),
      );
    for (const night of inParts(lines, 10)) {
      ended.add(await expectLogged(night[0]!, run({ lines: [...fixtureLines, ...night] })));
    }
    for (const set of spoiled(fixtureSetList.data[0]!, 1)) {
      const sets = [set, ...fixtureSetList.data.slice(1)];
      ended.add(await expectLogged(JSON.stringify(set), run({ sets })));
    }
    for (const symbol of spoiled(fixtureSymbolList.data[0]!, 1)) {
      const symbols = [symbol, ...fixtureSymbolList.data.slice(1)];
      ended.add(await expectLogged(JSON.stringify(symbol), run({ symbols })));
    }
    // Some runs go on without what is odd, and others stop.
    expect([...ended].sort()).toEqual(["failed", "succeeded"]);
    if (full) expect(lines.length).toBeGreaterThan(500);
  }, 300_000);

  it("in any field of a tag file or a rulings file still leaves a run in the log", async () => {
    for (const [kind, type, good] of [
      ["function", "oracle_tags", functionTagLines],
      ["art", "art_tags", artTagLines],
    ] as const) {
      const tag = JSON.parse(good[0]!) as { taggings: unknown[] };
      const lines = spoiled({ ...tag, taggings: tag.taggings.slice(0, 1) }, 10).map((spoilt) =>
        JSON.stringify(spoilt),
      );
      for (const night of inParts(lines, 10)) {
        const fake = fakeScryfallTags({ [type]: [...good, ...night] });
        await expectLogged(night[0]!, importTagFile({ ...forced(fake), kind }));
      }
    }
    const rulings = spoiled(JSON.parse(ruling(1)) as object, 10).map((spoilt) =>
      JSON.stringify(spoilt),
    );
    for (const night of inParts(rulings, 10)) {
      await expectLogged(night[0]!, importRulings(forced(fakeRulings([ruling(2), ...night]))));
    }
  }, 300_000);

  it("in any cell of a price build still leaves a run in the log", async () => {
    const run = (state: Parameters<typeof fakeMtgjson>[0]) =>
      importPrices(forced(fakeMtgjson(state)));
    const { prices, cardIdentifiers, date, version } = fakeMtgjson().state;
    const cells = (line: string) => spoiled(line.split(","), 5).map((each) => each.join(","));
    const priced = cells(prices.find((line) => line.includes("tcgplayer"))!);
    const listed = cells(cardIdentifiers.slice(1).find((line) => /^[^,]*,.*-/.test(line))!);
    for (const night of inParts(priced, 5)) {
      await expectLogged(night[0]!, run({ prices: [...prices, ...night] }));
    }
    for (const night of inParts(listed, 5)) {
      await expectLogged(night[0]!, run({ cardIdentifiers: [...cardIdentifiers, ...night] }));
    }
    for (const build of spoiled({ date, version }, 1)) {
      await expectLogged(JSON.stringify(build), run(build));
    }
  }, 300_000);

  // Node quotes the text of a reply that isn't JSON in its error, which the log keeps.
  it("in a reply that isn't JSON still leaves a run in the log", async () => {
    for (const body of ["\0", '{"a":\0', "\\ud800\0"]) {
      // MTGJSON's build file comes with a checksum, which must match.
      const fetch: Fetch = async (input) =>
        new Response(String(input).endsWith(".sha256") ? `${hash("sha256", body)}\n` : body);
      for (const run of [importScryfall, importPrices]) {
        expect(await expectLogged(JSON.stringify(body), run(forced({ fetch })))).toBe("failed");
        expect((await lastRun()).error).toContain("\\u0000");
      }
    }
  });
});

// Bounds: one tag ID in both files, stored as neither kind, a function tag or an art tag,
// with either save first. A normal run takes the ID stored as neither.
describe.runIf(hasRealPostgres)("two tag files saved at once", () => {
  const held = () => database.rows<{ kind: TagKind }>(sql`SELECT kind FROM tag`);
  const save = async (tx: Db, kind: TagKind) => {
    const id = syntheticId(1);
    await createStaging(tx, TAG_STAGING);
    const tag = {
      ...{ id, kind, slug: kind, label: kind, aliases: [], description: null },
      ...{ parentIds: [], childIds: [], taggings: [syntheticId(2)] },
    };
    await insertRows(tx, TAG_STAGING.tags, [[id, JSON.stringify(tag)]]);
    const tally = new TagTally();
    tally.count(tag, "tags", 1);
    const counts = await applyTags(tx, { kind, allowMissing: true, tally });
    return counts.oddRecords.length;
  };

  it("wait for each other, and leave what one after the other would", async () => {
    for (const stored of full ? [null, ...TAG_KINDS] : [null]) {
      for (const first of TAG_KINDS) {
        const what = `${stored} stored, ${first} first`;
        await resetTags(database);
        if (stored) await database.db.transaction((tx) => save(tx, stored));
        const second = first === "art" ? "function" : "art";
        const [one, other] = [connectForImport(), connectForImport()];
        let done = false;
        let waiting: Promise<number> | undefined;
        const skippedFirst = await one.withSession(async (db) =>
          db.transaction(async (tx) => {
            const skipped = await save(tx, first);
            waiting = other
              .withSession((late) => late.transaction((its) => save(its, second)))
              .finally(() => (done = true));
            // The second must be seen waiting for the table before the first commits.
            await vi.waitFor(
              async () => {
                const locks = await rows(
                  tx,
                  sql`SELECT FROM pg_locks WHERE relation = 'tag'::regclass AND NOT granted
                    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
                );
                expect(locks, what).toHaveLength(1);
              },
              { timeout: 5000, interval: 5 },
            );
            expect(done, what).toBe(false);
            return skipped;
          }),
        );
        const skippedSecond = await waiting!;
        const winner = stored ?? first;
        expect(await held(), what).toEqual([{ kind: winner }]);
        expect([skippedFirst, skippedSecond], what).toEqual([
          first === winner ? 0 : 1,
          second === winner ? 0 : 1,
        ]);
      }
    }
  }, 60_000);
});
