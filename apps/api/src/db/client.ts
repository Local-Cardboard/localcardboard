import { DrizzleQueryError } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Client } from "pg";
import postgres, { type Sql } from "postgres";
import { getDatabaseIdleConnections, getDatabasePoolMax, getDatabaseUrl } from "@/lib/env";
import { forgetOfferPlans } from "./offer-plans";
import type { Db as PgDb } from "./query";
import { copyRows, type ImportDb } from "./staging";

type Db = PostgresJsDatabase & { $client: Sql };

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

const pools = new Map<PoolName, Db>();

function openPool(name: PoolName): Db {
  const client = postgres(withoutApplicationName(getDatabaseUrl()), {
    max: name === "main" ? getDatabasePoolMax() : POOL_SIZES[name],
    // A batch of shop lists keeps Node busy formatting replies while shop links wait.
    max_pipeline: name === "shops" ? 1 : undefined,
    idle_timeout: getDatabaseIdleConnections() === "keep" ? null : IDLE_TIMEOUT_SECONDS,
    // Even with "keep", the driver's staggered max_lifetime limits session memory
    // growth and gives the cards connection a fresh set of offer plans.
    onclose: name === "cards" ? () => forgetOfferPlans(db) : undefined,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    query_timeout: name === "main" ? MAIN_QUERY_TIMEOUT_SECONDS : QUERY_TIMEOUT_SECONDS,
    backoff: (tries) => Math.min(3 ** tries / 100, MAX_RECONNECT_WAIT_SECONDS),
    // Names each connection in pg_stat_activity, so an operator can see which pool holds it.
    connection: { application_name: `localcardboard-${name}` },
  });
  const db: Db = drizzle({ client });
  return db;
}

// postgres.js lets the URL's query override the connection option, so an application_name
// in DATABASE_URL would give every pool the same name. Drop that one setting from the text,
// so the rest of the URL, such as a socket in ?host=, reaches postgres.js unchanged.
function withoutApplicationName(url: string): string {
  const start = url.indexOf("?");
  if (start === -1) return url;
  const kept = url
    .slice(start + 1)
    .split("&")
    .filter((setting) => !new URLSearchParams(setting).has("application_name"));
  return kept.length === 0 ? url.slice(0, start) : `${url.slice(0, start + 1)}${kept.join("&")}`;
}

export function getDb(name: PoolName = "main"): Db {
  let db = pools.get(name);
  if (!db) pools.set(name, (db = openPool(name)));
  return db;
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

export function connectForImport(): ImportDb {
  const connectionString = getDatabaseUrl();
  return {
    async withSession(work) {
      const client = new Client({ connectionString });
      // A disconnect between queries emits 'error', sometimes more than once.
      let disconnect: Error | undefined;
      client.on("error", (error) => {
        disconnect ??= error;
      });
      try {
        await client.connect();
        // Background import scans cross jit_above_cost; disable LLVM JIT defensively per session.
        await client.query("SET jit = off");
        return await work(drizzlePg({ client }), copyRows(client));
      } catch (error) {
        if (disconnect && error instanceof DrizzleQueryError) throw disconnect;
        throw error;
      } finally {
        await client.end();
      }
    },
  };
}
