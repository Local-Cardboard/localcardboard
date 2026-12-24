import { vi } from "vitest";
import type { Db } from "@/db/query";
import { DaemonConnection, MESSAGES, type Reply } from "@/db/search/daemon-connection";
import { TABLES } from "../search-daemon-fixture";

export const PUBLISHED = "ab".repeat(32);
export const OTHER = "cd".repeat(32);

export interface Sent {
  at: number;
  address: string;
  op: string;
  body: Record<string, unknown>;
}

// What a scripted reader does with a request: a reply or a broken connection after some
// time, or nothing at all.
export type Move =
  | { afterMs: number; reply: Record<string, unknown> }
  | { afterMs: number; error: string }
  | "silent";

const NO_NAMES = { syntax: false, names: [], confident: false, readKeys: [] };
const EMPTY_PAGE = { areaShops: [], rows: [], images: [], total: 0, leftOut: 0 };

/** The replies of a daemon that serves an empty snapshot of `generation`. */
export function repliesOf(generation: string): Record<string, Record<string, unknown>> {
  return {
    stats: { ok: true, generation },
    meta: { ok: true, generation, meta: { ...TABLES, generation } },
    search: { ok: true, ...EMPTY_PAGE },
    suggest: { ok: true, ...NO_NAMES },
  };
}

/**
 * Replaces every connection to a search daemon by a script on Vitest's clock, so a test of
 * waits needs no real time. It keeps the one promise of DaemonConnection.call the client
 * relies on: a call ends by its reply, its broken connection or its wait, whichever is first.
 */
export function scriptReaders(move: (sent: Sent) => Move): Sent[] {
  const sent: Sent[] = [];
  vi.spyOn(DaemonConnection.prototype, "call").mockImplementation(function (
    this: DaemonConnection,
    body: Record<string, unknown>,
    waitMs: number,
  ) {
    const { address } = this as unknown as { address: string };
    const asked = { at: performance.now(), address, op: String(body.op), body };
    sent.push(asked);
    const next = move(asked);
    return new Promise<Reply>((resolve, reject) => {
      const late = setTimeout(
        () => reject(new Error(`the search daemon didn't answer in ${Math.round(waitMs)} ms`)),
        waitMs,
      );
      if (next === "silent") return;
      setTimeout(() => {
        clearTimeout(late);
        if ("error" in next) reject(new Error(next.error));
        else resolve({ id: sent.length, ok: true, messages: MESSAGES, ...next.reply });
      }, next.afterMs);
    });
  });
  return sent;
}

export interface Publication {
  revision: bigint;
  fullRevision: bigint;
  publishedRevision: bigint;
  generation: string | null;
}

export const publicationOf = (generation: string | null): Publication => ({
  revision: 7n,
  fullRevision: 7n,
  publishedRevision: 7n,
  generation,
});

/** A database that holds the search publication and nothing else. `read` may throw. */
export function publicationDb(
  read: () => Publication | undefined | Promise<Publication | undefined>,
): Db {
  const tx = {
    execute: async () => [],
    select: () => ({
      from: async () => {
        const row = await read();
        return row ? [row] : [];
      },
    }),
  };
  const db = { transaction: async (work: (tx: unknown) => Promise<unknown>) => work(tx) };
  return db as unknown as Db;
}

export const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Runs work to its end on Vitest's clock, and not past it: each timer's work gets a turn of
 * Node's event loop before the next timer.
 */
export async function finish<T>(work: Promise<T>): Promise<T> {
  let ended = false;
  const done = work.finally(() => (ended = true));
  done.catch(() => {});
  for (await turn(); !ended; await turn()) await vi.advanceTimersToNextTimerAsync();
  return done;
}
