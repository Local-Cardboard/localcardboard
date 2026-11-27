import { DrizzleQueryError } from "drizzle-orm";

export function errorMessage(error: unknown): string {
  if (error instanceof DrizzleQueryError && error.cause) {
    // Drizzle's message is the failed SQL. Postgres's reason is in the driver's error,
    // which also holds the query's parameters, so only its message and code are read.
    const { message, code } = error.cause as { message: string; code?: unknown };
    const reason = typeof code === "string" ? `${message} (code ${code})` : message;
    return `${reason}\n${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}
