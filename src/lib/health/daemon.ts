import { getDb } from "@/db/client";
import type { Db } from "@/db/query";
import { daemonGeneration, publishedGeneration } from "@/db/search/daemon-client";
import { HEALTH_LIMIT_MS, type HealthCheck } from "./index";

export function daemonCheck(db: () => Db = () => getDb("health")): HealthCheck {
  return {
    name: "daemon",
    unusedWhenPostgresDown: false,
    async run(setPendingStatus) {
      const deadline = performance.now() + HEALTH_LIMIT_MS;
      const live = await daemonGeneration(HEALTH_LIMIT_MS);
      if (!live) return [{ name: "daemon", status: "unused" }];
      setPendingStatus("stale");
      const published = await publishedGeneration(db(), deadline);
      return [{ name: "daemon", status: live === published ? "ok" : "stale" }];
    },
  };
}
