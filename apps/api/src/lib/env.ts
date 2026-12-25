import { z } from "zod";

// A setting the site can't run with. The message names the setting and never holds its
// value, so a log may show it.
export class InvalidSetting extends Error {}

const databaseUrl = z
  .string({ error: "DATABASE_URL is missing" })
  .min(1, "DATABASE_URL is missing")
  .refine((value) => /^postgres(ql)?:\/\//.test(value), {
    error: "DATABASE_URL must start with postgres:// or postgresql://",
  });

export function getDatabaseUrl(env: Record<string, string | undefined> = process.env): string {
  const result = databaseUrl.safeParse(env.DATABASE_URL);
  if (!result.success) {
    throw new InvalidSetting(result.error.issues.map((issue) => issue.message).join("; "));
  }
  return result.data;
}

const DEFAULT_POOL_MAX = 1;

export function getDatabasePoolMax(env: Record<string, string | undefined> = process.env): number {
  const value = env.DATABASE_POOL_MAX;
  if (value === undefined) return DEFAULT_POOL_MAX;
  const max = Number(value);
  if (!/^\d+$/.test(value) || max < 1 || max > 50) {
    throw new InvalidSetting("DATABASE_POOL_MAX must be a whole number from 1 to 50");
  }
  return max;
}

const IDLE_CONNECTIONS = ["close", "keep"] as const;

export function getDatabaseIdleConnections(
  env: Record<string, string | undefined> = process.env,
): (typeof IDLE_CONNECTIONS)[number] {
  const mode = IDLE_CONNECTIONS.find((name) => name === (env.LCB_DB_IDLE_CONNECTIONS || "close"));
  if (!mode) throw new InvalidSetting("LCB_DB_IDLE_CONNECTIONS must be close or keep");
  return mode;
}

const SEARCH_FALLBACKS = ["postgres", "off"] as const;

export interface SearchDaemonSettings {
  socket: string;
  standby?: string;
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
  if (!fallback) throw new InvalidSetting("LCB_SEARCH_FALLBACK must be postgres or off");
  const standby = env.LCB_SEARCH_STANDBY_SOCKET;
  if (standby === socket) {
    throw new InvalidSetting("LCB_SEARCH_STANDBY_SOCKET must differ from LCB_SEARCH_SOCKET");
  }
  return { socket, fallback, standby: standby || undefined };
}

/** Whether each visitor gets a share of the search places, counted by their address. */
export function countsSearchVisitors(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const source = env.LCB_SEARCH_CLIENT_SOURCE;
  if (source && source !== "cloudflare-tunnel") {
    throw new InvalidSetting("LCB_SEARCH_CLIENT_SOURCE must be cloudflare-tunnel or empty");
  }
  return Boolean(source);
}

/** Where our own Photon server answers place lookups, or undefined to turn them off. */
export function getPhotonUrl(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const url = env.LCB_PHOTON_URL;
  if (!url) return undefined;
  // Typed places must stay on this server.
  if (
    !URL.canParse(url) ||
    !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::|$)/.test(new URL(url).origin)
  )
    throw new InvalidSetting("LCB_PHOTON_URL must be an http:// address on this machine");
  return url;
}
