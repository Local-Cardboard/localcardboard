// Proofs about what the website and the release tools rely on: a card page's first reply
// (src/db/card-page.ts), the time on a listing (lastUpdatedText in src/db/stock.ts), a search's
// warnings (warningsFor), the documentation lists and tree check in .github/workflows/ci.yml,
// backend_inputs in deploy/dev/sync.sh, migrationStatus, deploy/check/recovery.sql and the cache
// of src/tools/dev-assets.ts. Each runs the real code on every value of a finite domain, which its
// comment names. A normal run takes a small domain. LCB_PROOFS=full takes the whole one.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SQL, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { type Db, rows } from "@/db/query";
import { search } from "@/db/search/engine";
import { warningsFor } from "@/db/search/refusals";
import { loadShops } from "@/db/shops";
import { cardStockRows } from "@/db/stock";
import { createHttpClient } from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport, type ScryfallStandIn } from "@/lib/http-client/scryfall-transport";
import { type Part, readSearch, type SearchReading } from "@/lib/search/reader";
import { createDevAssetsHandler } from "@/tools/dev-assets";
import { migrationStatus } from "@/tools/migration-status";
import type { CardFound } from "@localcardboard/contracts";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { onLinux } from "../linux-only";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { layoutLines, loadPrintings, loadStock, searchLines } from "../search-fixtures";

const full = process.env.LCB_PROOFS === "full";
const root = "../..";
const linux = onLinux("proofs/web-tools.test.ts", "the dev machine's updater");
const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");

/** The Bash that a step of ci.yml runs. */
function stepScript(id: string): string {
  const step = workflow.split(/^ {6}- /m).find((part) => part.includes(`        id: ${id}\n`));
  const block = step?.match(/^ {8}run: \|\n((?: {10}[^\n]*\n|\n)+)/m)?.[1];
  if (!block) throw new Error(`Read the ${id} step's Bash from ci.yml`);
  return block.replace(/^ {10}/gm, "");
}

/** What the script prints, run as GitHub runs it. */
function bash(script: string, env: Record<string, string> = {}): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "lcb-web-tools-"));
  try {
    writeFileSync(join(dir, "script"), script);
    return execFileSync("bash", ["script"], {
      cwd: dir,
      env: { NODE_ENV: "test", PATH: process.env.PATH, LC_ALL: "C.UTF-8", ...env },
      maxBuffer: 1 << 28,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("with a card database", () => {
  const BOLT = "4457ed35-7c10-48c8-9776-456485fdf070";
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetScryfall(database);
    await resetShops(database);
    await loadShops(database.db, [testShop("shop")]);
  });
  afterAll(async () => {
    await resetScryfall(database);
    await resetShops(database);
    await database.close();
  });

  // Cards of one to three printings, each printing in stock or not, with pages of one to three
  // and every cursor: none, each printing and one the card doesn't have. A normal run stops at two.
  // Stock that changes between two pages can skip a printing. Clients then start again
  // (docs/api/cards.md).
  it("always answers a request without a cursor, and lists every printing once from there", async () => {
    let asked = 0;
    for (let count = 1; count <= (full ? 3 : 2); count++) {
      await resetScryfall(database);
      const ids = Array.from({ length: count }, (_, i) => syntheticId(i + 1));
      await loadPrintings(
        database,
        ids.map((_, i) => syntheticPrinting(i + 1)),
      );
      for (let stocked = 0; stocked < 2 ** count; stocked++) {
        await database.rows(sql`TRUNCATE stock_line, stock_arrival`);
        const held = ids.filter((_, i) => stocked & (1 << i));
        await loadStock(
          database,
          held.map((scryfallId) => ({ shop: "shop", scryfallId })),
        );
        for (let size = 1; size <= 3; size++) {
          const pages = new Map<string, CardFound>();
          for (const cursor of ["", ...ids, syntheticId(9)]) {
            const query = `pageSize=${size}${cursor && `&cursor=${cursor}`}`;
            const request = new Request(`http://localhost/api/cards/${BOLT}?${query}`);
            const { response } = await answerCard(database.db, request, { cardKey: BOLT });
            const reply = (await response.json()) as CardFound | { ok: false; refusal: string };
            if (!cursor) expect(reply).toMatchObject({ ok: true });
            if (reply.ok) pages.set(cursor, reply);
            else expect(reply.refusal).toBe("invalid-cursor");
            asked++;
          }
          const listed: string[] = [];
          let next: string | null = "";
          for (let page = 0; next !== null && page <= count; page++) {
            const { printings, nextCursor }: CardFound = pages.get(next)!;
            listed.push(...printings.map(({ scryfallId }) => scryfallId));
            next = nextCursor;
          }
          expect(listed.toSorted()).toEqual(ids);
        }
      }
    }
    expect(asked).toBe(full ? 186 : 66);
  });

  // to_char writes each part of a time by itself, so every day, every second of a day and every
  // microsecond of two milliseconds stand for every time. A normal run takes the days of 40 years
  // and the minutes of a day.
  it("writes a listing's times so that their text sorts as they do", async () => {
    const { sql: statement } = new PgDialect().sqlToQuery(cardStockRows(sql`true`, sql`shop`));
    const text = /to_char\(line\.updated_at AT TIME ZONE 'UTC',\s*'[^']+'\)/.exec(statement)![0];
    const days = full ? ["0001-01-01", "9999-12-31"] : ["2000-01-01", "2039-12-31"];
    const series: [string, string, string, number][] = [
      [
        `${days[0]} 23:59:59.999999Z`,
        `${days[1]} 23:59:59.999999Z`,
        "24 hours",
        full ? 3_652_059 : 14_610,
      ],
      [
        "2026-12-31 00:00:00Z",
        "2027-01-01 00:00:00Z",
        full ? "1 second" : "1 minute",
        full ? 86_401 : 1_441,
      ],
      ["2026-12-31 23:59:59.998Z", "2027-01-01 00:00:00Z", "1 microsecond", 2_001],
    ];
    for (const [from, to, step, count] of series) {
      const found = await database.rows(sql`
        SELECT count(*)::int AS times, count(*) FILTER (WHERE length(text) <> 24)::int AS uneven,
          count(*) FILTER (WHERE text < before)::int AS swapped,
          count(*) FILTER (WHERE text = before)::int AS same
        FROM (SELECT text, lag(text) OVER (ORDER BY updated_at) AS before
          FROM (SELECT updated_at, ${sql.raw(text)} COLLATE "C" AS text
            FROM generate_series(${from}::timestamptz, ${to}, ${step}) AS line(updated_at)) AS times) AS pairs`);
      // Times in one millisecond read alike.
      const same = step === "1 microsecond" ? 1_998 : 0;
      expect(found).toEqual([{ times: count, uneven: 0, swapped: 0, same }]);
    }
  }, 120_000);

  // Every order of recovery.sql's rows, and a change to every column a row can hold. The test
  // reads the columns from the database, so a new one is checked too.
  it("compares a restored table by all its rows and columns, in any order", async () => {
    await resetScryfall(database);
    const printings = [1, 2, 3].map((n) => syntheticPrinting(n));
    await loadPrintings(database, printings);
    await loadShops(
      database.db,
      ["a", "b", "c"].map((slug) => testShop(slug)),
    );
    await loadStock(
      database,
      ["a", "b", "c"].map((shop, i) => ({ shop, scryfallId: syntheticId(i + 1) })),
    );
    await database.rows(sql`INSERT INTO shop_click (shop_id, scryfall_id, page)
      SELECT shop_id, scryfall_id, 'card' FROM stock_line`);
    const digests = [
      ...readFileSync(join(root, "deploy/check/recovery.sql"), "utf8").matchAll(
        /^SELECT '(\w+)', count[^;]+/gm,
      ),
    ];
    expect(digests).toHaveLength(5);
    const other: Record<string, string> = {
      integer: "COALESCE(value, 0) + 1",
      text: "CASE value WHEN 'card' THEN 'search' ELSE COALESCE(value, '') || 'x' END",
      boolean: "NOT COALESCE(value, false)",
      uuid: "'00000000-0000-4000-8000-0000000000ff'::uuid",
      jsonb: `COALESCE(value, '{}') || '{"note": 1}'`,
      "timestamp with time zone": "COALESCE(value, now()) + interval '1 microsecond'",
      numeric: "COALESCE(value, 0) + 0.01",
      "double precision": "COALESCE(value, 0) + 0.5",
      geography: "'POINT(1 1)'::geography",
      character: "'ZZ'",
      inventory_route: `(SELECT one FROM unnest(enum_range(NULL::inventory_route)) AS one
        WHERE one IS DISTINCT FROM value LIMIT 1)`,
      date: "COALESCE(value, now()::date) + 1",
    };
    for (const [statement, table = ""] of digests) {
      await database.db.transaction(async (tx) => {
        const read = (query: SQL) => rows<Record<string, unknown>>(tx, query);
        const digest = async () => {
          const [row] = await read(sql.raw(statement));
          expect(row).toMatchObject({ count: expect.anything() as unknown });
          return JSON.stringify(row);
        };
        const real = sql.identifier(table);
        const columns =
          await read(sql`SELECT attname AS name, format_type(atttypid, atttypmod) AS type
          FROM pg_attribute WHERE attrelid = ${`public.${table}`}::regclass AND attnum > 0
            AND NOT attisdropped AND attgenerated = ''`);
        const names = sql.join(
          columns.map(({ name }) => sql.identifier(name as string)),
          sql`, `,
        );
        // A copy that hides the real table, with its computed columns and none of its rules.
        await read(sql`CREATE TEMP TABLE ${real} (LIKE public.${real} INCLUDING GENERATED)`);
        const fill = async (order: SQL) => {
          await read(sql`TRUNCATE pg_temp.${real}`);
          await read(sql`INSERT INTO pg_temp.${real} (${names})
            SELECT ${names} FROM public.${real} ORDER BY ${order}`);
        };
        await fill(sql`ctid`);
        const restored = await digest();
        const [{ first, second } = {}] = await read(sql`SELECT min(ctid)::text AS first,
          max(ctid)::text AS second FROM public.${real}`);
        for (const order of [`ctid DESC`, `ctid = '${first}'`, `ctid = '${second}'`]) {
          await fill(sql.raw(order));
          expect(await digest()).toBe(restored);
        }
        for (const { name, type } of columns as { name: string; type: string }[]) {
          const change = other[type.replace(/\(.*/, "")];
          if (!change) throw new Error(`Give ${table}.${name} another ${type}`);
          const column = sql.identifier(name);
          const value = sql.raw(change.replaceAll("value", `"${name}"`));
          await fill(sql`ctid`);
          await read(sql`UPDATE pg_temp.${real} SET ${column} = ${value}
            WHERE ctid = (SELECT min(ctid) FROM pg_temp.${real})`);
          expect(await digest(), `${table}.${name}`).not.toBe(restored);
          // A click has no key, so two can differ in one column alone.
          if (table !== "shop_click") continue;
          const twins = [];
          for (const [a, b] of [
            [column, value],
            [value, column],
          ]) {
            const each = (one: SQL | typeof column) =>
              sql.join(
                columns.map((c) => (c.name === name ? one : sql.identifier(c.name as string))),
                sql`, `,
              );
            await read(sql`TRUNCATE pg_temp.${real}`);
            for (const one of [a!, b!])
              await read(sql`INSERT INTO pg_temp.${real} (${names})
                SELECT ${each(one)} FROM public.${real} ORDER BY ctid LIMIT 1`);
            twins.push(await digest());
          }
          expect(twins[0], name).toBe(twins[1]);
        }
        await read(sql`DROP TABLE pg_temp.${real}`);
      });
    }
  });

  // Every way to show results, over printings that share cards and pictures.
  it("gives each result of a search its own printing", async () => {
    await resetScryfall(database);
    await loadPrintings(database, [
      ...searchLines,
      ...layoutLines,
      ...[1, 2, 3].map((n) => syntheticPrinting(n)),
    ]);
    for (const unique of ["cards", "art", "prints"]) {
      for (const order of ["name", "released", "usd", "edhrec"]) {
        const text = `include:unstocked include:extras unique:${unique} order:${order} cmc>=0`;
        const result = await search(database.db, { text, pageSize: 100 });
        if (!result.ok) throw new Error(result.message);
        const keys = result.cards.map(({ printing, cardKey }) => printing?.scryfallId ?? cardKey);
        expect(keys.length).toBeGreaterThan(20);
        expect(new Set(keys).size).toBe(keys.length);
      }
    }
  });
});

describe("the dev server's cache", () => {
  const id = syntheticId(1);
  const data = JSON.parse(syntheticPrinting(1)) as Record<string, unknown>;
  const row = { scryfall_id: id, oracle_id: data.oracle_id, card_key: data.oracle_id, data };
  const db = { execute: async () => [row] } as unknown as Db;
  const PICTURE = "RIFF\x16\0\0\0WEBPVP8L\n\0\0\0/\0\0\0\x10\x88\x88\b\0\0";
  const answer = (url: string) =>
    url.endsWith("/rulings")
      ? Response.json({ object: "list", has_more: false, data: [] })
      : new Response(Buffer.from(PICTURE, "latin1"), { headers: { "Content-Type": "image/webp" } });

  /** A connection that waits to open, or a sent request that waits for its answer. */
  type Step = { url: string; sent: boolean; end: (works: boolean) => void };
  type Network = ScryfallStandIn & { open: Step[]; twice: string[] };
  const connect: typeof scryfallTransport.open = async (url, _headers, standIn) => {
    const { open, twice } = standIn as Network;
    const step = (sent: boolean) =>
      new Promise<void>((resolve, reject) => {
        const one: Step = {
          url,
          sent,
          end: (works) => {
            open.splice(open.indexOf(one), 1);
            if (works) resolve();
            else reject(new Error("offline"));
          },
        };
        open.push(one);
      });
    if (open.some((one) => one.url === url)) twice.push(url);
    await step(false);
    return async () => {
      await step(true);
      return answer(url);
    };
  };

  // Every order of up to `most` events: someone asks for a file, or a connection or an answer
  // works or fails. Rulings can be asked for afresh too, also at the moment another request reads
  // the saved ones. Files are read in their own time, so this is a test and not a proof.
  const pictures = [[`/images/${id}/thumb.webp`], [`/images/${id}/grid.webp`]];
  const rulings = [`/rulings/${id}`, `/rulings/${id}?refresh=1`];
  it.each([
    { files: "pictures", asks: pictures, saved: false, most: full ? 5 : 2 },
    {
      files: "rulings",
      asks: [...rulings.map((one) => [one]), rulings],
      saved: false,
      most: full ? 4 : 2,
    },
    {
      files: "saved rulings",
      asks: [...rulings.map((one) => [one]), rulings],
      saved: true,
      most: full ? 4 : 2,
    },
  ])(
    "downloads its $files once at a time and answers everyone who asked",
    async ({ asks, saved, most }) => {
      const opened = vi.spyOn(scryfallTransport, "open").mockImplementation(connect);
      onTestFinished(() => opened.mockRestore());
      let paths = 0;
      const follow = async (path: number[]): Promise<number> => {
        const cacheDir = mkdtempSync(join(tmpdir(), "lcb-web-tools-"));
        const network: Network = { port: 0, open: [], twice: [] };
        const { open } = network;
        const handle = createDevAssetsHandler({
          db,
          cacheDir,
          rulingsCacheDir: cacheDir,
          createClient: (options) =>
            createHttpClient({
              ...options,
              sleep: async () => {},
              maxRetries: 0,
              allowUrl: isScryfall,
              scryfallStandIn: network,
            }),
        });
        const replies: Promise<Response>[] = [];
        const waiting: string[] = [];
        const ask = (files: string[]) => {
          for (const file of files) {
            const { href, pathname } = new URL(file, "http://localhost");
            waiting.push(pathname);
            const left = () => waiting.splice(waiting.indexOf(pathname), 1);
            replies.push(handle(new Request(href)).finally(left));
          }
        };
        // Everyone still waiting has a download open, or waits for a connection before theirs.
        const settle = async () => {
          await new Promise((resolve) => setTimeout(resolve, 4));
          const settled = () =>
            open.some(({ sent }) => !sent) || open.length >= new Set(waiting).size;
          await vi.waitUntil(settled, { interval: 2, timeout: 10_000 });
        };
        const answers = async () => {
          while (waiting.length) {
            for (const one of [...open]) one.end(true);
            await settle();
          }
          return (await Promise.all(replies)).map(({ status }) => status);
        };
        const moves = () => [
          ...asks.map((files) => () => ask(files)),
          ...open.flatMap(({ end }) => [() => end(true), () => end(false)]),
        ];
        if (saved) {
          ask(asks[0]!);
          await answers();
        }
        for (const move of path) {
          moves()[move % moves().length]!();
          await settle();
        }
        const next = moves().length;
        for (const status of await answers()) expect([200, 502]).toContain(status);
        // Nobody is left, so a new request reads the file or downloads it again.
        const last = asks.at(-1)!;
        ask(last);
        expect((await answers()).slice(-last.length)).toEqual(last.map(() => 200));
        expect(network.twice).toEqual([]);
        rmSync(cacheDir, { recursive: true });
        paths++;
        return next;
      };
      const explore = async (path: number[]): Promise<void> => {
        const next = await follow(path);
        if (path.length < most)
          await Promise.all(Array.from({ length: next }, (_, move) => explore([...path, move])));
      };
      await explore([]);
      expect(paths).toBeGreaterThan(full ? 300 : 8);
    },
    300_000,
  );
});

describe("a search", () => {
  // Every search of up to three of these pieces, with and without a space between them.
  const PIECES =
    `cat or and - ( ) " ' ! t: t:elf foo:bar mv>= mv:x /a / include: include:unstocked unique:prints unique:zzz order:usd -include:extras , = != “ not:`.split(
      " ",
    );
  function* searches(): Generator<SearchReading> {
    const most = full ? 3 : 2;
    let texts = [""];
    for (let length = 1; length <= most; length++) {
      texts = texts.flatMap((text) =>
        PIECES.flatMap((piece) => (text ? [`${text} ${piece}`, text + piece] : [piece])),
      );
      for (const text of texts) {
        const reading = readSearch(text);
        if (reading.ok) yield reading;
      }
    }
  }

  // The website draws one line per warning and tells them apart by where they start. A search
  // word that is kept can bring one warning of its own (collectKeptWarnings).
  it("has at most one warning that starts at each character", () => {
    let read = 0;
    for (const reading of searches()) {
      const kept = reading.terms
        .filter(({ treatment }) => treatment.kind === "searched")
        .map(({ span }) => ({ text: "", kind: "kept", reason: "", span }) as never);
      const starts = warningsFor(reading, kept).map(({ span }) => span.start);
      if (new Set(starts).size !== starts.length) throw new Error(reading.text);
      read++;
    }
    expect(read).toBe(full ? 80_217 : 1_485);
  });

  // The website's link to matches out of stock adds this word, unless the search gets too long.
  it("means the same with include:unstocked before it", () => {
    const added = "include:unstocked ";
    const meaning = (part: Part | null, from: number): unknown => {
      if (!part) return null;
      if (part.type === "term") {
        const { span, ...term } = part;
        return span.start < from ? null : { ...term, at: [span.start - from, span.end - from] };
      }
      const parts = part.parts.map((one) => meaning(one, from)).filter((one) => one !== null);
      if (parts.length < 2 && !part.negated) return parts[0] ?? null;
      return { join: part.join, negated: part.negated, parts };
    };
    for (const reading of searches()) {
      const longer = readSearch(added + reading.text);
      if (!longer.ok) throw new Error(longer.message);
      const [before, after] = [meaning(reading.root, 0), meaning(longer.root, added.length)];
      if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error(reading.text);
    }
  });
});

describe("a check before a release", () => {
  // Paths of up to four of these pieces, and every character up to U+02FF in a guide's name. A
  // normal run takes two pieces and U+00FF. A path with a line break in it can't pass as
  // documentation in one list alone.
  it("skips the same documentation in CI and in the dev updater", () => {
    const skills = ".agents/skills/";
    const pieces = [
      ..."README AGENTS CLAUDE GLOSSARY .md docs/ agents/ research/ architecture deploy/dev/ SKILL.md".split(
        " ",
      ),
      ...["agents/openai.yaml", "openai", ".yaml", skills, "verify-localcardboard/", "features/"],
      ..."a Z 0 _ - . / é \n".split(" "),
    ];
    const guides = `${skills}verify-localcardboard/features/`;
    const starts = ["docs/agents/", "docs/research/", skills, `${skills}a/`, guides];
    const paths = new Set<string>();
    let some = [""];
    for (let length = 1; length <= (full ? 4 : 2); length++) {
      some = some.flatMap((path) => pieces.map((piece) => path + piece));
      for (const path of some) {
        paths.add(path);
        // Enough for a whole skill or guide.
        for (const start of starts) if (length <= (full ? 3 : 1)) paths.add(start + path);
      }
    }
    for (let code = 1; code < (full ? 0x300 : 0x100); code++) {
      const letter = String.fromCodePoint(code);
      for (const path of ["docs/agents/_.md", `${skills}_/SKILL.md`, "_README.md", "README.md_"])
        paths.add(path.replace("_", letter));
    }
    const list = [...paths].filter((path) => !path.includes("\0"));
    const changes = stepScript("changes");
    const start = changes.indexOf('case "$path" in');
    const loop = changes.slice(start, changes.indexOf('case "$path" in', start + 1));
    const ci = bash(
      `${"while IFS= read -r -d '' path; do"}\n${loop}\nprintf '%s\\0' "$path"\ndone < "$LIST"`,
      { LIST: listFile(list.map((path) => `${path}\0`).join("")) },
    );
    const updater = readFileSync(join(root, "deploy/dev/sync.sh"), "utf8");
    const inputs = /^backend_inputs\(\) \{\n[^]*?^\}\n/m.exec(updater)![0];
    // Git's own list and hash stand aside, so this prints the entries that count as code.
    const git = `git() { case "$*" in *ls-tree*) cat "$LIST" ;; *hash-object*) cat ;; esac; }`;
    const entry = `100644 blob ${"a".repeat(40)}\t`;
    const sync = bash(`${git}\nstop() { exit 9; }\n${inputs}\nbackend_inputs here now`, {
      LIST: listFile(list.map((path) => `${entry}${path}\0`).join("")),
    });
    const code = (output: Buffer) => output.toString().split("\0").slice(0, -1);
    const updaterCode = code(sync).map((record) => record.slice(entry.length));
    expect(updaterCode).toEqual(code(ci));
    expect(list.length - updaterCode.length).toBeGreaterThan(50);
    expect(list.length).toBeGreaterThan(full ? 500_000 : 1_500);

    function listFile(text: string): string {
      const dir = mkdtempSync(join(tmpdir(), "lcb-web-tools-"));
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
      writeFileSync(join(dir, "list"), text);
      return join(dir, "list");
    }
  }, 300_000);

  // Every push whose PR has one of these CI jobs, or each two of them, or whose own commit has one
  // from the merge queue, with every lookup that can fail, against the step's own Bash and jq.
  // Only GitHub's replies are made up.
  it("reuses a CI result only from this PR or its queue run, for this tree on this main", () => {
    const [tree, main, else_] = ["a", "b", "c"].map((letter) => letter.repeat(40)) as [
      string,
      string,
      string,
    ];
    type Job = {
      conclusion?: string;
      app?: string;
      path?: string;
      event?: string;
      pages?: string[][];
    };
    const record = `${tree} ${main}`;
    const jobs: Job[] = [
      { pages: [[record]] },
      { pages: [["Something else"], [record]] },
      { pages: [] },
      { pages: [[`${tree} ${else_}`]] },
      { pages: [[`${else_} ${main}`]] },
      { pages: [[record, record]] },
      { pages: [[record], [`${else_} ${main}`]] },
      { pages: [[`${record}\n`]] },
      { pages: [[`x${record}`]] },
      { pages: [[record]], conclusion: "failure" },
      { pages: [[record]], conclusion: "skipped" },
      { pages: [[record]], app: "another-app" },
      { pages: [[record]], event: "push" },
      { pages: [[record]], event: "merge_group" },
      { pages: [[record]], path: ".github/workflows/other.yml" },
    ];
    const good = (
      { conclusion = "success", app = "github-actions", ...job }: Job,
      event = "pull_request",
    ) =>
      conclusion === "success" &&
      app === "github-actions" &&
      (job.path ?? ".github/workflows/ci.yml") === ".github/workflows/ci.yml" &&
      (job.event ?? "pull_request") === event &&
      job.pages!.flat().filter((text) => text !== "Something else").length === 1 &&
      job.pages!.flat().includes(record);
    // `queued` are the jobs on the pushed commit, `jobs` those on the PR's head.
    type Push = {
      jobs: Job[];
      queued?: Job[];
      pulls?: number;
      tree?: string;
      before?: string;
      fails?: string;
    };
    const first = [jobs[0]!];
    const queue = jobs.map((job) => ({ event: "merge_group", ...job }));
    const pushes: Push[] = [
      ...jobs.map((job) => ({ jobs: [job] })),
      ...[0, 2].map((pulls) => ({ jobs: first, pulls })),
      ...["pulls", "check-runs?", "runs/0", "annotations"].map((fails) => ({ jobs: first, fails })),
      ...["", "0".repeat(40), main.slice(1), `${main}b`].map((before) => ({ jobs: first, before })),
      { jobs: first, tree: "" },
      { jobs: [] },
      ...queue.map((job) => ({ jobs: [], queued: [job] })),
      // The queue's result needs no PR, and a wrong one leaves the PR's to count.
      { jobs: [], queued: [queue[0]!], pulls: 0 },
      { jobs: first, queued: [queue[3]!] },
      ...["commits/pushed/check-runs?", "runs/0"].map((fails) => ({
        ...{ jobs: [], queued: [queue[0]!], fails },
      })),
      ...["", "0".repeat(40), else_].map((before) => ({ jobs: [], queued: [queue[0]!], before })),
      ...(full ? jobs.flatMap((one) => jobs.map((two) => ({ jobs: [one, two] }))) : []),
    ];
    const reply = (address: string, ...pages: unknown[]) => {
      const printed = pages.map((page) => `'${JSON.stringify(page)}'`).join(" ");
      return `${address}) echo ${printed} ;;`;
    };
    const annotation = (message: string) =>
      message === "Something else"
        ? { title: message, message: record }
        : { title: "Tested tree", message };
    const worlds = pushes.map(({ jobs: own, queued = [], pulls = 1, fails = "none", ...push }) => {
      const found = [...queued, ...own];
      const runs = found.map(({ conclusion = "success", app = "github-actions" }, id) => ({
        id,
        conclusion,
        app: { slug: app },
        html_url: `https://github.com/x/api/actions/runs/${id}/job/${id}`,
      }));
      const linked = Array.from({ length: pulls }, () => ({ number: 7, head: { sha: "head" } }));
      const replies = [
        reply(`*"/commits/$SHA/pulls"`, linked),
        reply(`*"/commits/$SHA/check-runs?"*`, { check_runs: runs.slice(0, queued.length) }),
        reply(`*"/commits/head/check-runs?"*`, { check_runs: runs.slice(queued.length) }),
        ...found.flatMap(
          ({ path = ".github/workflows/ci.yml", event = "pull_request", pages }, id) => [
            reply(`*"/actions/runs/${id}"`, { path, event }),
            reply(
              `*"/check-runs/${id}/annotations?"*`,
              ...(pages!.length ? pages! : [[]]).map((page) => page.map(annotation)),
            ),
          ],
        ),
      ].join("\n");
      const { tree: pushed = tree, before = main } = push;
      return `(TREE='${pushed}' BEFORE='${before}'
        reply() { case "$1" in *'${fails}'*) return 1 ;; ${replies} *) return 1 ;; esac; }
        set -e; step) > /dev/null
        cat output; : > output; echo end`;
    });
    const all = worlds.join("\n");
    const output = bash(`
      SHA=pushed GITHUB_REPOSITORY=x/api GITHUB_OUTPUT=output
      sleep() { :; }
      timeout() { shift; "$@"; }
      gh() {
        local url= filter= found
        while [ $# -gt 0 ]; do
          case "$1" in api|--paginate) ;; --jq) filter=$2; shift ;; *) url=$1 ;; esac
          shift
        done
        found=$(reply "$url") || return 1
        jq -r "$filter" <<< "$found"
      }
      : > output
      step() {
        ${stepScript("receipt")}
      }
      ${all}`);
    const receipts = output.toString().trim().split("\n");
    const expected = pushes.flatMap(({ jobs: own, queued = [], pulls = 1, fails, ...push }) => {
      const asked = push.tree !== "" && (push.before ?? main) === main && !fails;
      const hit =
        queued.some((job) => good(job, "merge_group")) ||
        (pulls === 1 && own.some((job) => good(job)));
      return [`receipt=${asked && hit ? "hit" : "miss"}`, "end"];
    });
    expect(receipts).toEqual(expected);
  }, 120_000);

  // Every state the alert's two files can be in (failing or not, its alert never sent, sent within a
  // day or before it), after every way a run can end, with GitHub taking the alert or not. Each
  // run leaves one of these states, so this covers a history of any length. A full run also stops
  // the script before each of its commands. A normal one leaves out waits and timeouts, and what
  // GitHub would say to a run that worked.
  it("alerts at least once for a streak of failed updates, and at most once a day", (t) => {
    t.skip(!linux);
    const FILES = ["", "failing", "told", "old", "failing told", "failing old"];
    const ends = ["exit-code 1", "success", ...(full ? ["exit-code 75", "timeout"] : [])];
    const cases = FILES.flatMap((before) =>
      ends.flatMap((end) =>
        (full || end !== "success" ? ["sent", "refused"] : ["sent"]).map((github) => ({
          before,
          end,
          github,
        })),
      ),
    );
    const script = join(process.cwd(), root, "deploy/dev/tell.sh");
    const all = cases
      .map(({ before, end, github }) => {
        const [result, status = 1] = end.split(" ");
        return `run "${before}" ${result} ${status} ${github}`;
      })
      .join("\n");
    const output = bash(`
      export HOME=$PWD PATH="$PWD/bin:$PATH" BASH_ENV="$PWD/stop"
      dev=$HOME/.local/share/localcardboard/dev
      mkdir -p bin "$dev"
      printf '#!/bin/sh\\n[ ! -e refuse ] && echo yes > "$HOME/sent"\\n' > bin/gh
      printf '#!/bin/sh\\n' | tee bin/git > bin/journalctl
      chmod +x bin/*
      touch -d '24 hours ago' yesterday
      cat > stop <<'SH'
[[ $0 == */tell.sh && $STOP_AT != 0 ]] || return 0
steps=0
set -T
trap '(( ++steps != STOP_AT )) || { : > "$HOME/stopped"; kill -9 $$; }' DEBUG
SH
      run() { # BEFORE RESULT STATUS GITHUB
        export STOP_AT=0 SERVICE_RESULT=$2 EXIT_STATUS=$3
        while
          rm -f "$dev"/{failing,told,refuse} sent stopped
          for file in $1; do
            case $file in old) touch -d '25 hours ago' "$dev/told" ;; *) touch "$dev/$file" ;; esac
          done
          [[ $4 == sent ]] || touch "$dev/refuse"
          { bash ${script} & wait "$!"; } 2>/dev/null
          after=
          for file in failing told; do if [[ -e $dev/$file ]]; then after+=" $file"; fi; done
          if [[ -e $dev/told && $dev/told -ot yesterday ]]; then after=\${after/told/old}; fi
          for file in sent stopped; do if [[ -e $file ]]; then after+="|$file"; else after+='|'; fi; done
          echo "$after"
          [[ $STOP_AT == 0 && $EVERY == 1 || -e stopped ]]
        do STOP_AT=$((STOP_AT + 1)); done
        echo end
      }
      EVERY=${full ? 1 : 0}
      ${all}`);
    const groups = output.toString().split("end\n").slice(0, -1);
    expect(groups).toHaveLength(cases.length);
    let runs = 0;
    for (const [i, { before, end, github }] of cases.entries()) {
      const quiet = before === "failing told";
      const failed = end === "timeout" || end === "exit-code 1";
      for (const line of groups[i]!.trim().split("\n")) {
        const [files, sent, stopped] = line.split("|") as [string, string, string];
        const after = files.trim();
        const told = JSON.stringify({ before, end, github, after, sent, stopped });
        expect(FILES, told).toContain(after);
        // A quiet streak is one that was told.
        if (after === "failing told") expect(quiet || sent !== "", told).toBe(true);
        if (sent) expect(failed && !quiet && github === "sent", told).toBe(true);
        if (stopped) continue;
        if (failed) expect(sent !== "" || quiet || github === "refused", told).toBe(true);
        if (end === "success") expect(after, told).toBe("");
        if (end === "exit-code 75") expect(after, told).toBe(before);
        runs++;
      }
    }
    expect(runs).toBe(cases.length * (full ? 2 : 1));
  }, 120_000);

  // Every place in this checkout's history, with the migration there left out, swapped with the
  // next, changed or unnamed, and every point the history can stop at.
  it("calls a database's migrations current only when they are this checkout's, in its order", () => {
    const files = readMigrationFiles({ migrationsFolder: "drizzle" });
    const some = files.filter((_, i) => full || i % 9 === 0 || i > files.length - 3);
    for (const file of some) {
      const at = files.indexOf(file);
      expect(migrationStatus(files.slice(0, at)).state).toBe("STALE");
      const next = files[at + 1];
      const broken = [
        ...(next
          ? [
              [...files.slice(0, at), next],
              [...files.slice(0, at), next, file, ...files.slice(at + 2)],
            ]
          : [[...files, { name: "later", hash: "" }]]),
        files.with(at, { ...file, hash: "edited" }),
        files.with(at, { ...file, name: null as unknown as string }),
        files.with(at, { ...file, name: "renamed" }),
      ];
      for (const applied of broken)
        expect(["OK", "STALE"]).not.toContain(migrationStatus(applied).state);
    }
    expect(migrationStatus(files).state).toBe("OK");
  });
});
