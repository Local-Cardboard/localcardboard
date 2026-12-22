import { getDb } from "@/db/client";
import type { Db } from "@/db/query";
import { daemonAt, publishedGeneration } from "@/db/search/daemon-client";
import { testSearch } from "@/db/search/daemon-search";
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
      const reader = daemonAt(socket);
      const live = await reader.generation(HEALTH_LIMIT_MS);
      setPendingStatus("stale");
      const published = await publishedGeneration(db(), deadline);
      if (live !== published) return [{ name, status: "stale" }];
      setPendingStatus("failed");
      await testSearch(reader, deadline, published);
      return [{ name, status: "ok" }];
    },
  };
}
