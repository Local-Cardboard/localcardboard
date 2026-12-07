import { z } from "zod";

const databaseUrl = z
  .string({ error: "DATABASE_URL is missing" })
  .min(1, "DATABASE_URL is missing")
  .refine((value) => /^postgres(ql)?:\/\//.test(value), {
    error: "DATABASE_URL must start with postgres:// or postgresql://",
  });

export function getDatabaseUrl(env: Record<string, string | undefined> = process.env): string {
  const result = databaseUrl.safeParse(env.DATABASE_URL);
  if (!result.success) {
    throw new Error(result.error.issues.map((issue) => issue.message).join("; "));
  }
  return result.data;
}

const DEFAULT_POOL_MAX = 10;

// How many connections the app's main pool may open. Unset, it opens up to 10.
export function getDatabasePoolMax(env: Record<string, string | undefined> = process.env): number {
  const value = env.DATABASE_POOL_MAX;
  if (value === undefined) return DEFAULT_POOL_MAX;
  const max = Number(value);
  if (!/^\d+$/.test(value) || max < 1 || max > 50) {
    throw new Error("DATABASE_POOL_MAX must be a whole number from 1 to 50");
  }
  return max;
}

const SEARCH_FALLBACKS = ["postgres", "off"] as const;

export interface SearchDaemonSettings {
  socket: string;
  fallback: (typeof SEARCH_FALLBACKS)[number];
}

// Where the search daemon answers searches and suggestions (decision 159): a socket
// file's path, or @name for a Linux abstract socket. Unset or empty, Postgres answers
// them all. When the daemon can't answer, Postgres does, unless LCB_SEARCH_FALLBACK is
// off: then the failure is thrown, so a test or benchmark never times Postgres unawares.
export function getSearchDaemon(
  env: Record<string, string | undefined> = process.env,
): SearchDaemonSettings | undefined {
  const socket = env.LCB_SEARCH_SOCKET;
  if (!socket) return undefined;
  const fallback = SEARCH_FALLBACKS.find(
    (name) => name === (env.LCB_SEARCH_FALLBACK || "postgres"),
  );
  if (!fallback) throw new Error("LCB_SEARCH_FALLBACK must be postgres or off");
  return { socket, fallback };
}
