import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import timersPromises from "node:timers/promises";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import fc, { type Scheduler } from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { createHttpClient, type HttpClient } from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport } from "@/lib/http-client/scryfall-transport";
import { createDevAssetsHandler, type DevAssetsOptions } from "@/tools/dev-assets";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings } from "../search-fixtures";
import { webp } from "../webp";
import { runs } from "./runs";

// The dev asset server's handler, on a database, a client and a file system of the test's own.
// Nothing here reaches Scryfall.

const dialect = new PgDialect();

// A stored printing as the handler reads it, with a card of its own.
function storedRow(n: number, changes: Record<string, unknown> = {}) {
  const id = syntheticId(n);
  const data = JSON.parse(syntheticPrinting(n, changes)) as Record<string, unknown>;
  return { scryfall_id: id, oracle_id: id, card_key: id, type_line: "Instant", set_id: null, data };
}

// A database that holds these printings and answers only the lookup by ID.
function databaseOf(printings: ReturnType<typeof storedRow>[]): Db {
  const execute = async (query: SQL) => {
    const { params } = dialect.sqlToQuery(query);
    return printings.filter(({ scryfall_id }) => params.includes(scryfall_id));
  };
  return { execute } as unknown as Db;
}

const links = (name: string) => ({
  thumb: `https://cards.scryfall.io/thumb/${name}.webp`,
  grid: `https://cards.scryfall.io/grid/${name}.webp`,
  display: `https://cards.scryfall.io/display/${name}.webp`,
});

const imageAnswer = (bytes: Buffer) =>
  new Response(new Uint8Array(bytes), { headers: { "content-type": "image/webp" } });
const rulingsAnswer = (comment: string, next?: string) =>
  Response.json({
    object: "list",
    has_more: next !== undefined,
    ...(next !== undefined && { next_page: next }),
    data: [{ source: "wotc", published_at: "2024-01-01", comment }],
  });

// A client that answers every request itself.
const answering = (getResponse: HttpClient["getResponse"]) => () =>
  ({ getResponse }) as unknown as HttpClient;

const asked = (handle: (request: Request) => Promise<Response>, path: string) =>
  handle(new Request(`http://127.0.0.1:3011${path}`));

// Whether the bytes are a WebP file from its first byte to its last: the RIFF size counts what
// follows it, and the chunks fill that, an image chunk first.
function isWholeWebp(bytes: Buffer): boolean {
  if (bytes.length < 12 || bytes.readUInt32LE(4) + 8 !== bytes.length) return false;
  if (`${bytes.toString("latin1", 0, 4)}${bytes.toString("latin1", 8, 12)}` !== "RIFFWEBP") {
    return false;
  }
  const names: string[] = [];
  let at = 12;
  while (at + 8 <= bytes.length) {
    names.push(bytes.toString("latin1", at, at + 4));
    const size = bytes.readUInt32LE(at + 4);
    if (names.length === 1 && size === 0) return false;
    at += 8 + size + (size % 2);
  }
  return at === bytes.length && ["VP8 ", "VP8L", "VP8X"].includes(names[0]!);
}

const PRINTING = 1;
const PATH = `/images/${syntheticId(PRINTING)}/grid.webp`;
const RULINGS = `/rulings/${syntheticId(PRINTING)}`;

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "lcb-dev-assets-properties-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(folder, { recursive: true, force: true });
});

const handlerOf = (options: Partial<DevAssetsOptions>) =>
  createDevAssetsHandler({
    db: databaseOf([storedRow(PRINTING, { image_uris: links("card") })]),
    createClient: () => {
      throw new Error("unexpected network call");
    },
    cacheDir: folder,
    rulingsCacheDir: join(folder, "rulings"),
    ...options,
  });

describe("the dev asset server's link to an image or a ruling list", () => {
  // #954: a stored link that isn't a URL answered 500.
  it("is followed when it is a URL on Scryfall's hosts, and any other answers 502 with nothing sent (#954)", async () => {
    const host = fc.constantFrom(
      "cards.scryfall.io",
      "api.scryfall.com",
      "SCRYFALL.io",
      "scryfall.com.",
    );
    const path = fc.webPath();
    const good = fc
      .tuple(fc.constantFrom("https", "http"), host, path)
      .map(([scheme, host, path]) => ({ link: `${scheme}://${host}${path}`, scryfall: true }));
    const elsewhere = fc.constantFrom(
      "https://cards.scryfall.io.example.org",
      "https://notscryfall.io",
      "https://cards.scryfall.io@example.org",
      "https://example.org/https://cards.scryfall.io",
      "//cards.scryfall.io",
      "cards.scryfall.io",
      "file://",
      "data:image/webp,",
      "https://",
    );
    const bad = fc.oneof(
      fc.string({ maxLength: 12 }),
      fc.constantFrom("", " ", "not a url", "https:", "/grid/card.webp"),
      fc.tuple(elsewhere, path).map((parts) => parts.join("")),
    );
    const stored = fc.oneof(
      good,
      bad.map((link) => ({ link, scryfall: false })),
    );
    let version = 0;
    await fc.assert(
      fc.asyncProperty(stored, fc.boolean(), async ({ link, scryfall }, rulings) => {
        // Each good link is new, so no answer comes from the cache.
        const typed = scryfall ? `${link}?${(version += 1)}` : link;
        const row = storedRow(PRINTING, {
          image_uris: { ...links("card"), grid: typed },
          rulings_uri: typed,
        });
        row.card_key = String(version);
        const sent: string[] = [];
        const handle = handlerOf({
          db: databaseOf([row]),
          createClient: answering(async (url) => {
            sent.push(url);
            return rulings ? rulingsAnswer("Fine.") : imageAnswer(webp());
          }),
        });
        const response = await asked(handle, rulings ? RULINGS : PATH);
        if (scryfall) {
          expect({ status: response.status, sent }).toEqual({ status: 200, sent: [typed] });
        } else {
          expect({ status: response.status, sent, body: await response.json() }).toEqual({
            status: 502,
            sent: [],
            body: { error: `stored ${rulings ? "rulings" : "image"} link is not a Scryfall URL` },
          });
        }
      }),
      {
        ...runs(200),
        examples: [
          [{ link: "not a url", scryfall: false }, false],
          [{ link: "not a url", scryfall: false }, true],
          [{ link: "", scryfall: false }, true],
          [{ link: "https://example.org/rulings", scryfall: false }, true],
        ],
      },
    );
  });
});

describe("the dev asset server's /health", () => {
  const realDelay = timersPromises.setTimeout;
  // Ends the health check's wait of 2 seconds, once the check has begun it.
  let endWait = () => {};

  beforeAll(() => {
    timersPromises.setTimeout = ((ms: number, ...rest: [undefined, object]) =>
      ms === 2_000
        ? new Promise<void>((resolve) => (endWait = resolve))
        : realDelay(ms, ...rest)) as typeof realDelay;
    syncBuiltinESMExports();
  });
  afterAll(() => {
    timersPromises.setTimeout = realDelay;
    syncBuiltinESMExports();
  });

  const turn = () => new Promise((resolve) => setImmediate(resolve));
  const never = () => new Promise<never>(() => {});
  const lost = () =>
    Object.assign(new Error("write CONNECTION_CLOSED"), { code: "CONNECTION_CLOSED" });
  type Read = () => Promise<unknown>;
  // How a database can take a read: `connect` gives it a connection, `answer` its rows.
  // `waits` marks one that leaves the check waiting for its limit.
  const databases: Record<string, { ok: boolean; waits?: true; connect?: Read; answer?: Read }> = {
    "answers at once": { ok: true },
    "answers in time": { ok: true, connect: turn, answer: async () => (await turn(), turn()) },
    "gives no connection": { ok: false, waits: true, connect: never },
    "hangs on the read": { ok: false, waits: true, answer: never },
    "refuses the connection": { ok: false, connect: () => Promise.reject(lost()) },
    "closes it on the read": { ok: false, answer: () => Promise.reject(lost()) },
    "can't be asked": {
      ok: false,
      connect: () => {
        throw new Error("no such socket");
      },
    },
  };

  // #964: it said ok while Postgres was stopped and every other route failed.
  it("answers 200 exactly when a read on the server's own database comes back in time (#964)", async () => {
    const databaseThat = (kind: string) => {
      const { connect = async () => {}, answer = async () => {} } = databases[kind]!;
      const tx = { execute: async () => (await answer(), [{ "?column?": 1 }]) };
      const transaction = (work: (db: typeof tx) => Promise<unknown>) =>
        connect().then(() => work(tx));
      return { ...tx, transaction } as unknown as Db;
    };
    const kinds = Object.keys(databases);
    // The searches' own database says nothing about the lookups by ID.
    for (const [main, others] of kinds.flatMap((kind) => kinds.map((other) => [kind, other]))) {
      endWait = () => {};
      const handle = handlerOf({ db: databaseThat(main!), searchDb: databaseThat(others!) });
      const answer = asked(handle, "/health");
      const { ok, waits } = databases[main!]!;
      if (waits) {
        await turn();
        endWait();
      }
      const response = await answer;
      expect({ main, others, status: response.status, body: await response.json() }).toEqual({
        main,
        others,
        status: ok ? 200 : 503,
        body: { ok },
      });
    }
  });
});

describe("the dev asset server's cached images", () => {
  const whole = webp();
  const otherFiles = [
    Buffer.from("GIF89a"),
    Buffer.from("<html>rate limited</html>"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(whole.length),
  ];

  // Every length up to the whole file, then a byte of the header changed at a time.
  const cut = fc.nat(whole.length).map((length) => whole.subarray(0, length));
  const overwritten = fc
    .record({ at: fc.nat(19), byte: fc.nat(255) })
    .map(({ at, byte }) =>
      Buffer.concat([whole.subarray(0, at), Buffer.of(byte), whole.subarray(at + 1)]),
    );
  const grown = fc
    .uint8Array({ minLength: 1, maxLength: 4 })
    .map((more) => Buffer.concat([whole, more]));
  const file = fc.oneof(
    { arbitrary: cut, weight: 3 },
    { arbitrary: overwritten, weight: 3 },
    { arbitrary: grown, weight: 1 },
    { arbitrary: fc.constantFrom(...otherFiles), weight: 1 },
  );

  // #964: a damaged file was sent as a good picture for good.
  it("are served only whole: a damaged file is downloaded again and replaced (#964)", async () => {
    let downloads = 0;
    const handle = handlerOf({
      createClient: answering(async () => {
        downloads += 1;
        return imageAnswer(whole);
      }),
    });
    await asked(handle, PATH);
    const [name] = (await readdir(folder)).filter((each) => each.endsWith(".webp"));
    const cached = join(folder, name!);
    const refetched = { damaged: 0, whole: 0 };
    await fc.assert(
      fc.asyncProperty(file, async (bytes) => {
        await writeFile(cached, bytes);
        downloads = 0;
        const response = await asked(handle, PATH);
        const served = Buffer.from(await response.arrayBuffer());
        const good = isWholeWebp(bytes);
        refetched[good ? "whole" : "damaged"] += 1;
        expect(isWholeWebp(served)).toBe(true);
        expect(served.equals(good ? bytes : whole)).toBe(true);
        expect((await readFile(cached)).equals(served)).toBe(true);
        expect(await readdir(folder)).toEqual([name]);
        expect({ downloads, cache: response.headers.get("x-image-cache") }).toEqual(
          good ? { downloads: 0, cache: "hit" } : { downloads: 1, cache: "miss" },
        );
      }),
      {
        ...runs(200),
        examples: [
          ...Array.from({ length: whole.length + 1 }, (_, n) => [whole.subarray(0, n)] as [Buffer]),
          // A wrong size for the first chunk that still ends inside the file.
          ...[1, 9, 11].map((size): [Buffer] => [
            Buffer.concat([whole.subarray(0, 16), Buffer.of(size), whole.subarray(17)]),
          ]),
        ],
      },
    );
    expect(refetched.damaged).toBeGreaterThan(20);
    expect(refetched.whole).toBeGreaterThan(0);
  });
});

// The file system the handler imports, with the calls on paths under `root` answered by the
// test. Every other call goes to the real one.
type FileCall = "open" | "stat" | "readFile" | "mkdir" | "writeFile" | "rename" | "rm";
const realFiles = { ...fsPromises };

function replaceFiles(
  root: () => string,
  replaced: (call: FileCall, real: () => Promise<unknown>, args: unknown[]) => Promise<unknown>,
) {
  for (const call of ["open", "stat", "readFile", "mkdir", "writeFile", "rename", "rm"] as const) {
    const real = realFiles[call] as (...args: unknown[]) => Promise<unknown>;
    Object.assign(fsPromises, {
      [call]: (...args: unknown[]) =>
        typeof args[0] === "string" && args[0].startsWith(root())
          ? replaced(call, () => real(...args), args)
          : real(...args),
    });
  }
  syncBuiltinESMExports();
}

function restoreFiles() {
  Object.assign(fsPromises, realFiles);
  syncBuiltinESMExports();
}

describe("a dev asset cache that can't be read or written", () => {
  let failing: Partial<Record<FileCall, string>> = {};

  beforeAll(() => {
    replaceFiles(
      () => join(folder, "cache"),
      async (call, real) => {
        const code = failing[call];
        if (code) throw Object.assign(new Error(`${code}: ${call} failed`), { code });
        const result = await real();
        if (call !== "open") return result;
        const handle = result as fsPromises.FileHandle;
        const wrap = <M extends "readFile" | "writeFile" | "stat">(method: M) => {
          const orig = handle[method].bind(handle) as (...args: unknown[]) => Promise<unknown>;
          return (...args: unknown[]) => {
            const failCode = failing[method];
            if (failCode) {
              return Promise.reject(
                Object.assign(new Error(`${failCode}: ${method} failed`), { code: failCode }),
              );
            }
            return orig(...args);
          };
        };
        return new Proxy(handle, {
          get(target, prop, receiver) {
            if (prop === "readFile" || prop === "writeFile" || prop === "stat") {
              return wrap(prop);
            }
            const value = Reflect.get(target, prop, receiver) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
    );
  });
  afterAll(restoreFiles);

  // #964: a cache folder that couldn't be written answered 500, though the download worked.
  it("never fails a lookup whose download works, whichever step fails and however (#964)", async () => {
    const code = fc.constantFrom("EACCES", "EISDIR", "ENOSPC", "ENOTDIR", "EIO", "EROFS", "ENOENT");
    const steps = fc.dictionary(
      fc.constantFrom<FileCall>("open", "stat", "readFile", "mkdir", "writeFile", "rename", "rm"),
      code,
      { minKeys: 1, maxKeys: 4 },
    );
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    let n = 0;
    await fc.assert(
      fc.asyncProperty(steps, fc.boolean(), fc.boolean(), async (failures, rulings, cached) => {
        const good = webp("still served");
        const cache = join(folder, "cache", String((n += 1)));
        const handle = handlerOf({
          createClient: answering(async () =>
            rulings ? rulingsAnswer("Still served.") : imageAnswer(good),
          ),
          cacheDir: cache,
          rulingsCacheDir: cache,
        });
        failing = {};
        if (cached) await asked(handle, rulings ? RULINGS : PATH);
        warned.mockClear();
        failing = failures;
        const response = await asked(handle, rulings ? RULINGS : PATH);
        failing = {};

        expect(response.status).toBe(200);
        if (rulings) {
          expect(await response.json()).toMatchObject({ rulings: [{ comment: "Still served." }] });
        } else {
          expect(Buffer.from(await response.arrayBuffer()).equals(good)).toBe(true);
        }
        for (const [line] of warned.mock.calls) expect(line).toMatch(/^dev-assets: [^\n]+$/);
        if (failures.writeFile && !cached) expect(warned).toHaveBeenCalled();
      }),
      {
        ...runs(100),
        examples: [
          [{ writeFile: "EROFS" }, false, false],
          [{ mkdir: "EACCES", rm: "EACCES" }, true, false],
          [{ readFile: "EISDIR", rename: "EISDIR" }, false, true],
        ],
      },
    );
    expect(failed).not.toHaveBeenCalled();
  });
});

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

// Runs what the scheduler holds, one step at a time in its order, until nothing is left. Each
// step gets whole turns of the event loop, as a Response's body takes some.
async function drain(s: Scheduler) {
  for (let idle = 0; idle < 3;) {
    await turn();
    if (s.count() > 0) {
      await s.waitNext(1);
      idle = 0;
    } else idle += 1;
  }
}

describe("two lookups of one ruling list on the dev asset server", () => {
  const files = new Map<string, string>();
  let schedule: <T>(work: Promise<T>) => Promise<T> = (work) => work;

  // A cache in memory, whose reads and writes finish when the scheduler says.
  beforeAll(() => {
    const missing = () => Object.assign(new Error("no such file"), { code: "ENOENT" });
    replaceFiles(
      () => "/dev-assets-in-memory",
      async (call, _real, [path, to]) => {
        await schedule(Promise.resolve());
        const name = path as string;
        const held = files.get(name);
        if (call === "writeFile") files.set(name, String(to));
        if (call === "rm") files.delete(name);
        if (call === "stat" || call === "readFile" || call === "rename") {
          if (held === undefined) throw missing();
          if (call === "rename") files.set(to as string, held);
        }
        return call === "stat" ? { mtimeMs: Date.now() } : Buffer.from(held ?? "");
      },
    );
  });
  afterAll(restoreFiles);

  const lookup = fc.record({ card: fc.nat(1), refresh: fc.boolean() });
  const comment = async (response: Response) =>
    ((await response.json()) as { rulings: { comment: string }[] }).rulings[0]?.comment;
  const saved = (comment: string) =>
    JSON.stringify([{ source: "wotc", publishedAt: "2024-01-01", comment }]);

  // #964: a refresh that came while another request read the cache downloaded the list a
  // second time.
  it("share one download at a time, a refresh never gets the old list, and nothing is remembered after the last (#964)", async () => {
    let refreshedWhileReading = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(lookup, { minLength: 2, maxLength: 8 }),
        fc.array(fc.boolean(), { minLength: 2, maxLength: 2 }),
        fc.infiniteStream(fc.nat(9)),
        async (s, lookups, cached, chance) => {
          files.clear();
          schedule = (work) => s.schedule(work);
          const file = (card: number) => `/dev-assets-in-memory/${syntheticId(card)}.json`;
          cached.forEach((held, card) => held && files.set(file(card), saved("old")));

          const running = [0, 0];
          const most = [0, 0];
          let downloads = 0;
          const failures = chance.map((n) => n === 0);
          const handle = createDevAssetsHandler({
            db: databaseOf(
              [0, 1].map((n) => storedRow(n, { rulings_uri: `https://api.scryfall.com/${n}` })),
            ),
            createClient: answering(async (url) => {
              const card = Number(url.at(-1));
              running[card]! += 1;
              most[card] = Math.max(most[card]!, running[card]!);
              const n = (downloads += 1);
              await s.schedule(Promise.resolve());
              running[card]! -= 1;
              if (failures.next().value) throw new Error("Scryfall is away");
              return rulingsAnswer(`download ${n}`);
            }),
            rulingsCacheDir: "/dev-assets-in-memory",
          });
          const ask = (card: number, refresh = false) =>
            asked(handle, `/rulings/${syntheticId(card)}${refresh ? "?refresh=1" : ""}`);

          const answers = lookups.map(({ card, refresh }) => ask(card, refresh));
          await drain(s);
          const responses = await Promise.all(answers);
          expect(Math.max(...most)).toBeLessThanOrEqual(1);
          for (const [i, response] of responses.entries()) {
            const { card, refresh } = lookups[i]!;
            if (response.status === 200) {
              const got = await comment(response);
              if (refresh || !cached[card]) expect(got).toMatch(/^download \d+$/);
            } else expect(response.status).toBe(502);
          }
          const both = [0, 1].some((card) => {
            const kinds = lookups.filter((each) => each.card === card).map((each) => each.refresh);
            return kinds.includes(true) && kinds.includes(false);
          });
          if (both) refreshedWhileReading += 1;

          // A lookup afterwards reads the file as it is now.
          for (const card of [0, 1]) {
            files.set(file(card), saved("edited since"));
            const later = ask(card);
            await drain(s);
            expect(await comment(await later)).toBe("edited since");
          }
        },
      ),
      runs(60),
    );
    expect(refreshedWhileReading).toBeGreaterThan(10);
  });
});

describe("a ruling list in several pages on the dev asset server", () => {
  const page = (n: number) => `https://api.scryfall.com/rulings?page=${n}`;

  // #964: a next page that led back to an earlier one was fetched up to ten times over.
  it("is read a page at a time, each once and ten at most, and only a chain that ends is served (#964)", async () => {
    // Each page leads on to the next, to itself or an earlier one, to another host, or nowhere.
    const chain = fc.integer({ min: 1, max: 15 }).chain((length) =>
      fc.record({
        length: fc.constant(length),
        end: fc.oneof(
          { arbitrary: fc.constant("end" as const), weight: 3 },
          { arbitrary: fc.nat(length - 1).map((back) => ({ back })), weight: 3 },
          { arbitrary: fc.constant("elsewhere" as const), weight: 1 },
        ),
      }),
    );
    await fc.assert(
      fc.asyncProperty(chain, async ({ length, end }) => {
        const nextOf = (n: number) => {
          if (n + 1 < length) return page(n + 1);
          if (end === "end") return undefined;
          return end === "elsewhere" ? "https://example.org/rulings" : page(end.back);
        };
        const sent: string[] = [];
        const handle = handlerOf({
          db: databaseOf([storedRow(PRINTING, { rulings_uri: page(0) })]),
          createClient: answering(async (url) => {
            sent.push(url);
            if (sent.length > 20) throw new Error("the list is read without end");
            const n = Number(new URL(url).searchParams.get("page"));
            return rulingsAnswer(`page ${n}`, nextOf(n));
          }),
        });
        const response = await asked(handle, `${RULINGS}?refresh=1`);
        const read = Array.from({ length: Math.min(length, 10) }, (_, n) => n);
        expect(sent).toEqual(read.map(page));
        if (end === "end" && length <= 10) {
          expect(response.status).toBe(200);
          const { rulings } = (await response.json()) as { rulings: { comment: string }[] };
          expect(rulings.map(({ comment }) => comment)).toEqual(read.map((n) => `page ${n}`));
        } else {
          expect(response.status).toBe(502);
          const { error } = (await response.json()) as { error: string };
          if (typeof end === "object" && length <= 10)
            expect(error).toBe(`${page(end.back)}: rulings pages loop back to this page`);
        }
      }),
      {
        ...runs(100),
        examples: [
          [{ length: 1, end: { back: 0 } }],
          [{ length: 10, end: "end" }],
          [{ length: 11, end: "end" }],
          [{ length: 10, end: { back: 0 } }],
        ],
      },
    );
  });
});

describe("a search the dev asset server's q= can't answer", () => {
  beforeEach(() => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // #964: a search that ran out of time was a bad request, so nobody tried it again.
  it("is 503 when it ran out of time, 400 when its text is refused, and 500 when the database failed (#964)", async () => {
    const piece = fc.constantFrom("bolt", "t:goblin", "mv>3", "-c:r", "o:draw", "or");
    const good = fc
      .array(piece, { maxLength: 3 })
      .map((parts) => ({ text: ["shock", ...parts, "elf"].join(" "), refused: false }));
    const refused = fc
      .oneof(
        good.map(({ text }) => `(${text}`),
        good.map(({ text }) => `${text})`),
        good.map(({ text }) => `${text} (unique:art)`),
        good.map(({ text }) => text.padEnd(1_001, "x")),
        fc.constantFrom("is:online", "nope:x is:online", "unique:art", "()"),
      )
      .map((text) => ({ text, refused: true }));
    const outcomes = {
      answers: { error: undefined, status: 200 },
      "runs out of time": { error: { code: "57014" }, status: 503 },
      "loses its connection": { error: { code: "08006" }, status: 500 },
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(good, refused),
        fc.constantFrom<keyof typeof outcomes>(
          "answers",
          "runs out of time",
          "loses its connection",
        ),
        async ({ text, refused }, outcome) => {
          const { error, status } = outcomes[outcome];
          const execute = async (query: SQL) => {
            if (error) throw Object.assign(new Error("SELECT secret_column"), error);
            const { sql } = dialect.sqlToQuery(query);
            const counts = { total: 0, left_out: 1, counted_shops: 0, shops_with_arrivals: 0 };
            return sql.includes("AS left_out") ? [{ ...counts, display: null }] : [];
          };
          const transaction = (work: (db: object) => Promise<unknown>) => work({ execute });
          const handle = handlerOf({ searchDb: { execute, transaction } as unknown as Db });
          const response = await asked(handle, `/printings?q=${encodeURIComponent(text)}`);
          expect(response.status).toBe(refused ? 400 : status);
          const said = await response.text();
          if (response.status !== 200) expect(JSON.parse(said)).toHaveProperty("error");
          expect(said).not.toContain("secret_column");
        },
      ),
      { ...runs(150), examples: [[{ text: "bolt", refused: false }, "runs out of time"]] },
    );
    expect(logged).toHaveBeenCalled();
  });
});

describe("the dev asset server's name=", () => {
  const NAMES = [
    "Fire // Ice",
    "Fireblast",
    "Ice Storm",
    "Delver of Secrets // Insectile Aberration",
    "Who // What // When // Where // Why",
    "Urza's Tower",
    "Erase (Not the Urza's Legacy One)",
    "Lim-Dûl's Vault",
    "Jötun Grunt",
    "Bösium Strip",
    '"Ach! Hans, Run!"',
    "SP//dr, Piloted by Peni",
    'Kongming, "Sleeping Dragon"',
    "100% Pure_Luck \\o/",
  ];
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetScryfall(database);
    await loadPrintings(
      database,
      NAMES.map((name, n) => syntheticPrinting(n, { name, oracle_id: syntheticId(100 + n) })),
    );
  });
  afterAll(async () => {
    await database.close();
  });

  // How a name can arrive when it is pasted: each changes some of its characters.
  const pick = (from: string, ...to: string[]) => ({ from, to: [from, ...to] });
  const respellings = [
    pick("'", "’", "‘"),
    pick('"', "“", "”"),
    pick(" // ", "/", "//", " / ", "// ", " /", "  //  ", "\t//\t"),
    pick(" ", "  ", "\t", "   "),
  ];
  const respelled = fc
    .record({
      name: fc.constantFrom(...NAMES),
      choices: fc.infiniteStream(fc.nat(99)),
      decomposed: fc.boolean(),
    })
    .map(({ name, choices, decomposed }) => {
      const typed = name.replace(/ \/\/ |['" ]/g, (from) => {
        const { to } = respellings.find((each) => each.from === from)!;
        return to[choices.next().value! % to.length]!;
      });
      return { name, typed: decomposed ? typed.normalize("NFD") : typed };
    });

  // #964: name=Fire/Ice, a curly apostrophe or an accent typed on its own found nothing.
  it("finds a card first by its name with curly quotes, other face slashes, odd spaces or split accents (#964)", async () => {
    const handle = handlerOf({ db: database.db });
    let changed = 0;
    await fc.assert(
      fc.asyncProperty(respelled, async ({ name, typed }) => {
        if (typed !== name) changed += 1;
        const response = await asked(handle, `/printings?name=${encodeURIComponent(typed)}`);
        const { printings } = (await response.json()) as { printings: { name: string }[] };
        expect(printings[0]?.name).toBe(name);
      }),
      {
        ...runs(120),
        examples: [
          [{ name: "Fire // Ice", typed: "Fire/Ice" }],
          [{ name: "Fire // Ice", typed: "Fire//Ice" }],
          [{ name: "Fire // Ice", typed: "Fire\t  /  \tIce" }],
          [
            {
              name: "Erase (Not the Urza's Legacy One)",
              typed: "Erase (Not the Urza’s Legacy One)",
            },
          ],
          [{ name: "SP//dr, Piloted by Peni", typed: "SP//dr, Piloted by Peni" }],
          [{ name: "SP//dr, Piloted by Peni", typed: "SP//dr" }],
        ],
      },
    );
    expect(changed).toBeGreaterThan(50);
  });
});

describe("a gallery of cold images on the dev asset server", () => {
  const CARDS = 5;
  const realOpen = scryfallTransport.open;

  beforeAll(() => {
    replaceFiles(
      () => "/dev-assets-gallery",
      async (call, _real, args) => {
        if (call === "stat" || call === "readFile") {
          throw Object.assign(new Error("no such file"), { code: "ENOENT" });
        }
        if (call === "open") {
          if (args[1] === "r") throw Object.assign(new Error("no such file"), { code: "ENOENT" });
          return {
            writeFile: async () => {},
            stat: async () => ({}),
            close: async () => {},
          };
        }
        return undefined;
      },
    );
  });
  afterAll(restoreFiles);
  afterEach(() => {
    scryfallTransport.open = realOpen;
  });

  type Fate = "answers" | "stalls" | "can't connect";
  const fate = fc.oneof(
    { arbitrary: fc.constant<Fate>("answers"), weight: 3 },
    { arbitrary: fc.constant<Fate>("stalls"), weight: 1 },
    { arbitrary: fc.constant<Fate>("can't connect"), weight: 1 },
  );
  const sizes = ["thumb", "grid", "display"] as const;

  // #964: 50 cold images opened 50 connections at once, most of them idle until their turn.
  it("opens one connection at a time, and sends every request though earlier ones stall or fail (#964)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(fate, { minLength: 2, maxLength: CARDS * sizes.length }),
        async (s, fates) => {
          const urls = Array.from({ length: CARDS }, (_, n) => links(`card-${n}`));
          const fateOf = new Map(
            fates.map((each, i) => [urls[Math.floor(i / 3)]![sizes[i % 3]!], each]),
          );
          let unsent = 0;
          let most = 0;
          const sent = new Set<string>();
          let release!: () => void;
          const stalled = new Promise<void>((resolve) => {
            release = resolve;
          });
          scryfallTransport.open = async (url) => {
            unsent += 1;
            most = Math.max(most, unsent);
            await s.schedule(Promise.resolve());
            if (fateOf.get(url) === "can't connect") {
              unsent -= 1;
              sent.add(url);
              throw new Error("connect ECONNREFUSED");
            }
            return async () => {
              unsent -= 1;
              sent.add(url);
              if (fateOf.get(url) === "stalls") await stalled;
              else await s.schedule(Promise.resolve());
              return imageAnswer(webp(url));
            };
          };
          const handle = createDevAssetsHandler({
            db: databaseOf(urls.map((image_uris, n) => storedRow(n, { image_uris }))),
            createClient: (options) =>
              createHttpClient({
                ...options,
                scryfallStandIn: { port: 1 },
                scryfallPace: {
                  send: async (request) => {
                    await s.schedule(Promise.resolve());
                    return request();
                  },
                  pause: async () => {},
                },
                sleep: async () => {},
                maxRetries: 1,
                allowUrl: isScryfall,
              }),
            cacheDir: "/dev-assets-gallery",
          });
          const gallery = fates.map((_, i) =>
            asked(handle, `/images/${syntheticId(Math.floor(i / 3))}/${sizes[i % 3]}.webp`),
          );
          await drain(s);
          const sentBeforeRelease = sent.size;
          release();
          await drain(s);
          const statuses = (await Promise.all(gallery)).map(({ status }) => status);

          expect(most).toBe(1);
          expect(sentBeforeRelease).toBe(fates.length);
          expect(statuses).toEqual(fates.map((each) => (each === "can't connect" ? 502 : 200)));
        },
      ),
      runs(40),
    );
  });
});
