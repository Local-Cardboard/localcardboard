import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { readsBefore, type Db } from "@/db/query";
import { HEALTH_LIMIT_MS, type HealthCheck } from "./index";

// Postgres is ok when one read answers. An unset DATABASE_URL makes the pool throw,
// and the runner counts that as failed too.
export function postgresCheck(db: () => Db = () => getDb("health")): HealthCheck {
  return {
    name: "postgres",
    unusedWhenPostgresDown: false,
    async run() {
      const read = readsBefore(db(), performance.now() + HEALTH_LIMIT_MS);
      await read((tx) => tx.execute(sql`SELECT 1`));
      return [{ name: "postgres", status: "ok" }];
    },
  };
}
