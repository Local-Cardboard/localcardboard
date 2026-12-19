import { answerHealth } from "@/lib/health/health-endpoint";
import { logged } from "@/lib/request-log";

export const GET = logged("/api/health", () => answerHealth());
