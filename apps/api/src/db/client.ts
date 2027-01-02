import { setTimeout as delay } from "node:timers/promises";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Options, type Sql } from "postgres";
import { getDatabaseIdleConnections, getDatabasePoolMax, getDatabaseUrl } from "@/lib/env";
import { forgetOfferPlans } from "./offer-plans";
import { markPoolSettings, type Db as PgDb } from "./query";

// Its end() waits for every query, so it takes no time limit.
interface PoolClient extends Sql {
  end: () => Promise<void>;
}
type Db = PostgresJsDatabase & { $client: PoolClient };

const IDLE_TIMEOUT_SECONDS = 20;
// Fail a read that can't get a new connection in this time, instead of waiting 30 s.
const CONNECT_TIMEOUT_SECONDS = 5;
// After two failed connections in a row the driver refuses every request until its next try,
// and its wait grows to 20 s. Cap it, so pages come back as soon as Postgres does.
const MAX_RECONNECT_WAIT_SECONDS = 0.25;
// Postgres's own time limits can't end a statement once Postgres stops answering. After this
// long the driver cancels it, and 5 s later closes the connection, so its pool can open
// another. It must outlast every read's own limit. Development tools run longer on "main".
const QUERY_TIMEOUT_SECONDS = 10;
const MAIN_QUERY_TIMEOUT_SECONDS = 30;
const CANCEL_TIMEOUT_SECONDS = 5;

// Give each heavy workload a small pool so it can't take the connections other
// requests need, especially shop links and clicks. Cards match card-endpoint's SLOTS (4),
// since each card read uses ~0.5-2 MiB of sort/CTE memory even for 881-printing cards.
const POOL_SIZES = {
  cards: 4,
  deck: 2,
  search: 2,
  // Long searches, such as those with a pattern, have connections of their own.
  longSearch: 2,
  // Suggest gets its own pool, so typing never waits behind slow searches.
  suggest: 2,
  // The health route runs one set of checks at a time. Its own pool keeps a busy site
  // from reading as down.
  health: 1,
  shops: 4,
  // A pause must reach other processes even when both deck connections are busy.
  moxfield: 1,
  // Searches and suggestions read which generation is published before each lookup. In its own
  // pool, that read never waits behind slow searches on Postgres. If one connection goes silent,
  // the other still serves every lookup but the one it caught.
  publication: 2,
  // Recording a deck submission waits for the disk. Its own connection keeps a stalled
  // disk from holding up searches, shop links and Moxfield pauses.
  claims: 1,
};

// On the site only the shop link and its click use "main".
export type PoolName = "main" | keyof typeof POOL_SIZES;

// Hard server-side statement_timeout ceiling (ms) per pool, matching each pool's maximum
// route time limit. Client-side AbortSignal still enforces tighter per-request deadlines and
// dropped-connection cancels, while Postgres stops runaway queries even if Node stalls.
const POOL_STATEMENT_TIMEOUT_MS: Record<PoolName, number> = {
  main: MAIN_QUERY_TIMEOUT_SECONDS * 1_000,
  cards: 1_000,
  deck: 5_000,
  search: 5_000,
  longSearch: 5_000,
  suggest: 200,
  health: 2_000,
  shops: 1_000,
  moxfield: 5_000,
  publication: 5_000,
  claims: 1_000,
};

// Pools whose readsBefore() calls are guaranteed to be single-statement reads when no
// isolationLevel or per-read setting override is requested. Excluded:
// - "main": ad-hoc callers and tools may run multi-statement reads with SET LOCAL;
//   single-statement callers such as /api/go opt in explicitly with { single: true }.
// - "moxfield": claimMoxfieldSlot() runs INSERT + SELECT FOR UPDATE + UPDATE atomically.
// - "claims": takeClaim() and sweepSubmissions() run write transactions.
const DIRECT_READ_POOLS: ReadonlySet<PoolName> = new Set([
  "cards",
  "deck",
  "search",
  "longSearch",
  "suggest",
  "health",
  "shops",
  "publication",
]);

const GENERIC_PLAN_POOLS: ReadonlySet<PoolName> = new Set(["cards", "deck", "suggest"]);

const pools = new Map<PoolName, Db>();

function openPool(name: PoolName): Db {
  const connection: Record<string, string> = {
    application_name: `localcardboard-${name}`,
    // Reads take milliseconds, and LLVM JIT compilation can take seconds. Setting it once at
    // connection startup lets single-statement reads avoid a per-read transaction and set_config.
    jit: "off",
    statement_timeout: String(POOL_STATEMENT_TIMEOUT_MS[name]),
    // Planning a card page, deck check or short name suggestion can take longer than running it.
    // Reuse prepared plans immediately instead of paying 5 custom plans per fresh connection.
    ...(GENERIC_PLAN_POOLS.has(name) && { plan_cache_mode: "force_generic_plan" }),
  };
  const queryTimeout = name === "main" ? MAIN_QUERY_TIMEOUT_SECONDS : QUERY_TIMEOUT_SECONDS;
  const url = withoutManagedSettings(getDatabaseUrl(), Object.keys(connection));
  const options: Options<Record<string, never>> = {
    max: name === "main" ? getDatabasePoolMax() : POOL_SIZES[name],
    // A batch of shop lists keeps Node busy formatting replies while shop links wait.
    max_pipeline: name === "shops" ? 1 : undefined,
    idle_timeout: getDatabaseIdleConnections() === "keep" ? null : IDLE_TIMEOUT_SECONDS,
    // Even with "keep", the driver's staggered max_lifetime limits session memory
    // growth and gives the cards connection a fresh set of offer plans.
    onclose: name === "cards" ? () => forgetOfferPlans(db) : undefined,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    query_timeout: queryTimeout,
    cancel_timeout: CANCEL_TIMEOUT_SECONDS,
    // Names each connection in pg_stat_activity, so an operator can see which pool holds it.
    connection,
  };
  const { client, renew } = renewable((onFailedTry) => {
    const backoff = (tries: number) => {
      onFailedTry?.();
      return Math.min(3 ** tries / 100, MAX_RECONNECT_WAIT_SECONDS);
    };
    return postgres(url, { ...options, backoff });
  }, queryTimeout + CANCEL_TIMEOUT_SECONDS);
  const db: Db = drizzle({ client });
  markPoolSettings(db, connection, DIRECT_READ_POOLS.has(name), renew);
  return db;
}

// A client that can replace all its connections. The driver's own close() waits, in the pool's
// place, for Postgres to answer, which it never does on a connection that has gone silent. So
// another client takes over once it has a connection, and the pool keeps what it has if Postgres
// accepts no new ones. The old client finishes what it was given, and after endSeconds, longer
// than any query may take, is cut off.
function renewable(open: (onFailedTry?: () => void) => Sql, endSeconds: number) {
  let current = open();
  let closed = false;
  const ending = new Set<Promise<void>>();
  const untilDone = (work: Promise<void>) => {
    const done = work.finally(() => ending.delete(done));
    ending.add(done);
  };
  const retire = async (old: Sql) => {
    // An ended client no longer tries to connect again for what still waits for a connection.
    while (old.stats.waiting > 0) await delay(20);
    await old.end({ timeout: endSeconds });
  };
  const end = async () => {
    closed = true;
    await Promise.all([current.end(), ...ending]);
  };
  return {
    // Every use goes to the current client, so nobody keeps an old one.
    client: new Proxy(current, {
      get: (_, key) => (key === "end" ? end : (Reflect.get(current, key) as unknown)),
      apply: (_, self, args) => Reflect.apply(current, self, args) as unknown,
    }) as PoolClient,
    // Whether another client took over.
    async renew(): Promise<boolean> {
      // With no connection left there is nothing to replace, and a new client would forget how
      // long the driver waits between tries.
      if (current.stats.connections === 0) return false;
      let next!: Sql;
      const connected = await new Promise<boolean>((resolve) => {
        next = open(() => resolve(false)); // The driver would keep trying for seconds.
        next.unsafe("SELECT 1").then(
          () => resolve(true),
          () => resolve(false),
        );
      });
      if (!connected || closed) {
        untilDone(next.end({ timeout: 0 }));
        return false;
      }
      drizzle({ client: next }); // Sets how the client reads and writes dates.
      untilDone(retire(current));
      current = next;
      return true;
    },
  };
}

// postgres.js lets the URL's query override the connection option, so an application_name or
// jit setting in DATABASE_URL would override the pool's startup parameters. Drop managed keys
// from the URL so the rest, such as a socket in ?host=, reaches postgres.js unchanged.
function withoutManagedSettings(url: string, managed: readonly string[]): string {
  const start = url.indexOf("?");
  if (start === -1) return url;
  const kept = url
    .slice(start + 1)
    .split("&")
    .filter((setting) => {
      const params = new URLSearchParams(setting);
      return !managed.some((key) => params.has(key));
    });
  return kept.length === 0 ? url.slice(0, start) : `${url.slice(0, start + 1)}${kept.join("&")}`;
}

export function getDb(name: PoolName = "main"): Db {
  let db = pools.get(name);
  if (!db) pools.set(name, (db = openPool(name)));
  return db;
}

// Runs a command's work on "main", then ends its connections so the process can exit.
export async function withDb<T>(work: (db: PgDb) => Promise<T>): Promise<T> {
  const db = getDb();
  try {
    return await work(db);
  } finally {
    await db.$client.end();
  }
}

// Where a lookup on this pool reads the published generation. Tests and tools bring their own.
export function publicationDb(db: PgDb): PgDb {
  const lookups = (["search", "longSearch", "suggest"] as const).some(
    (name) => db === pools.get(name),
  );
  return lookups ? getDb("publication") : db;
}

// Where a long search reads Postgres. Tests and tools bring their own.
export function longSearchDb(db: PgDb): PgDb {
  return db === pools.get("search") ? getDb("longSearch") : db;
}

// Ends every pool. The next getDb opens a new one.
export async function closeDbs(): Promise<void> {
  const open = [...pools.values()];
  pools.clear();
  await Promise.all(open.map((db) => db.$client.end()));
}
