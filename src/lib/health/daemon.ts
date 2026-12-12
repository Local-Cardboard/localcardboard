import { getDb } from "@/db/client";
import type { Db } from "@/db/query";
import { daemonStatus } from "@/db/search/daemon-client";
import { HEALTH_LIMIT_MS, type HealthCheck } from "./index";

export function daemonCheck(db: () => Db = () => getDb("health")): HealthCheck {
  return {
    name: "daemon",
    // Even during a database outage, stats distinguishes a stopped daemon from a live one.
    readsPostgres: false,
    async run() {
      return [{ name: "daemon", status: await daemonStatus(db, HEALTH_LIMIT_MS) }];
    },
  };
}
