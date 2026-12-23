import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { vi } from "vitest";
import type { Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import { turns } from "./every-order";
import { endReads, LINK } from "./pr1167-submissions-posts";

// A deck check on a clock of its own: how long each of its waits takes is told, not measured.

const LINE = Symbol.for("localcardboard.deckRequests");
const globals = globalThis as unknown as Record<symbol, unknown>;
const dialect = new PgDialect();

// A line served less often than every 200 ms counts as stalled.
const TURN_MS = 190;

export const fakeClock = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

export const resetDeckLine = () => void delete globals[LINE];

// Gives the site a new line and returns `queue`, which puts the next post `ms` from its place.
function deckLine() {
  const line = new RequestLine(44, 200);
  globals[LINE] = { line, byClient: new Map() };
  const never = new AbortController().signal;
  // Fills the line. The returned function serves it until the post after them has its place.
  return (ms: number) => {
    const ahead = Math.ceil(ms / TURN_MS);
    while (line.take(4));
    for (let k = 1; k < ahead; k++) void line.wait(never, performance.now() + 1e6);
    return async () => {
      for (let k = 0; k < ahead; k++) {
        await vi.advanceTimersByTimeAsync(ms / ahead);
        line.release(4);
        await turns(1);
      }
    };
  };
}

export interface Waits {
  // In line before the body is read, and after it if the upload cost the place.
  first: number;
  upload: number;
  second?: number;
  // How long Postgres takes to save the ID. No ID without it.
  claim?: number;
  // How long Moxfield takes over a link. A list without it.
  moxfield?: number;
}

/**
 * Sends one deck through the real answerDeck and returns the time limit its stock read got, or
 * undefined if none started. Needs `fakeClock`, and `holdMoxfield` for a link.
 */
export async function timeLeft({
  first,
  upload,
  second = 0,
  claim,
  moxfield,
}: Waits): Promise<number | undefined> {
  vi.clearAllTimers();
  resetDeckSubmissions();
  resetMoxfieldGate();
  const queue = deckLine();
  const limits: number[] = [];
  const execute = (query: SQL) => {
    const { params } = dialect.sqlToQuery(query);
    limits.push(params.find((param) => typeof param === "number")!);
    return new Promise(() => {});
  };
  const transaction = (work: (tx: Db) => Promise<unknown>) => work({ execute } as unknown as Db);
  const deck = { transaction } as unknown as Db;
  let saved: (() => void) | undefined;
  const claims = {
    transaction: () => new Promise((resolve) => (saved = () => resolve([1]))),
  } as unknown as Db;
  const where = () => Promise.resolve();
  const links = {
    transaction: () => Promise.resolve({ ok: true, lease: "lease" }),
    update: () => ({ set: () => ({ where }) }),
  } as unknown as Db;
  const pools = { deck, claims, moxfield: links };
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const id = "11111111-1111-4111-8111-111111111111";
  const request = new Request("http://127.0.0.1/api/deck", {
    method: "POST",
    body: new ReadableStream<Uint8Array>({ start: (upload) => void (body = upload) }),
    headers: claim === undefined ? {} : { "Deck-Submission-ID": id },
    duplex: "half",
  } as RequestInit);

  const before = first > 0 ? queue(first) : undefined;
  void answerDeck((pool) => pools[pool], request);
  await turns(1);
  await before?.();
  await turns();
  await vi.advanceTimersByTimeAsync(upload);
  const save = async () => {
    if (claim === undefined) return;
    await vi.advanceTimersByTimeAsync(claim);
    // Nothing was asked of Postgres if the line refused the deck.
    saved?.();
    await turns();
  };
  const placeAfter = async (goOn: () => void) => {
    const after = second > 0 ? queue(second) : undefined;
    goOn();
    await turns();
    await after?.();
    await turns();
  };
  const come = () => {
    body.enqueue(Buffer.from(moxfield === undefined ? '{"list":"1 Shock"}' : LINK));
    body.close();
  };
  if (moxfield === undefined) {
    await placeAfter(come);
    await save();
  } else {
    come();
    await turns();
    await save();
    await vi.advanceTimersByTimeAsync(moxfield);
    await placeAfter(() => endReads("deck"));
  }
  if (limits.length > 1) throw new Error("two stock reads started");
  return limits[0];
}
