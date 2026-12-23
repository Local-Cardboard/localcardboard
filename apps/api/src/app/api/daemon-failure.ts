import { causeWithCode } from "@/db/query";
import { DaemonUnavailable, daemonWarningDue } from "@/db/search/daemon-client";
import { InvalidSetting } from "@/lib/env";
import { refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";

/**
 * Runs a request handler and turns a lost database or search daemon into an `unavailable`
 * refusal. Other errors are thrown.
 */
export async function answerOrRefuse(
  answer: () => Promise<Answer>,
  what = "Search is unavailable",
): Promise<Answer> {
  try {
    return await answer();
  } catch (error) {
    const reason = error instanceof InvalidSetting ? error.message : connectionFailure(error);
    if (error instanceof DaemonUnavailable) {
      if (reason !== undefined) console.error(`${what}: ${reason}`);
      else if (daemonWarningDue()) console.error(`${what}: ${error.message} (said once a minute)`);
      return unavailable("The search daemon is unavailable");
    }
    if (reason === undefined) throw error;
    console.error(`${what}: ${reason}`);
    return unavailable(what);
  }
}

const unavailable = (what: string) =>
  refuse({ refusal: "unavailable", message: `${what} right now. Try again later.` });

// The driver's message can name the database or its address. Log only the code.
function connectionFailure(error: unknown): string | undefined {
  // Postgres refused a new connection: the database doesn't exist, the server is starting,
  // stopping or recovering from a crash, or other programs hold every connection. With
  // CONNECT_TIMEOUT it didn't answer the new connection at all.
  for (const code of ["3D000", "57P03", "53300", "CONNECT_TIMEOUT"]) {
    if (causeWithCode(error, code)) return `Postgres can't be reached (${code})`;
  }
  for (const code of ["ENOENT", "ECONNREFUSED"]) {
    const cause = causeWithCode(error, code);
    // For a host with two addresses, such as localhost, Node wraps one error for each.
    const tried: unknown[] = cause instanceof AggregateError ? cause.errors : [cause];
    if (
      tried.some((each) => each instanceof Error && "syscall" in each && each.syscall === "connect")
    ) {
      return `Postgres can't be reached (${code})`;
    }
  }
  return undefined;
}
