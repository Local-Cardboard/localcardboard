// Proofs about the set symbol and rulings imports (src/lib/scryfall/set-symbols.ts and
// rulings.ts, with src/db/set-symbols.ts and rulings.ts) and about the route that serves the
// symbols (src/db/set-symbol-endpoint.ts). Each runs the real code on every value of a finite
// domain, which its comment names. A normal run takes a small domain. LCB_PROOFS=full takes
// the whole one, in about three minutes.
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { connectForImport } from "@/db/import-client";
import { applyRulings, RULING_STAGING } from "@/db/rulings";
import { cardRulings, importRun, setSymbol } from "@/db/schema";
import { answerSetSymbol } from "@/db/set-symbol-endpoint";
import {
  readWantedSymbols,
  saveSetSymbols,
  SET_SYMBOL_ROUTE,
  SET_SYMBOL_STAGING,
  setSymbolPath,
} from "@/db/set-symbols";
import { createStaging, insertRows } from "@/db/staging";
import { RESPONSES } from "@/lib/contract";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient } from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport } from "@/lib/http-client/scryfall-transport";
import { isStorableText } from "@/lib/parse";
import { inContract } from "../contract-check";
import { hasRealPostgres } from "../db";
import {
  drawing,
  fakeRulingsHost,
  fakeSymbolHost,
  noSuchSymbol,
  otherRulings,
  rulingLine,
  setsWithSymbols,
  symbolAddress,
  symbolReply,
  withEmptyImports,
} from "../fake-import-sources";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings, loadSets } from "../search-fixtures";

const database = withEmptyImports();
const full = process.env.LCB_PROOFS === "full";
const BOLT = "4457ed35-7c10-48c8-9776-456485fdf070";

/** Every list of `length` values, in every order and with repeats. */
const lists = <T>(values: readonly T[], length: number): T[][] =>
  length === 0
    ? [[]]
    : lists(values, length - 1).flatMap((list) => values.map((value) => [...list, value]));

const listsUpTo = <T>(values: readonly T[], most: number): T[][] =>
  Array.from({ length: most + 1 }, (_, length) => lists(values, length)).flat();

/** Every way to take up to `most` values when neither order nor place matters. */
const choices = <T>(values: readonly T[], most: number): T[][] =>
  values.length === 0 || most === 0
    ? [[]]
    : [
        ...choices(values.slice(1), most),
        ...choices(values, most - 1).map((rest) => [values[0]!, ...rest]),
      ];

/** Every way to take some of the values, each at most once, in every order. */
const arrangements = <T>(values: readonly T[]): T[][] => [
  [],
  ...values.flatMap((first, i) =>
    arrangements(values.toSpliced(i, 1)).map((rest) => [first, ...rest]),
  ),
];

// Every character a header can hold. NUL, CR and LF end it.
const HEADER_CHARACTERS = Array.from({ length: 256 }, (_, byte) =>
  String.fromCharCode(byte),
).filter((character) => !["\0", "\n", "\r"].includes(character));

async function giveSets(sets: { address: string; missing?: boolean }[]) {
  await database.rows(sql`DELETE FROM card_set`);
  await database.rows(sql`
    INSERT INTO card_set (data, missing_since)
    SELECT jsonb_build_object('id', gen_random_uuid(), 'code', 'c' || n, 'name', 'A set',
        'set_type', 'expansion', 'icon_svg_uri', one->>'address'),
      CASE WHEN (one->>'missing')::boolean THEN date '2026-01-01' END
    FROM jsonb_array_elements(${JSON.stringify(sets)}::text::jsonb) WITH ORDINALITY AS l(one, n)`);
}

async function openSymbol(name: string, query = "") {
  const request = new Request(`http://localhost${SET_SYMBOL_ROUTE}x.svg${query}`);
  return (await answerSetSymbol(database.db, request, `${name}.svg`)).response;
}

describe("a set symbol's name", () => {
  const readNames = async (names: string[]) => {
    await giveSets(names.map((name) => ({ address: symbolAddress(name) })));
    const wanted = await readWantedSymbols(database.db, { force: true });
    return new Set(wanted.flatMap(({ name }) => (name === null ? [] : [name])));
  };

  // readWantedSymbols and setSymbolPath read it from the address with one SQL pattern, and
  // answerSetSymbol has a pattern of its own. Names of up to two (full: three) of these.
  it("is read from an address exactly when the route serves it", async () => {
    expect(existsSync(`src/app${SET_SYMBOL_ROUTE}[file]/route.ts`)).toBe(true);
    const characters = ["a", "z", "0", "9", "_", "A", "Z", "-", ".", "%", "é", "\n", "/", "?", " "];
    const names = listsUpTo(characters, full ? 3 : 2)
      .slice(1)
      .map((list) => list.join(""));
    const read = await readNames(names);
    await database.rows(sql`
      INSERT INTO set_symbol (name, svg)
      SELECT name, '<svg >' FROM jsonb_array_elements_text(${JSON.stringify(names)}::text::jsonb) AS n(name)`);
    for (const name of names) {
      expect((await openSymbol(name)).status === 200, JSON.stringify(name)).toBe(read.has(name));
    }
    expect(read.size).toBeGreaterThan(20);
  });

  // Both patterns are a run of one character class, so each character settles itself.
  it("takes only a to z, 0 to 9 and _ of every Unicode character", async () => {
    const last = full ? 0x10ffff : 0x24f;
    const taken: string[] = [];
    for (let start = 1; start <= last; start += 100_000) {
      const characters = Array.from({ length: Math.min(100_000, last - start + 1) }, (_, i) =>
        start + i >= 0xd800 && start + i <= 0xdfff ? "a" : String.fromCodePoint(start + i),
      );
      const read = await readNames(characters.map((character) => `x${character}x`));
      taken.push(...[...read].map((name) => name.slice(1, -1)));
    }
    const served = [..."abcdefghijklmnopqrstuvwxyz0123456789_"];
    expect([...new Set(taken)].toSorted()).toEqual(served.toSorted());
  }, 1_800_000);

  // The card page reads the name on every request, so if Scryfall changed the form, cards
  // would show no symbol.
  it("is none in an address of another form, never a wrong one", async () => {
    await database.db.insert(setSymbol).values({ name: "neo", svg: "<svg >" });
    const known = [symbolAddress("neo"), "https://svgs.scryfall.io/sets/neo.svg"];
    const others = [
      "https://svgs.scryfall.io/sets/neo.svgz",
      "https://svgs.scryfall.io/sets/neo.svg#1",
      "https://svgs.scryfall.io/sets/neo.svg&1",
      "https://svgs.scryfall.io/sets/neo.png?1",
      "https://svgs.scryfall.io/sets/v2/neo.svg?1",
      "https://svgs.scryfall.io/v2/sets/neo.svg?1",
      "https://svgs-scryfall.io/sets/neo.svg?1",
      "https://cards.scryfall.io/sets/neo.svg?1",
      "http://svgs.scryfall.io/sets/neo.svg?1",
      "https://example.com/?https://svgs.scryfall.io/sets/neo.svg?1",
    ];
    await giveSets([...known, ...others].map((address) => ({ address })));
    const wanted = await readWantedSymbols(database.db, { force: true });
    const unread = wanted.flatMap(({ name, uri }) => (name === null ? [uri] : []));
    expect(unread.toSorted()).toEqual(others.toSorted());
    const linked = await database.rows<{ address: string }>(sql`
      SELECT listed.icon_svg_uri AS address FROM card_set AS listed
      WHERE ${setSymbolPath(sql`listed.scryfall_id`)} IS NOT NULL`);
    expect(linked.map(({ address }) => address).toSorted()).toEqual(known.toSorted());
  });
});

describe("the symbols an import asks for", () => {
  const addresses = [
    ...["neo.svg?1", "neo.svg?2", "neo.svg", "zen.svg?1", "default.svg?1", "default.svg"].map(
      (end) => ({ address: `https://svgs.scryfall.io/sets/${end}`, name: end.split(".")[0]! }),
    ),
    { address: "https://example.com/neo.svg", name: null },
    { address: "https://svgs.scryfall.io/sets/NEO.svg?1", name: null },
  ];
  const sets = addresses.flatMap((one) => [
    { ...one, missing: false },
    { ...one, missing: true },
  ]);

  // Up to two (full: four) sets over eight addresses, each still listed or not, with neo's
  // symbol stored or not. One staged name per symbol is what keeps the staging table's key
  // from failing a run after minutes of downloads.
  it("name each missing symbol once and never Scryfall's stand-in", async () => {
    const unique = <T>(values: T[]) => [...new Set(values)].toSorted();
    let checked = 0;
    for (const stored of [false, true]) {
      if (stored) await database.db.insert(setSymbol).values({ name: "neo", svg: "<svg >" });
      for (const listed of choices(sets, full ? 4 : 2)) {
        await giveSets(listed);
        const current = listed.filter(({ missing }) => !missing);
        for (const force of [false, true]) {
          const wanted = await readWantedSymbols(database.db, { force });
          const names = wanted.flatMap(({ name }) => (name === null ? [] : [name]));
          const lacking = current.flatMap(({ name }) =>
            name === null || name === "default" || (name === "neo" && stored && !force)
              ? []
              : [name],
          );
          expect(names.toSorted(), JSON.stringify(listed)).toEqual(unique(lacking));
          const odd = wanted.flatMap(({ name, uri }) => (name === null ? [uri] : []));
          const unread = current.flatMap(({ name, address }) => (name === null ? [address] : []));
          expect(odd.toSorted()).toEqual(unique(unread));
          for (const { name, uri } of wanted) {
            expect(current).toContainEqual({ address: uri, name, missing: false });
          }
          checked += 1;
        }
      }
    }
    expect(checked).toBe(full ? 19_380 : 612);
  }, 1_800_000);
});

describe("runs of the set symbol import", () => {
  const names = Array.from({ length: 11 }, (_, i) => `s${String(i).padStart(2, "0")}`);

  // A run stops after ten problems, and the next starts with those that haven't failed. Of 11
  // names, the first nine, every second one or the first ten fail (full: each of the 2,048
  // sets of names).
  it("store each symbol that fewer than ten failing ones sort before, and the rest a night later", async () => {
    await loadSets(database, setsWithSymbols(names.map(symbolAddress)));
    const failing = full ? Array.from({ length: 2 ** 11 }, (_, i) => i) : [0x1ff, 0x555, 0x3ff];
    for (const chosen of failing) {
      const fails = (name: string) => (chosen >> names.indexOf(name)) & 1;
      await database.rows(sql`TRUNCATE set_symbol, import_run`);
      const { load } = fakeSymbolHost(database.db, (name) =>
        fails(name) ? noSuchSymbol() : symbolReply("<svg ></svg>"),
      );
      const stored = async () => {
        const symbols = await database.db.select({ name: setSymbol.name }).from(setSymbol);
        return symbols.map(({ name }) => name).toSorted();
      };
      const within = names.filter(
        (name, i) => !fails(name) && names.slice(0, i).filter(fails).length < 10,
      );
      await load();
      expect(await stored()).toEqual(within);
      await load();
      expect(await stored()).toEqual(names.filter((name) => !fails(name)));
    }
  }, 1_800_000);

  // SymbolImports.tla covers every order of two runs. This is the order that would ask
  // twice, on two sessions of Postgres.
  it.runIf(hasRealPostgres)("ask for each missing symbol once when two overlap", async () => {
    await loadSets(database, setsWithSymbols(names.map(symbolAddress)));
    let goOn!: () => void;
    const held = new Promise<void>((resolve) => (goOn = resolve));
    const first = fakeSymbolHost(connectForImport(), async () => {
      await held;
      return symbolReply("<svg ></svg>");
    });
    const second = fakeSymbolHost(connectForImport(), () => symbolReply("<svg ></svg>"));
    const runs = [first.load()];
    await vi.waitFor(() => expect(first.asked).toHaveLength(1));
    runs.push(second.load());
    await vi.waitFor(async () => {
      const [waiting] = await database.rows<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      expect(waiting).toEqual({ n: 1 });
    });
    goOn();
    expect(await Promise.all(runs)).toMatchObject([
      { status: "succeeded", counts: { wanted: 11, added: 11 } },
      { status: "succeeded", counts: { wanted: 0, added: 0 } },
    ]);
    expect([first.asked, second.asked]).toEqual([names, []]);
  });
});

describe("saving set symbols", () => {
  // Two names, each absent or one of two drawings, stored and staged: 81 pairs.
  const states = lists([null, "<svg >one", "<svg >two"], 2);
  const rowsOf = (state: (string | null)[]) =>
    state.flatMap((svg, i) => (svg === null ? [] : [{ name: `s${i}`, svg }]));

  async function saveEach(save: () => ReturnType<typeof saveSetSymbols>) {
    for (const before of states) {
      for (const staged of states) {
        await database.rows(sql`DELETE FROM set_symbol`);
        if (rowsOf(before).length > 0) await database.db.insert(setSymbol).values(rowsOf(before));
        await createStaging(database.db, SET_SYMBOL_STAGING);
        const lines = rowsOf(staged).map(({ name, svg }) => [name, svg]);
        await insertRows(database.db, SET_SYMBOL_STAGING.symbols, lines);
        const added = staged.filter((svg, i) => svg !== null && before[i] === null);
        const changed = staged.filter((svg, i) => svg && before[i] && svg !== before[i]);
        expect(await save()).toEqual({ added: added.length, changed: changed.length });
        const now = await database.db
          .select({ name: setSymbol.name, svg: setSymbol.svg })
          .from(setSymbol)
          .orderBy(setSymbol.name);
        expect(now).toEqual(rowsOf(before.map((svg, i) => staged[i] ?? svg)));
      }
    }
  }

  it("counts exactly the new and the redrawn ones", () =>
    saveEach(() => saveSetSymbols(database.db)));

  // A key lock marks xmax on the stored rows, which the count of new rows reads.
  it.runIf(hasRealPostgres)("counts the same while another session locks the rows", () =>
    database.db.withSession((other) =>
      saveEach(() =>
        other.transaction(async (tx) => {
          await tx.execute(sql`SELECT FROM set_symbol FOR KEY SHARE`);
          return saveSetSymbols(database.db);
        }),
      ),
    ),
  );
});

describe("the answer to a symbol's address", () => {
  // Every reply answerSetSymbol can build: a stored, unknown or refused name, with the
  // version right, wrong, absent or sent twice. The import stores each drawing as it came,
  // whatever its colour and whatever it runs or loads.
  it("carries the headers that stop scripts and loads whenever it holds a drawing", async () => {
    const drawings: Record<string, string> = {
      plain: drawing("M0 0h9v9z"),
      script: `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
      white: `<svg xmlns="http://www.w3.org/2000/svg" fill="#fff"><image href="https://example.com/x"/></svg>`,
    };
    const stored = Object.keys(drawings);
    await loadSets(database, setsWithSymbols(stored.map(symbolAddress)));
    const { load } = fakeSymbolHost(database.db, (name) => symbolReply(drawings[name]!));
    expect(await load()).toMatchObject({ counts: { added: 3, problems: [] } });
    const versions = new Map(
      (await database.db.select().from(setSymbol)).map(({ name, version }) => [name, version]),
    );
    let shown = 0;
    for (const name of [...stored, "absent", "Plain", "plain.svg", ""]) {
      const version = versions.get(name);
      for (const query of ["", "?v=", "?v=00000000", `?v=${version}`, `?v=${version}&v=0`]) {
        const response = await openSymbol(name, query);
        if (version === undefined) {
          expect(response.status).toBe(404);
          expect(response.headers.get("Content-Type")).toContain("application/json");
          continue;
        }
        shown += 1;
        expect(Object.fromEntries(response.headers)).toEqual({
          "content-type": "image/svg+xml",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          "x-content-type-options": "nosniff",
          "cache-control": query.startsWith(`?v=${version}`)
            ? "public, max-age=31536000, immutable"
            : "no-cache",
          etag: `"${version}"`,
        });
        expect(await response.text()).toBe(drawings[name]);
      }
    }
    expect(shown).toBe(15);
  });
});

describe("a reply to the symbol import", () => {
  // Five replies at the limit of 500,000 bytes (full: every one of up to three chunks of
  // six sizes around it).
  it("is stored whole up to the limit and cancelled above it", async () => {
    await loadSets(database, setsWithSymbols([symbolAddress("neo")]));
    const half = 250_000;
    const replies = full
      ? listsUpTo([0, 1, half, 499_999, 500_000, 500_001], 3).slice(1)
      : [[500_000], [500_001], [half, half], [500_000, 1], [half, half, 1]];
    for (const chunks of replies) {
      const total = chunks.reduce((sum, size) => sum + size, 0);
      const whole = Buffer.alloc(total, " ");
      whole.write("<svg ></svg>");
      let sent = 0;
      let pulled = 0;
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (pulled === chunks.length) return controller.close();
            const size = chunks[pulled++]!;
            controller.enqueue(new Uint8Array(whole.subarray(sent, (sent += size))));
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      await database.rows(sql`DELETE FROM set_symbol`);
      const outcome = await fakeSymbolHost(database.db, () => symbolReply(body)).load();
      const stored = await database.db.select({ svg: setSymbol.svg }).from(setSymbol);
      const fits = total <= 500_000;
      expect(cancelled, String(chunks)).toBe(!fits);
      expect(stored).toEqual(fits && total >= 12 ? [{ svg: whole.toString() }] : []);
      if (!fits) {
        expect(outcome).toMatchObject({
          counts: { problems: [{ symbol: "neo", problem: "larger than 500000 bytes" }] },
        });
        // It stops at the chunk that passes the limit.
        expect(sent - chunks[pulled - 1]!).toBeLessThanOrEqual(500_000);
      }
    }
  }, 300_000);

  // import:set-symbols gives its client this allowUrl. Every list of up to three (full: five)
  // replies: a redirect to one of seven addresses, two statuses to retry and a lost
  // connection. The client follows five redirects, so full adds each six on Scryfall.
  it("can only send the client on to Scryfall, and each request takes a turn", async () => {
    const here = [
      "https://svgs.scryfall.io/sets/b.svg",
      "https://api.scryfall.com/c",
      "http://svgs.scryfall.io/d",
      "/e",
    ];
    const away = ["https://example.com/f", "//example.com/g", "https://scryfall.io.example.com/h"];
    let inTurn = false;
    const pace = {
      async send<T>(request: () => Promise<T>) {
        inTurn = true;
        try {
          return await request();
        } finally {
          inTurn = false;
        }
      },
      pause: async () => {},
    };
    const replies = [...here, ...away, "500", "429", "lost"];
    for (const script of [...listsUpTo(replies, full ? 5 : 3), ...(full ? lists(here, 6) : [])]) {
      let sent = 0;
      const wrong: string[] = [];
      const fetch = async (input: string | URL | Request) => {
        if (!inTurn || !isScryfall(String(input))) wrong.push(String(input));
        const reply = script[sent++];
        if (reply === undefined) return new Response("whole");
        if (reply === "lost") throw new TypeError("fetch failed");
        return /^\d/.test(reply)
          ? new Response(null, { status: Number(reply) })
          : new Response(null, { status: 302, headers: { Location: reply } });
      };
      const options = { fetch, scryfallPace: pace, allowUrl: isScryfall, sleep: async () => {} };
      const problem = await createHttpClient(options)
        .getResponse(symbolAddress("a"), "image/svg+xml")
        .then(() => "", errorMessage);
      const what = script.join(" ");
      expect(wrong, what).toEqual([]);
      const last = script[sent - 1];
      const refused = last !== undefined && away.includes(last);
      expect(problem.includes("blocked by allowed host check"), what).toBe(refused);
      if (script.every((reply) => here.includes(reply))) {
        expect(sent).toBe(Math.min(script.length, 5) + 1);
        expect(problem === "", what).toBe(script.length <= 5);
      }
    }
  }, 300_000);
});

describe("a run's log", () => {
  const lastRun = async () => {
    const [run] = await database.db
      .select({ status: importRun.status, counts: importRun.counts })
      .from(importRun)
      .orderBy(sql`id DESC`)
      .limit(1);
    return run!;
  };

  // A problem quotes two texts of a reply: its content type, up to a semicolon, and the
  // address it redirects to. Each character a header can hold is in both.
  it("takes every content type and redirect a symbol can be sent with", async () => {
    await loadSets(database, setsWithSymbols(["moved", "neo", "zen"].map(symbolAddress)));
    const every = HEADER_CHARACTERS.filter((character) => character !== ";").join("");
    const type = `x${every}x`;
    const Location = `https://example.com/${every}`;
    const { load } = fakeSymbolHost(database.db, (name) => {
      if (name === "neo") return symbolReply(drawing("M0 0h9v9z"));
      if (name === "zen") return new Response("no", { headers: { "Content-Type": type } });
      if (name === "moved") return new Response(null, { status: 302, headers: { Location } });
      return noSuchSymbol();
    });
    expect(await load()).toMatchObject({ status: "succeeded", counts: { added: 1 } });
    expect(await lastRun()).toMatchObject({
      status: "succeeded",
      counts: {
        problems: [
          { symbol: "moved", problem: `${new URL(Location).href}: HTTP 404` },
          { symbol: "zen", problem: `sent as ${type}, not image/svg+xml` },
        ],
      },
    });

    // Alone, in the host, path, query and fragment. Not every one makes an address.
    for (const one of HEADER_CHARACTERS) {
      for (const to of [
        `https://x${one}y.example.com/${one}?${one}#${one}`,
        `/${one}`,
        `//${one}`,
      ]) {
        const fetch = async () => new Response(null, { status: 302, headers: { Location: to } });
        const problem = await createHttpClient({ fetch, allowUrl: isScryfall })
          .getResponse(symbolAddress("a"), "image/svg+xml")
          .then(() => "", errorMessage);
        expect(problem).not.toBe("");
        expect(isStorableText(problem), problem).toBe(true);
      }
    }
  });

  // Each of the 256 bytes in a header, from a server on this machine through the client's
  // own transport to Scryfall.
  it("takes whatever a server puts in a header", async () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.once("data", (request) => {
        const byte = Number(/^GET \/(\d+)/.exec(request.toString("latin1"))![1]);
        const head = "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 0\r\nContent-Type: x";
        socket.end(Buffer.from(`${head}${String.fromCharCode(byte)}x\r\n\r\n`, "latin1"));
      });
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    try {
      const texts = await Promise.all(
        Array.from({ length: 256 }, async (_, byte) => {
          const address = `http://svgs.scryfall.io/${byte}`;
          const send = await scryfallTransport.open(address, {}, { port });
          return send().then((reply) => reply.headers.get("content-type") ?? "", errorMessage);
        }),
      );
      expect(texts.filter((text) => !isStorableText(text))).toEqual([]);
      expect(texts[0]).toContain("Parse Error");
      expect(texts[0xe9]).toBe("xéx");
    } finally {
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  });

  // Every field of a line, holding each kind of value Postgres or the shape check refuses.
  it("takes every odd line of a rulings file", async () => {
    const whole = JSON.parse(rulingLine(BOLT, "Fine.")) as Record<string, unknown>;
    const values = ["\0", "\ud83c", "\udf00", "", 7, null, ["\0"], { "\ud83c": 1 }];
    const odd = [
      ...Object.keys(whole).flatMap((field) =>
        values.map((value) => JSON.stringify({ ...whole, [field]: value })),
      ),
      ...["{", "\0", "\ud83c", '"\\ud83c"', "null", "7", "[]", "{}"],
    ];
    const { load } = fakeRulingsHost(database.db);
    for (let at = 0, day = 1; at < odd.length; at += 10, day++) {
      const lines = odd.slice(at, at + 10);
      const outcome = await load(day, [rulingLine(BOLT, "Fine."), ...lines]);
      expect(outcome.status, lines.join("\n")).toBe("succeeded");
      const { counts } = await lastRun();
      expect(counts.oddRecords).toHaveLength(lines.length);
      expect(JSON.parse(JSON.stringify(outcome.counts))).toEqual(counts);
    }
  });
});

describe("saving a rulings file", () => {
  // Every pair of a card's stored rulings and its lines in the next file: any of three
  // (full: four) rulings, two of them on one date, in any order. Each pair has a card of its
  // own in one import, as a card's row depends on its own lines alone. Each card's first line
  // comes again after its last.
  it("ends at the file's own content and does nothing the second time", async () => {
    const rulings = [
      { publishedAt: "2020-01-01", source: "wotc", text: "B" },
      { publishedAt: "2020-01-01", source: "scryfall", text: "A" },
      { publishedAt: "2019-12-31", source: "wotc", text: "C" },
      { publishedAt: "2020-02-01", source: "wotc", text: "A" },
    ].slice(0, full ? 4 : 3);
    type Rulings = typeof rulings;
    const pairs = lists(arrangements(rulings), 2);
    // A card's lines are far apart in the file.
    const file = (side: 0 | 1) =>
      Array.from({ length: rulings.length + 1 }).flatMap((_, place) =>
        pairs.flatMap((pair, card) => {
          const own = pair[side]!;
          const one = place === own.length ? own[0] : own[place];
          if (!one) return [];
          const { text, source, publishedAt: published_at } = one;
          return [rulingLine(syntheticId(card), text, { source, published_at })];
        }),
      );
    // By date, and in the file's order within one.
    const shown = (list: Rulings) =>
      list.toSorted((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
    const expected = (side: 0 | 1) =>
      new Map(
        pairs.flatMap((pair, card) =>
          pair[side]!.length > 0 ? [[syntheticId(card), shown(pair[side]!)] as const] : [],
        ),
      );
    const stored = async () =>
      new Map(
        (await database.db.select().from(cardRulings)).map((row) => [row.oracleId, row.rulings]),
      );

    const { load } = fakeRulingsHost(database.db);
    await load(1, file(0), { allowMissing: true });
    expect(await stored()).toEqual(expected(0));
    const had = pairs.filter(([before]) => before!.length > 0);
    const kept = had.filter(([, after]) => after!.length > 0);
    const counts = {
      cards: expected(1).size,
      cardsAdded: expected(1).size - kept.length,
      cardsChanged: kept.filter(
        (pair) => JSON.stringify(shown(pair[0]!)) !== JSON.stringify(shown(pair[1]!)),
      ).length,
      cardsRemoved: had.length - kept.length,
    };
    expect(await load(2, file(1), { allowMissing: true })).toMatchObject({ counts });
    expect(await stored()).toEqual(expected(1));
    const nothing = { cards: counts.cards, cardsAdded: 0, cardsChanged: 0, cardsRemoved: 0 };
    expect(await load(3, file(1))).toMatchObject({ counts: nothing });
    expect(await stored()).toEqual(expected(1));
  }, 60_000);

  // Every pair of a card's stored rulings and its readable lines in the next file, any of
  // three rulings in any order, with and without an odd line that names the card. All save at
  // once, past the ten odd lines a run may have, as that limit is the reader's.
  it("leaves a card with an odd line as it was, and every other as its lines say", async () => {
    const rulings = ["A", "B", "C"].map((text, day) => ({
      ...{ publishedAt: `2020-01-0${day + 1}`, source: "wotc" as const, text },
    }));
    const cases = lists(arrangements(rulings), 2).flatMap(([before, after]) =>
      [true, false].map((odd) => ({ before: before!, after: after!, odd })),
    );
    const byDate = (list: typeof rulings) =>
      list.toSorted((a, b) => (a.publishedAt < b.publishedAt ? -1 : 1));
    const save = (side: "before" | "after") =>
      database.db.transaction(async (tx) => {
        await createStaging(tx, RULING_STAGING);
        const lines = cases.flatMap((one, card) =>
          one[side].map((ruling, place) => [place, syntheticId(card), JSON.stringify(ruling)]),
        );
        await insertRows(tx, RULING_STAGING.rulings, lines);
        const oddRecords = cases.flatMap(({ odd }, card) =>
          odd && side === "after"
            ? [{ file: "rulings", line: 1, id: syntheticId(card), problem: "odd" }]
            : [],
        );
        return applyRulings(tx, { allowMissing: true, oddRecords });
      });
    await save("before");
    await save("after");
    const stored = new Map(
      (await database.db.select().from(cardRulings)).map((row) => [row.oracleId, row.rulings]),
    );
    for (const [card, { before, after, odd }] of cases.entries()) {
      const want = byDate(odd ? before : after);
      expect(stored.get(syntheticId(card)) ?? [], JSON.stringify(cases[card])).toEqual(want);
    }
    expect(cases).toHaveLength(512);
  });

  // The brake compares how many rulings there are, not which (docs/agents/database.md).
  it("goes on when a file rewords every ruling", async () => {
    const { load } = fakeRulingsHost(database.db);
    await load(1, otherRulings());
    const reworded = otherRulings().map((line) => line.replace("Other", "Reworded"));
    expect(await load(2, reworded)).toMatchObject({
      status: "succeeded",
      counts: { cards: 40, cardsChanged: 40 },
    });
  });

  // Rulings are sorted by their dates as text. Neighbours in order put any two dates in
  // order, so this covers every pair of dates in these years (full: 0 to 9999).
  it("sorts dates as text in the order of the calendar, whatever the collation", async () => {
    const collations = await database.rows<{ name: string }>(sql`
      SELECT collname AS name FROM pg_collation
      WHERE collencoding IN (-1, pg_char_to_encoding('UTF8')) AND collname IN ('default', 'C',
        'POSIX', 'en_US.utf8', 'und-x-icu', 'en-US-x-icu', 'sv-x-icu', 'ar-x-icu')`);
    expect(collations.length).toBeGreaterThanOrEqual(2);
    for (const { name } of collations) {
      const [found] = await database.rows<{ dates: number; wrong: number }>(sql`
        SELECT count(*)::int AS dates,
          count(*) FILTER (WHERE NOT earlier < date COLLATE ${sql.identifier(name)})::int AS wrong
        FROM (SELECT date, lag(date) OVER (ORDER BY year, month, day) AS earlier FROM (
          SELECT year, month, day, lpad(year::text, 4, '0') || '-' || lpad(month::text, 2, '0')
            || '-' || lpad(day::text, 2, '0') AS date
          FROM generate_series(${full ? 0 : 2019}::int, ${full ? 9999 : 2021}::int) AS year,
            generate_series(1, 12) AS month, generate_series(1, 31) AS day) dates) neighbours`);
      expect(found, name).toEqual({ dates: (full ? 10_000 : 3) * 372, wrong: 0 });
    }
  }, 300_000);
});

describe("a stored ruling", () => {
  const found = RESPONSES["GET /api/cards/{cardKey}"][200].options[0];
  const inReply = (publishedAt: string, source = "wotc") =>
    found.shape.rulings.element.safeParse({ publishedAt, source, text: "Text." }).success;
  // Months 0 to 13 and days 0 to 32.
  const datesOf = (year: number) =>
    Array.from({ length: 14 * 33 }, (_, i) =>
      [year, Math.floor(i / 33), i % 33]
        .map((part, place) => String(part).padStart(place === 0 ? 4 : 2, "0"))
        .join("-"),
    );

  // Dates of two years (full: every date of the years 0 to 9999, and the impossible ones of
  // six years), and each source.
  it("has a date and a source that the contract takes", async () => {
    const { check } = fakeRulingsHost(database.db);
    const lineOn = (published_at: string) => rulingLine(BOLT, "Text.", { published_at });
    const refused = (full ? [0, 1900, 2000, 2023, 2024, 9999] : [1900, 2024])
      .flatMap(datesOf)
      .filter((date) => !inReply(date));
    for (let at = 0; at < refused.length; at += 10) {
      const odd = refused.slice(at, at + 10);
      expect(await check([lineOn("2024-01-01"), ...odd.map(lineOn)])).toMatchObject({
        rulings: 1,
        oddRecords: odd.map(() => ({ problem: expect.stringContaining("published_at") })),
      });
    }

    const years = full ? Array.from({ length: 10_000 }, (_, year) => year) : [1900, 2024];
    let dates = 0;
    for (let from = 0; from < years.length; from += 250) {
      const taken = years
        .slice(from, from + 250)
        .flatMap(datesOf)
        .filter((date) => inReply(date));
      const read = await check(taken.map(lineOn));
      expect(read).toMatchObject({ rulings: taken.length, oddRecords: [] });
      dates += taken.length;
    }
    expect(dates).toBe(full ? 3_652_425 : 365 + 366);

    for (const source of ["wotc", "scryfall", "", "WOTC", "judge", "null"]) {
      const { rulings } = await check([lineOn("2024-01-01"), rulingLine(BOLT, "x", { source })]);
      expect(rulings === 2, source).toBe(inReply("2024-01-01", source));
    }
  }, 300_000);

  it("comes back from Postgres in a reply the contract takes, text unchanged", async () => {
    await loadPrintings(database, [syntheticPrinting(1)]);
    const texts = [
      "x",
      " ",
      "\t\n\r",
      '{R} "quoted" \\ back',
      "絶対 🃏 é\u0301",
      "\u0001\u001f\ufffe",
    ];
    const line = (comment: string, i: number) =>
      JSON.stringify({ ...JSON.parse(rulingLine(BOLT, comment)), extra: i, text: "not this" });
    await fakeRulingsHost(database.db).load(1, texts.map(line));
    const request = new Request(`http://localhost/api/cards/${BOLT}`);
    const { response } = await answerCard(database.db, request, { cardKey: BOLT });
    const body = inContract("GET /api/cards/{cardKey}", 200, await response.json());
    expect(body).toMatchObject({
      rulings: texts.map((text) => ({ publishedAt: "2024-01-01", source: "wotc", text })),
    });
  });
});
