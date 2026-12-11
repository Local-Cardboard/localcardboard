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

// The main pool serves only light reads: the shop link, its click and /api/shops. On the
// rehearsal box it never held more than 3 at once (decision 164).
const DEFAULT_POOL_MAX = 3;

// How many connections the app's main pool may open. Unset, it opens up to 3.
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
