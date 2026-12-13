import { causeWithCode } from "@/db/query";
import { DaemonUnavailable } from "@/db/search/daemon-client";
import { InvalidSetting } from "@/lib/env";
import type { Answer } from "@/lib/request-log";

// Search and suggestions answer 503 when no search path can answer. `answer` may throw
// before it returns a promise, as getDb does without DATABASE_URL.
export async function answerOrRefuse(answer: () => Promise<Answer>): Promise<Answer> {
  try {
    return await answer();
  } catch (error) {
    if (error instanceof DaemonUnavailable) return refusal("search daemon unavailable");
    const reason = error instanceof InvalidSetting ? error.message : unreachable(error);
    if (reason === undefined) throw error;
    console.error(`search unavailable: ${reason}`);
    return refusal("search unavailable");
  }
}

function refusal(error: string): Answer {
  return {
    response: Response.json({ error }, { status: 503, headers: { "Cache-Control": "no-store" } }),
    late: false,
  };
}

// Why no connection to Postgres opens: no such database, no socket at that path, or nothing
// listening there. The driver's message names the database or the address, so keep the code.
function unreachable(error: unknown): string | undefined {
  if (causeWithCode(error, "3D000")) return "Postgres can't be reached (3D000)";
  for (const code of ["ENOENT", "ECONNREFUSED"]) {
    const cause = causeWithCode(error, code);
    if (cause && "syscall" in cause && cause.syscall === "connect") {
      return `Postgres can't be reached (${code})`;
    }
  }
  return undefined;
}
