import { getDb } from "@/db/client";
import type { Db } from "@/db/query";
import { daemonGeneration, publishedGeneration } from "@/db/search/daemon-client";
import { getSearchDaemon } from "@/lib/env";
import { HEALTH_LIMIT_MS, type HealthCheck } from "./index";

export function daemonCheck(
  db: () => Db = () => getDb("health"),
  name: "daemon" | "standby" = "daemon",
): HealthCheck {
  return {
    name,
    unusedWhenPostgresDown: false,
    async run(setPendingStatus) {
      const deadline = performance.now() + HEALTH_LIMIT_MS;
      if (name === "standby" && !process.env.LCB_SEARCH_STANDBY_SOCKET) return [];
      const settings = getSearchDaemon();
      const socket = name === "daemon" ? settings?.socket : settings?.standby;
      if (!socket) return name === "daemon" ? [{ name, status: "unused" }] : [];
      const live = await daemonGeneration(socket, HEALTH_LIMIT_MS);
      setPendingStatus("stale");
      const published = await publishedGeneration(db(), deadline);
      return [{ name, status: live === published ? "ok" : "stale" }];
    },
  };
}
