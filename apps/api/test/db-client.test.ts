import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDbs, getDb, type PoolName } from "@/db/client";

const POOLS: PoolName[] = [
  "main",
  "cards",
  "deck",
  "search",
  "suggest",
  "health",
  "shops",
  "moxfield",
  "publication",
  "claims",
];

describe("database pool idle timeout", () => {
  beforeEach(async () => {
    await closeDbs();
    vi.stubEnv("DATABASE_URL", "postgres://user:pass@127.0.0.1:5432/localcardboard");
  });

  afterEach(async () => {
    await closeDbs();
    vi.unstubAllEnvs();
  });

  it("keeps idle connections open on every pool when LCB_DB_IDLE_CONNECTIONS=keep", () => {
    vi.stubEnv("LCB_DB_IDLE_CONNECTIONS", "keep");
    vi.stubEnv("PGIDLE_TIMEOUT", "15");
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://user:pass@127.0.0.1:5432/localcardboard?idle_timeout=15",
    );
    for (const name of POOLS) {
      expect(getDb(name).$client.options.idle_timeout, name).toBeNull();
    }
  });
});
