// The parts of the daemon and of Postgres a proof of the daemon client doesn't exercise.
import { vi } from "vitest";
import type { Db } from "@/db/query";
import { DaemonConnection, MESSAGES, type Reply } from "@/db/search/daemon-connection";
import type { Meta } from "@/db/search/daemon-ops";
import { TABLES } from "../search-daemon-fixture";
import type { Plan, Reader, Request } from "./virtual-loop";

export const GENERATION = "ab".repeat(32);

const published = {
  revision: 1n,
  publishedRevision: 1n,
  fullRevision: 1n,
  generation: GENERATION as string | null,
};
export type Publication = typeof published;

/** Postgres with one publication row and no cards. `read` can hold a read up or fail it. */
export function standInDatabase(read: () => Promise<Publication> = async () => published): Db {
  const tx = {
    execute: async () => [],
    select: () => ({ from: async () => [await read()] }),
  };
  const db = { transaction: (work: (session: unknown) => unknown) => work(tx) };
  return db as unknown as Db;
}

export const BODIES = {
  meta: {
    ok: true,
    messages: MESSAGES,
    generation: GENERATION,
    meta: { ...TABLES, generation: GENERATION },
  },
  stats: { ok: true, messages: MESSAGES, generation: GENERATION },
  search: {
    ok: true,
    messages: MESSAGES,
    total: 0,
    leftOut: 0,
    rows: [],
    images: [],
    areaShops: [],
    dym: null,
  },
  suggest: {
    ok: true,
    messages: MESSAGES,
    syntax: false,
    names: [],
    confident: false,
    readKeys: [],
  },
  regex_check: { ok: true, messages: MESSAGES, problems: [null] },
  tags: { ok: true, messages: MESSAGES, counts: [[1, 1]] },
  distances: { ok: true, messages: MESSAGES, metres: [] },
} as const;

export const REFUSALS = {
  busy: { ok: false, busy: true, error: "busy" },
  stale: { ok: false, error: "stale generation" },
  "timed out": { ok: false, timedOut: true, error: "timed out" },
} as const;

export function standInReader(answer: (request: Request) => Plan | undefined, up = true): Reader {
  return { up, answer, received: [] };
}

export const answered = (op: string, after = 0): Plan => ({
  after,
  body: BODIES[op as keyof typeof BODIES],
});

/** Answers every request from memory and keeps what was asked, until the mocks are restored. */
export function recordRequests(
  tables: Partial<Meta> = {},
  replies: Partial<Record<keyof typeof BODIES, object>> = {},
) {
  const asked: Request[] = [];
  const meta = { ...TABLES, ...tables, generation: GENERATION };
  vi.stubEnv("LCB_SEARCH_SOCKET", "@recorded");
  vi.spyOn(DaemonConnection.prototype, "call").mockImplementation(async (body) => {
    const request = body as Request;
    asked.push(request);
    const counted = (request.keys ?? request.patterns ?? []) as unknown[];
    const lists = { problems: counted.map(() => null), counts: counted.map(() => [1, 1]) };
    const op = request.op as keyof typeof BODIES;
    const metres = meta.shops.slug.map(() => 0);
    const reply = op === "meta" ? { meta } : { ...BODIES[op], ...lists, metres, ...replies[op] };
    return { ...reply, id: 0, ok: true, messages: MESSAGES, generation: GENERATION } as Reply;
  });
  return asked;
}
