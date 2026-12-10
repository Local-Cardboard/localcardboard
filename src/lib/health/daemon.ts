import { daemonAnswers } from "@/db/search/daemon-client";
import { HEALTH_LIMIT_MS, type HealthCheck } from "./index";

// The daemon is ok when it answers a stats call, and unused when no socket is set.
export function daemonCheck(): HealthCheck {
  return {
    name: "daemon",
    readsPostgres: false,
    async run() {
      const answers = await daemonAnswers(HEALTH_LIMIT_MS);
      if (answers === undefined) return [{ name: "daemon", status: "unused" }];
      return [{ name: "daemon", status: answers ? "ok" : "failed" }];
    },
  };
}
