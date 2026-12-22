import { answerHealth } from "@/lib/health/health-endpoint";
import { logged } from "@/lib/request-log";

/** Reports whether the database and search daemon are working. For monitoring. */
export const GET = logged("/api/health", () => answerHealth());
