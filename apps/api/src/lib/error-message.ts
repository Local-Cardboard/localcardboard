import { DrizzleQueryError } from "drizzle-orm";

export function errorMessage(error: unknown): string {
  if (error instanceof DrizzleQueryError && error.cause) {
    // Drizzle's message is the failed SQL. Postgres's reason is in the driver's error,
    // which also holds the query's parameters, so only its message and code are read.
    const { message, code } = error.cause as { message: string; code?: unknown };
    const reason = typeof code === "string" ? `${message} (code ${code})` : message;
    return `${reason}\n${error.message}`;
  }
  if (!(error instanceof Error)) return String(error);
  // Node's fetch says only "fetch failed" and keeps why in its cause, such as
  // "connect ECONNREFUSED 127.0.0.1:443".
  const reasons = [reasonOf(error)];
  for (let cause = error.cause; cause instanceof Error; cause = cause.cause) {
    reasons.push(reasonOf(cause));
  }
  return reasons.join(": ");
}

// A connection to a host with several addresses that fails at every one gives an
// AggregateError with no message of its own, holding each address's error. node:https
// gives it as the error, and fetch as its cause.
function reasonOf(error: Error): string {
  return error instanceof AggregateError
    ? error.errors.map((each: unknown) => errorMessage(each)).join("; ")
    : error.message;
}
