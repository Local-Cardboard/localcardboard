import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { vi } from "vitest";
import type { Db } from "@/db/query";
import type { LoopbackEndpoint } from "@/lib/http-client/moxfield";
import { moxfieldDeck } from "../moxfield-stand-in";
import { selfSigned } from "../self-signed";

// Runs deck checks on a clock the test moves. Hours pass in milliseconds, and nothing
// depends on how busy this machine is.

/** Vitest's 5 s would cut off a failing law while its input shrinks. A passing one takes 1 s. */
export const TIME_TO_SHRINK = 60_000;

export function stopClock(): void {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
}

export const now = () => performance.now();
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Queries to a real Postgres and requests to the Moxfield stand-in that are on their way.
// The clock stands still for them.
let onTheWay = 0;
export async function query<T>(work: Promise<T>): Promise<T> {
  onTheWay++;
  try {
    return await work;
  } finally {
    onTheWay--;
  }
}

/** Lets everything that can happen at this moment happen. */
export async function settled(): Promise<void> {
  do {
    await new Promise((resolve) => setImmediate(resolve));
  } while (onTheWay > 0);
}

/** Moves the clock from timer to timer until it shows `until`. */
export async function runClock(until: number): Promise<void> {
  let done = false;
  setTimeout(() => (done = true), until - now());
  await settled();
  while (!done) {
    vi.advanceTimersToNextTimer();
    await settled();
  }
}

const dialect = new PgDialect();
export function statement(query: SQL): { text: string; params: unknown[] } {
  const { sql: text, params } = dialect.sqlToQuery(query);
  return { text, params };
}

type Transaction = Parameters<Db["transaction"]>[0];

/** The time limit a read gives Postgres, taken from its first statement. */
export function timeLimitOf(read: Transaction): Promise<number> {
  return new Promise((resolve, reject) => {
    const tx = {
      execute(query: SQL) {
        resolve(Number(statement(query).params[0]));
        // The read stops here. The stand-in answers in its place.
        return new Promise(() => {});
      },
    };
    read(tx as unknown as Parameters<Transaction>[0]).catch(reject);
  });
}

/** Each statement a transaction would run, run against nothing. */
export async function statementsOf(work: Transaction) {
  const statements: ReturnType<typeof statement>[] = [];
  const tx = {
    async execute(query: SQL) {
      statements.push(statement(query));
      return [];
    },
  };
  await work(tx as unknown as Parameters<Transaction>[0]);
  return statements;
}

/** What the deck check reads when it finds none of the list's one card, nor any shop. */
export const NOTHING_FOUND = [
  {
    cards: JSON.stringify([
      {
        place: 0,
        card_key: null,
        printing_id: null,
        by_id: null,
        by_digital: null,
        shown_name: null,
        by_number: null,
        by_name: null,
        by_flavor_name: null,
        by_rebalanced_name: null,
      },
    ]),
    stock: "[]",
    shops: "[]",
    arrivals: "[]",
  },
];

/** How long a stand-in for Postgres takes to answer a deck check, or how else it ends. */
export type Takes = number | "fails" | "hangs";

/** Answers a deck check in Postgres's place. One that hangs is canceled at its time limit. */
export async function answerRead(read: Transaction, takes: Takes): Promise<typeof NOTHING_FOUND> {
  const limitMs = await timeLimitOf(read);
  if (takes === "fails") throw new Error("the stock is broken");
  if (takes !== "hangs" && takes < limitMs) {
    await sleep(takes);
    return NOTHING_FOUND;
  }
  await sleep(limitMs);
  throw Object.assign(new Error("canceling statement"), { code: "57014" });
}

export interface MoxfieldOnClock {
  endpoint: LoopbackEndpoint;
  // Lets every request go at once: no other process has asked Moxfield for anything.
  db: Db;
  // How long each deck takes, below the 5 s a request may take.
  takes: number;
  onAsked(deck: string): void;
  close(): Promise<void>;
}

/** A loopback server in Moxfield's place. Each of its decks holds one Shock. */
export async function startMoxfieldOnClock(): Promise<MoxfieldOnClock> {
  const { key, cert } = selfSigned("moxfield stand-in", ["*.moxfield.com"]);
  const deck = moxfieldDeck([
    { quantity: 1, name: "Shock", scryfallId: "00000000-0000-4000-8000-000000000001" },
  ]);
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const publicId = request.url!.split("/").at(-1)!;
    moxfield.onAsked(publicId);
    onTheWay--;
    await sleep(moxfield.takes);
    onTheWay++;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ...deck, publicId }));
  };
  const server = createServer({ key, cert }, (...call) => void answer(...call));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const db = {
    // The gate claims a slot, sends its request, then reports how the slot ended.
    async transaction() {
      onTheWay++;
      return { ok: true, lease: "the only one" };
    },
    update: () => ({
      set: () => ({
        async where() {
          onTheWay--;
        },
      }),
    }),
  } as unknown as Db;
  const moxfield: MoxfieldOnClock = {
    endpoint: { addresses: ["127.0.0.1"], port, ca: cert },
    db,
    takes: 0,
    onAsked: () => {},
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
  return moxfield;
}
