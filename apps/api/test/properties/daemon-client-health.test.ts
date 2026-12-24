import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { searchWithTimeLimit, TIME_LIMIT_MS } from "@/db/search/engine";
import { daemonCheck } from "@/lib/health/daemon";
import { createHealth, healthStatus } from "@/lib/health/index";
import { postgresCheck } from "@/lib/health/postgres";
import { TABLES } from "../search-daemon-fixture";
import {
  finish,
  OTHER,
  publicationDb,
  publicationOf,
  PUBLISHED,
  repliesOf,
  scriptReaders,
  type Move,
} from "./daemon-client-readers";

const PRIMARY = "@primary";
const STANDBY = "@standby";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  closeSearchDaemons();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const POSTGRES = {
  up: publicationDb(() => publicationOf(PUBLISHED)),
  "up, with an import to publish": publicationDb(() => ({
    ...publicationOf(PUBLISHED),
    revision: 8n,
    fullRevision: 8n,
  })),
  "up, with nothing published": publicationDb(() => undefined),
  // Down for every read, the health check's own too.
  down: { transaction: () => Promise.reject(new Error("down")) } as unknown as ReturnType<
    typeof publicationDb
  >,
};

const { images: _images, ...withoutImages } = repliesOf(PUBLISHED).search!;
const { arrived: _arrived, ...withoutArrivals } = TABLES.shops;
const tables = (meta: object) => ({ meta: { ok: true, generation: PUBLISHED, meta } });
const refused = (error: string) => ({ ok: false, error });

// What a daemon sends for each request, if not the reply of a daemon in order.
const DAEMONS: Record<string, Record<string, object | "silent" | "gone">> = {
  "in order": {},
  "on another generation": repliesOf(OTHER),
  gone: { stats: "gone", meta: "gone", search: "gone" },
  silent: { stats: "silent", meta: "silent", search: "silent" },
  "silent after its heartbeat": { meta: "silent", search: "silent" },
  "with a malformed generation": repliesOf("ABAB"),
  "refusing its tables": { meta: refused("no tables") },
  "with another snapshot's tables": tables({ ...TABLES, generation: OTHER }),
  "with tables of an older version": tables({ ...TABLES, shops: withoutArrivals }),
  "refusing the search": { search: refused("unknown op") },
  "reloading as it is asked": { search: refused("stale generation") },
  "with pages of an older version": { search: withoutImages },
  "from another release": Object.fromEntries(
    Object.entries(repliesOf(PUBLISHED)).map(([op, reply]) => [op, { ...reply, messages: 0 }]),
  ),
};
type DaemonState = keyof typeof DAEMONS;

const FALLBACKS = [undefined, "postgres", "off", "of", "OFF", " postgres"];

function set(name: string, value: string | undefined) {
  if (process.env[name] !== value) vi.stubEnv(name, value);
}

describe("the health answer", () => {
  it("names the path a search would take, for every state of Postgres and the daemons and every setting (#966, #975, #1162)", async () => {
    const replies = repliesOf(PUBLISHED);
    const states: Record<string, DaemonState | undefined> = {};
    scriptReaders(({ address, op }): Move => {
      const reply = DAEMONS[states[address]!]![op] ?? replies[op]!;
      if (reply === "silent") return "silent";
      if (reply === "gone") return { afterMs: 0, error: "gone" };
      return { afterMs: 0, reply: reply as Record<string, unknown> };
    });

    const names = Object.keys(DAEMONS);
    // One check reads either daemon, so a few states of the second are enough.
    const standbys = ["in order", "on another generation", "gone", "silent after its heartbeat"];
    const pairs = [
      [undefined, undefined],
      ...names.flatMap((primary) => [undefined, ...standbys].map((standby) => [primary, standby])),
    ];
    const seen = new Set<string>();
    for (const [primary, standby] of pairs) {
      states[PRIMARY] = primary;
      states[STANDBY] = standby;
      set("LCB_SEARCH_SOCKET", primary && PRIMARY);
      set("LCB_SEARCH_STANDBY_SOCKET", standby && STANDBY);
      for (const [postgres, db] of Object.entries(POSTGRES)) {
        for (const fallback of FALLBACKS) {
          set("LCB_SEARCH_FALLBACK", fallback);
          const answer = searchWithTimeLimit(db, { text: "sol ring" }, TIME_LIMIT_MS, () =>
            // The search itself needs Postgres next.
            postgres === "down" ? "unavailable" : "postgres",
          );
          const path = await finish(answer).then(
            (found) => (typeof found === "string" ? found : found.ok ? "daemon" : "refused"),
            () => "unavailable",
          );
          closeSearchDaemons();
          vi.clearAllTimers();

          const health = createHealth({
            checks: [
              postgresCheck(() => db),
              daemonCheck(() => db),
              daemonCheck(() => db, "standby"),
            ],
            wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          });
          const { report } = await finish(health());
          closeSearchDaemons();
          vi.clearAllTimers();

          const state = { postgres, primary, standby, fallback };
          const status = (name: string) =>
            report.checks.find((entry) => entry.name === name)?.status;
          expect({ state, searches: report.searches }).toEqual({ state, searches: path });
          expect({ state, code: healthStatus(report) }).toEqual({
            state,
            code: postgres === "down" ? 503 : 200,
          });
          const readable = !fallback || fallback === "postgres" || fallback === "off";
          const expected = (each: DaemonState | undefined, unset: string | undefined) => {
            if (!each) return unset;
            if (!readable) return "failed";
            if (["gone", "silent", "with a malformed generation"].includes(each)) return "failed";
            if (postgres !== "up" || each === "on another generation") return "stale";
            return each === "in order" ? "ok" : "failed";
          };
          expect({ state, daemon: status("daemon"), standby: status("standby") }).toEqual({
            state,
            daemon: expected(primary, "unused"),
            standby: expected(standby, undefined),
          });
          expect({ state, ok: report.ok }).toEqual({
            state,
            ok: report.checks.every((entry) => entry.status === "ok" || entry.status === "unused"),
          });
          seen.add(path);
        }
      }
    }
    expect([...seen].sort()).toEqual(["daemon", "postgres", "unavailable"]);
  });
});
