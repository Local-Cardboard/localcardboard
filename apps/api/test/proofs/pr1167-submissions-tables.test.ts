import { once } from "node:events";
import { rename } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import net, { createServer, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { DrizzleQueryError, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { nameLettersAsRead, nameWordAsMatched } from "@/db/fold";
import type { Db } from "@/db/query";
import { closeSearchDaemons, DaemonUnavailable } from "@/db/search/daemon-client";
import { DaemonConnection } from "@/db/search/daemon-connection";
import type { CopiesAtShop } from "@/db/stock";
import { deckSubmissionHeaders, RESPONSES } from "@/lib/contract";
import { coverDeck, type Need, type PrintingMode } from "@/lib/deck/cover";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetSubmissionSweep, submissionAttempt } from "@/lib/deck/submission-claims";
import { REFUSAL_STATUS } from "@/lib/refusal";
import { withSocketServer } from "../socket-server";
import { everyOrder, type Event, type Play, turns } from "./every-order";

// Laws of #1167 over finite tables of cases. LCB_PROOFS=full tries more of them.

const realConnect = net.connect;
const full = process.env.LCB_PROOFS === "full";
const ID = "3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e";

let said: string[];

beforeEach(() => {
  said = [];
  vi.spyOn(console, "error").mockImplementation((text) => void said.push(String(text)));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetDeckSubmissions();
  resetSubmissionSweep();
  closeSearchDaemons();
});

const post = (body: string, headers: Record<string, string>) =>
  new Request("http://127.0.0.1/api/deck", { method: "POST", body, headers });

describe("a recovery", () => {
  // Every value of "link", also written twice or beside other keys, and the keys near it.
  const VALUES = [
    "null",
    "true",
    "0",
    '""',
    '"moxfield.com/decks/testDeck00000000000001"',
    "[]",
    "{}",
  ];
  const OTHERS = ["", '"list":"1 Shock"', '"mode":"any"', '"Link":"x"', '"__proto__":{"link":"x"}'];
  const links = VALUES.flatMap((value) => [`"link":${value}`, `"link":${value},"link":"x"`]);
  const objectOf = (...members: string[]) => {
    const written = members.filter(Boolean).join();
    return `{${written}}`;
  };
  const objects = OTHERS.flatMap((other) =>
    links.flatMap((link) => [objectOf(other, link), objectOf(link, other)]),
  );
  const without = [
    ...OTHERS.map((other) => objectOf(other)),
    ...VALUES,
    '["link"]',
    '"link"',
    '[{"link":"x"}]',
  ];

  it("never reads a link, whatever the body's shape", async () => {
    const headers = { "Deck-Submission-ID": ID, "Deck-Submission-Attempt": "recovery" };
    const ask = async (body: string) => {
      const pools: string[] = [];
      const { response } = await answerDeck(
        (pool) => {
          pools.push(pool);
          throw new Error("a pool was asked for");
        },
        post(body, headers),
      ).catch(() => ({ response: undefined }));
      return { status: response?.status, message: (await response?.json())?.message, pools };
    };
    for (const body of new Set(objects)) {
      const message = "Only a pasted list can be recovered: the player must submit a link again";
      expect(await ask(body), body).toEqual({ status: 400, message, pools: [] });
    }
    for (const body of new Set(without))
      expect((await ask(body)).pools, body).not.toContain("moxfield");
  });
});

describe("the refusals of the contract", () => {
  // The refusals a reply schema names, however deep its unions go.
  function refusalsOf(schema: z.ZodType): string[] {
    const { def } = schema as unknown as { def: { type: string; options?: z.ZodType[] } };
    if (def.type === "union") return def.options!.flatMap(refusalsOf);
    const { refusal } = (schema as z.ZodObject<{ refusal: z.ZodType }>).shape;
    return refusal ? [...((refusal as z.ZodEnum).options as string[])] : [];
  }

  it("are each sent with the status they are listed under, and none is left out", () => {
    const listed = Object.entries(RESPONSES).flatMap(([route, replies]) =>
      Object.entries(replies).flatMap(([status, schema]) =>
        refusalsOf(schema).map((refusal) => ({ route, refusal, status: Number(status) })),
      ),
    );
    expect(listed.length).toBeGreaterThan(50);
    for (const { route, refusal, status } of listed)
      expect(REFUSAL_STATUS[refusal as keyof typeof REFUSAL_STATUS], `${route} ${refusal}`).toBe(
        status,
      );
    expect(new Set(listed.map(({ refusal }) => refusal))).toEqual(
      new Set(Object.keys(REFUSAL_STATUS)),
    );
  });
});

describe("a submission ID's header", () => {
  const accepts = (id: string) =>
    deckSubmissionHeaders.safeParse({ "Deck-Submission-ID": id }).success;

  it("is taken only as 36 characters of a random UUID, each place on its own", () => {
    const shape = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx";
    const allowed: Record<string, string> = {
      x: "0123456789abcdefABCDEF",
      y: "89abAB",
      "-": "-",
      "4": "4",
    };
    // A header holds bytes, read as these characters.
    const bytes = Array.from({ length: 256 }, (_, code) => String.fromCharCode(code));
    for (const base of full ? [ID, ID.toUpperCase()] : [ID]) {
      for (let place = 0; place < shape.length; place++) {
        expect(accepts(base.slice(0, place))).toBe(false);
        const taken = bytes.filter((byte) =>
          accepts(base.slice(0, place) + byte + base.slice(place + 1)),
        );
        expect(taken.sort(), `place ${place}`).toEqual([...allowed[shape[place]!]!].sort());
      }
      const longer = bytes.filter((byte) => accepts(base + byte) || accepts(byte + base));
      expect(longer).toEqual([]);
    }
    // What a header sent twice reads as.
    expect(accepts(`${ID}, ${ID}`)).toBe(false);
    // The check is one pattern of single characters, so the places don't depend on each other.
    const pattern = z.toJSONSchema(deckSubmissionHeaders.shape["Deck-Submission-ID"]).pattern;
    expect(pattern).toBe(
      "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$",
    );
  });

  it("is sent to Postgres in lower case, however the player wrote it", async () => {
    const dialect = new PgDialect();
    const swapped = [...ID].map((c, k) => (k % 2 ? c.toUpperCase() : c)).join("");
    for (const id of [ID, ID.toUpperCase(), swapped]) {
      const sent: unknown[] = [];
      const execute = (query: SQL) => {
        sent.push(...dialect.sqlToQuery(query).params);
        return Promise.resolve([]);
      };
      const transaction = (work: (tx: Db) => Promise<unknown>) =>
        work({ execute } as unknown as Db);
      const asked = post('{"list":"1 Shock"}', { "Deck-Submission-ID": id });
      await answerDeck(() => ({ transaction }) as unknown as Db, asked);
      expect(sent, id).toContain(ID);
      resetDeckSubmissions();
    }
  });
});

describe("the log of a submission", () => {
  // Drizzle's error quotes the statement's values.
  const quoting = (cause?: Error) =>
    new DrizzleQueryError(`INSERT INTO deck_submission VALUES (${ID})`, [ID], cause);
  const ERRORS: Record<string, () => unknown> = {
    "a driver's error": () => Object.assign(new Error(ID), { code: "CONNECTION_CLOSED" }),
    "Postgres's error in Drizzle's": () =>
      quoting(Object.assign(new Error(ID), { code: "42501", detail: ID })),
    "Drizzle's error alone": () => quoting(),
    "an error with a number for a code": () => Object.assign(new Error(ID), { code: 5 }),
    "a text": () => ID,
    nothing: () => undefined,
    "several errors": () => new AggregateError([new Error(ID)], ID),
  };
  const PLACES: Record<string, (error: () => unknown) => () => Db> = {
    "no pool": (error) => () => {
      throw error();
    },
    "no transaction": (error) => () =>
      ({ transaction: () => Promise.reject(error()) }) as unknown as Db,
    "a statement": (error) => () => {
      const execute = () => Promise.reject(error());
      const transaction = (work: (tx: Db) => Promise<unknown>) =>
        work({ execute } as unknown as Db);
      return { transaction } as unknown as Db;
    },
  };

  it("names no ID, wherever and however recording, giving back or sweeping one fails", async () => {
    for (const [place, failing] of Object.entries(PLACES))
      for (const [name, error] of Object.entries(ERRORS)) {
        said.length = 0;
        const label = `${name}, ${place}`;
        const broken = failing(error);
        expect(await submissionAttempt(broken, ID, { recovery: false }).claim(), label).toBe(
          "uncertain",
        );
        let works = true;
        const claimed = { transaction: () => Promise.resolve([1]) } as unknown as Db;
        const attempt = submissionAttempt(() => (works ? claimed : broken()), ID, {
          recovery: true,
        });
        expect(await attempt.claim(), label).toBe("claimed");
        works = false;
        await attempt.release();
        resetSubmissionSweep();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        await submissionAttempt(broken, ID, { recovery: false }).claim();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        vi.useRealTimers();
        resetSubmissionSweep();
        expect(said, label).toHaveLength(4);
        for (const line of said)
          expect(line, label).toMatch(
            /^(Deck submissions can't be recorded|Expired deck submissions can't be deleted) \((42501|CONNECTION_CLOSED|timed out|failed)\)$/,
          );
      }
  });
});

describe("the search daemon's connection", () => {
  const frame = (reply: object) => {
    const json = Buffer.from(JSON.stringify(reply));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(json.length, 0);
    return Buffer.concat([head, json]);
  };

  afterEach(() => {
    net.connect = realConnect;
    syncBuiltinESMExports();
  });

  // Two calls wait on one socket while replies come, their time ends and the socket closes.
  class Calls implements Play {
    private readonly socket = new Duplex({ read() {}, write: (_, __, written) => written() });
    private readonly connection = new DaemonConnection("/a/socket", vi.fn());
    private readonly said: Record<number, unknown[]> = { 1: [], 2: [] };
    // What each call's first event makes of it.
    private readonly right: Record<number, unknown> = {};
    // A reply can come twice, or after its call gave up.
    private readonly replies = [1, 2, 1, 2];
    private open = false;
    private closed = false;

    constructor() {
      vi.clearAllTimers();
      Object.assign(this.socket, { setNoDelay() {}, ref() {}, unref() {} });
      net.connect = (() => this.socket) as unknown as typeof net.connect;
      syncBuiltinESMExports();
      // The connection numbers its calls from 1. The first gives up first.
      for (const id of [1, 2]) {
        const over = (how: unknown) => this.said[id]!.push(how);
        const text = (error: Error) =>
          over(error.message.replace(/ms$|the search daemon('s)? /g, ""));
        this.connection.call({}, id * 100).then((reply) => over(reply.id), text);
      }
    }

    private settles(id: number, how: unknown) {
      this.right[id] ??= how;
    }

    events(): Event[] {
      if (!this.open)
        return [
          {
            name: "the socket opens",
            run: () => void ((this.open = true), this.socket.emit("connect")),
          },
        ];
      if (this.closed) return [];
      const events: Event[] = [];
      const add = (name: string, run: () => void) => events.push({ name, run });
      const read = (place: number) => {
        const [id] = this.replies.splice(place, 1);
        this.settles(id!, id);
        this.socket.emit("data", frame({ id, ok: true }));
      };
      this.replies.forEach((id, place) => {
        if (this.replies.indexOf(id) === place) add(`${id} is answered`, () => read(place));
      });
      const next = [1, 2].find((id) => this.right[id] === undefined);
      const timeUp = () => vi.advanceTimersByTime((next! - this.passed) * 100);
      if (next !== undefined) {
        add(`the time of ${next} ends`, () => {
          timeUp();
          this.passed = next;
          this.settles(next, `didn't answer in ${next * 100} `);
        });
        // Node reads its sockets between the timer and the immediate that gives up.
        const place = this.replies.indexOf(next);
        if (place >= 0)
          add(`the time of ${next} ends as its reply is read`, () => {
            timeUp();
            this.passed = next;
            read(place);
          });
      }
      const close = (how: string, run: () => void) =>
        add(how, () => {
          this.closed = true;
          for (const id of [1, 2]) this.settles(id, how);
          run();
        });
      close("closed the connection", () => this.socket.emit("close"));
      close("connection was closed", () => this.connection.close());
      return events;
    }

    private passed = 0;

    settle = () => turns(2);

    broken(over: boolean): string[] {
      const broken: string[] = [];
      for (const id of [1, 2]) {
        const right = this.right[id] === undefined ? [] : [this.right[id]];
        if (JSON.stringify(this.said[id]) !== JSON.stringify(right))
          broken.push(`${id} got ${JSON.stringify(this.said[id])}, not ${JSON.stringify(right)}`);
      }
      if (over && vi.getTimerCount() > 0) broken.push("a timer is left");
      const { waiting } = this.connection as unknown as { waiting: Map<number, unknown> };
      if (over && waiting.size > 0) broken.push("a call is left");
      return broken;
    }
  }

  it("settles each call once, by whichever comes first", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await everyOrder(
      () => new Calls(),
      (play, steps, over) => {
        const broken = play.broken(over);
        if (broken.length > 0) expect(broken, steps.join("\n")).toEqual([]);
      },
    );
  });

  it("uses a whole reply that waits in the socket when a busy process gets back to it", async () => {
    // One Unix socket holds about 200 kB on Linux and 8 kB on a Mac.
    const sizes = full ? [10, 1_000, 60_000, 70_000, 130_000, 190_000] : [1_000, 130_000];
    for (const size of sizes.filter((size) => process.platform === "linux" || size <= 1_000)) {
      await withSocketServer(
        (socket) =>
          socket.once("data", () => {
            socket.write(frame({ id: 1, ok: true, fill: "x".repeat(size) }));
            // The kernel has it all.
            expect(socket.writableLength, `${size}`).toBe(0);
            const until = performance.now() + 250;
            while (performance.now() < until);
          }),
        async (address) => {
          const connection = new DaemonConnection(address, vi.fn());
          // Time enough to connect and send on a busy machine, and over before the server lets go.
          const reply = await connection.call({}, 200);
          expect((reply.fill as string).length).toBe(size);
          connection.close();
        },
      );
    }
  });

  it("is never logged as Postgres being down, whatever ends it", async () => {
    const cause = async (call: Promise<unknown>) =>
      call.then(
        () => "answered",
        (error: unknown) => error,
      );
    const errors: Record<string, unknown> = {};
    errors["no socket"] = await cause(
      new DaemonConnection("/nowhere/search.sock", vi.fn()).call({}, 1_000),
    );
    errors["no abstract socket"] = await cause(
      new DaemonConnection("@lcb-nowhere", vi.fn()).call({}, 1_000),
    );
    await withSocketServer(
      () => {},
      async (address) => {
        // A socket file whose daemon died refuses the connection.
        const dead = `${address}.dead`;
        const server = createServer().listen(dead);
        await once(server, "listening");
        await rename(dead, `${dead}.kept`);
        await new Promise((resolve) => server.close(resolve));
        errors["a dead socket"] = await cause(
          new DaemonConnection(`${dead}.kept`, vi.fn()).call({}, 1_000),
        );
        const silent = new DaemonConnection(address, vi.fn());
        errors["no answer"] = await cause(silent.call({}, 20));
        errors["nested too deep"] = await cause(
          silent.call({ x: JSON.parse("[".repeat(200) + "]".repeat(200)) as unknown }, 20),
        );
        const waiting = cause(silent.call({}, 5_000));
        await turns(20);
        silent.close();
        errors["closed here"] = await waiting;
      },
    );
    const answers: Record<string, (socket: Socket) => void> = {
      "closed there": (socket) => socket.end(),
      "reset there": (socket) => socket.destroy(),
      "a broken frame": (socket) => socket.write(Buffer.from([255, 255, 255, 255])),
      "not JSON": (socket) =>
        socket.write(Buffer.concat([Buffer.from([1, 0, 0, 0]), Buffer.from("{")])),
      "a reply with no id": (socket) => socket.write(frame({ ok: true })),
    };
    for (const [name, answer] of Object.entries(answers))
      await withSocketServer(
        (socket) => {
          socket.on("error", () => {});
          socket.on("data", () => answer(socket));
        },
        async (address) => {
          errors[name] = await cause(new DaemonConnection(address, vi.fn()).call({}, 5_000));
        },
      );
    // What Node itself raises on an open socket.
    for (const code of ["ECONNRESET", "EPIPE", "ENOENT", "ECONNREFUSED", "ETIMEDOUT"])
      errors[`write ${code}`] = Object.assign(new Error(code), { code, syscall: "write" });

    for (const [name, error] of Object.entries(errors)) {
      expect(error, name).toBeInstanceOf(Error);
      said.length = 0;
      closeSearchDaemons();
      const refused = await answerOrRefuse(() =>
        Promise.reject(new DaemonUnavailable((error as Error).message, { cause: error })),
      );
      expect(refused.response.status, name).toBe(503);
      expect(said, name).toHaveLength(1);
      expect(said[0], name).not.toContain("Postgres");
    }
  });
});

describe("one order of a deck's needs", () => {
  const PRINTINGS = ["a1", "a2", "b1"];
  const entry = (quantity: number) => ({ section: "main" as const, quantity, name: "" });
  const NEEDS: Need[] = [1, 2].flatMap((quantity) => [
    { entry: entry(quantity), cardKey: "a", printing: null },
    { entry: entry(quantity), cardKey: "a", printing: "a1" },
    { entry: entry(quantity), cardKey: "a", printing: "a2" },
  ]);
  const LINES = PRINTINGS.slice(0, 2).flatMap((scryfallId) =>
    [null, 1, 2].flatMap((quantity) =>
      [null, 100].map((shopPriceCents) => ({ scryfallId, cardKey: "a", quantity, shopPriceCents })),
    ),
  );
  const at = (shop: string, lines: typeof LINES) =>
    lines.map((line) => ({ ...line, shop }) as unknown as CopiesAtShop);
  const pairs = <T>(items: T[]) => [
    ...items.map((item) => [item]),
    ...items.flatMap((one) => items.map((two) => [one, two])),
  ];

  it("gives each shop the cover it gets when it is the only shop", () => {
    const few = <T>(items: T[], every: number) =>
      full ? items : items.filter((_, k) => k % every === 0);
    const decks = few(pairs(NEEDS), 3);
    const stocks = few(pairs(LINES), 5);
    for (const mode of ["any", "exact"] as PrintingMode[])
      for (const deck of decks) {
        const needs = Object.freeze(deck.map((need) => Object.freeze(need)));
        const alone = stocks.map(
          (lines) => coverDeck(needs, at("s", lines), [{ slug: "s" }], mode).shops[0]!,
        );
        // Every shop after every other one, all in one deck check.
        const shops = stocks.map((_, k) => ({ slug: `s${k}` }));
        const copies = stocks.flatMap((lines, k) => at(`s${k}`, lines));
        for (const order of [shops, shops.toReversed()]) {
          const together = coverDeck(needs, copies, order, mode).shops;
          for (const { shop, ...cover } of together) {
            const { shop: _, ...own } = alone[Number(shop.slug.slice(1))]!;
            expect(cover).toEqual(own);
          }
        }
      }
  });
});

// nameWordAsMatched before #1167 made it faster, but for Σ, which it left as ς at a word's end.
const DROPPED = new Set(` !"$%&'()*,-./:;<>?@[\\]_\`{|}…«»¿¡®꞉、–—‘’“”\u0085\u200b\u2011`);
function nameWordBefore(value: string): string {
  const folded = [...value.normalize("NFC")]
    .map((character) =>
      /\p{L}/u.test(character)
        ? nameLettersAsRead(character)
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
        : character,
    )
    .join("")
    .replaceAll("Σ", "σ")
    .toLowerCase();
  const characters = [...folded];
  return characters
    .filter(
      (character, i) =>
        (!DROPPED.has(character) ||
          (character === ":" && (characters[i - 1] === ":" || characters[i + 1] === ":"))) &&
        !/\s/.test(character),
    )
    .join("");
}

describe("the faster matched name", () => {
  // Both versions fold one letter at a time and look past it only from a colon to its
  // neighbours, or where normalizing joins a mark to the letter before it.
  const CONTEXTS: ((character: string) => string)[] = [
    (c) => c,
    (c) => `:${c}`,
    (c) => `${c}:`,
    (c) => `:${c}:`,
    (c) => `::${c}`,
    (c) => `a${c}b`,
    (c) => `A${c}Σ`,
    (c) => `${c}\u0301`,
    (c) => `o${c}`,
    (c) => `${c}${c}`,
    (c) => ` ${c} `,
    (c) => `𝐀${c}:`,
    (c) => `Σ${c}`,
  ];

  it("is the one the slower code gave, for every character", { timeout: 600_000 }, () => {
    let differ = 0;
    for (let code = 0; code <= 0x10ffff; code++) {
      if (!full && code > 0x3000 && code % 64 !== 0) continue;
      const character = String.fromCodePoint(code);
      const contexts = full ? CONTEXTS : [CONTEXTS[code % CONTEXTS.length]!];
      for (const context of contexts) {
        const text = context(character);
        if (nameWordAsMatched(text) !== nameWordBefore(text)) differ++;
      }
    }
    expect(differ).toBe(0);
  });

  it("is the same for every short text of the awkward characters", { timeout: 600_000 }, () => {
    const awkward = [
      ":",
      " ",
      "a",
      "Σ",
      "İ",
      "ß",
      "Ĳ",
      "\u0301",
      "\u0327",
      "ﬁ",
      "𝐀",
      "'",
      "\u2011",
      "\ud800",
      "\udc00",
      "ŉ",
    ];
    const texts = (length: number): string[] =>
      length === 0 ? [""] : texts(length - 1).flatMap((text) => awkward.map((c) => text + c));
    for (const text of texts(full ? 5 : 3))
      if (nameWordAsMatched(text) !== nameWordBefore(text)) expect.fail(JSON.stringify(text));
  });
});
