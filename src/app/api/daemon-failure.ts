import { causeWithCode } from "@/db/query";
import { DaemonUnavailable } from "@/db/search/daemon-client";
import { InvalidSetting } from "@/lib/env";
import type { Answer } from "@/lib/request-log";

export async function answerOrRefuse(answer: () => Promise<Answer>): Promise<Answer> {
  try {
    return await answer();
  } catch (error) {
    if (error instanceof DaemonUnavailable) return refusal("search daemon unavailable");
    const reason = error instanceof InvalidSetting ? error.message : connectionFailure(error);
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

// The driver's message can name the database or its address. Log only the code.
function connectionFailure(error: unknown): string | undefined {
  if (causeWithCode(error, "3D000")) return "Postgres can't be reached (3D000)";
  for (const code of ["ENOENT", "ECONNREFUSED"]) {
    const cause = causeWithCode(error, code);
    if (cause && "syscall" in cause && cause.syscall === "connect") {
      return `Postgres can't be reached (${code})`;
    }
  }
  return undefined;
}
