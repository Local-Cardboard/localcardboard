import { DrizzleQueryError } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import { getDatabaseUrl } from "@/lib/env";
import { copyRows, type ImportDb } from "./staging";

export function connectForImport(): ImportDb {
  const connectionString = getDatabaseUrl();
  return {
    async withSession(work) {
      const client = new Client({ connectionString });
      // A disconnect between queries emits 'error', sometimes more than once.
      let disconnect: Error | undefined;
      client.on("error", (error) => {
        disconnect ??= error;
      });
      try {
        await client.connect();
        // Background import scans cross jit_above_cost; disable LLVM JIT defensively per session.
        await client.query("SET jit = off");
        return await work(drizzlePg({ client }), copyRows(client));
      } catch (error) {
        if (disconnect && error instanceof DrizzleQueryError) throw disconnect;
        throw error;
      } finally {
        await client.end();
      }
    },
  };
}
