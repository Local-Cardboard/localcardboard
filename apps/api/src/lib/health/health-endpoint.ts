import type { Answer } from "@/lib/request-log";
import { daemonCheck } from "./daemon";
import { createHealth, healthStatus, type HealthAnswer } from "./index";
import { placesCheck } from "./places";
import { postgresCheck } from "./postgres";

const siteHealth = createHealth({
  checks: [postgresCheck(), daemonCheck(), daemonCheck(undefined, "standby"), placesCheck()],
});

// The answer is worked out on the site's side, so no proxy or browser may keep it.
export async function answerHealth(
  health: () => Promise<HealthAnswer> = siteHealth,
): Promise<Answer> {
  const { report, late } = await health();
  const headers = { "Cache-Control": "no-store" };
  return { response: Response.json(report, { status: healthStatus(report), headers }), late };
}
