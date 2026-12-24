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

// The driver had no answer in time, lost or closed a connection, or couldn't get one with TLS.
const NO_POSTGRES = [
  ...["CONNECT_TIMEOUT", "QUERY_TIMEOUT", "SSL_NOT_SUPPORTED"],
  ...["CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECTION_DESTROYED"],
];
// An open socket broke. The search daemon's can break the same way.
const BROKEN_SOCKET = ["ECONNRESET", "EPIPE"];

// The driver's message can name the database or its address. Log only the code.
function connectionFailure(error: unknown): string | undefined {
  if (causeWithCode(error, "ERR_SOCKET_BAD_PORT")) {
    return "DATABASE_URL or PGPORT must give a port from 1 to 65535";
  }
  const codes =
    error instanceof DaemonUnavailable ? NO_POSTGRES : [...NO_POSTGRES, ...BROKEN_SOCKET];
  const code =
    endedSession(error) ?? codes.find((each) => causeWithCode(error, each)) ?? failedConnect(error);
  return code && `Postgres can't be reached (${code})`;
}

// Postgres's code for refusing a new connection or ending an open one: the database doesn't
// exist, the login is wrong, the server is stopping or starting, or other programs hold every
// connection. It calls each of these fatal, and a failed statement only an error.
function endedSession(error: unknown): string | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code, severity } = cause as { code?: unknown; severity?: unknown };
    if ((severity === "FATAL" || severity === "PANIC") && typeof code === "string") return code;
  }
  return undefined;
}

// Node's code for a connection it couldn't open. A file can fail with the same code, so this
// goes by the call that failed. DaemonConnection leaves the code out of its own errors.
function failedConnect(error: unknown): string | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    // For a host with several addresses, such as localhost, Node wraps one error for each.
    const tried: unknown[] = cause instanceof AggregateError ? cause.errors : [cause];
    for (const each of tried) {
      if (!(each instanceof Error)) continue;
      const { code, syscall } = each as NodeJS.ErrnoException;
      const connecting = syscall === "connect" || syscall === "getaddrinfo";
      if (connecting && typeof code === "string") return code;
    }
  }
  return undefined;
}
