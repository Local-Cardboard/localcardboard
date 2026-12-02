import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import config from "../../drizzle.config";
import { getDatabaseUrl } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";

async function restorePrintingVisibility(client: Client) {
  const { rows } = await client.query<{ needs_vacuum: boolean }>(`
    SELECT CASE WHEN relallvisible = 0
      THEN EXISTS (SELECT FROM public.card_printing)
      ELSE false
    END AS needs_vacuum
    FROM pg_catalog.pg_class
    WHERE oid = 'public.card_printing'::regclass
  `);
  if (!rows[0]?.needs_vacuum) return;

  // PostgreSQL warns and returns success when the role cannot vacuum the table.
  await client.query("SET client_min_messages = WARNING");
  let warning: string | undefined;
  client.on("notice", (notice) => {
    if (notice.severity === "WARNING" || notice.code === "01000") warning ??= notice.message;
  });
  await client.query("VACUUM (ANALYZE, TRUNCATE FALSE) public.card_printing");
  if (warning) throw new Error(warning);
}

async function main() {
  if (process.argv.length > 2) {
    throw new Error(
      "db:migrate takes no arguments. Use npx drizzle-kit migrate for Drizzle flags.",
    );
  }

  const client = new Client({ connectionString: getDatabaseUrl() });
  let disconnect: Error | undefined;
  client.on("error", (error) => {
    disconnect ??= error;
  });
  let committed = false;
  try {
    await client.connect();
    await migrate(drizzle({ client }), {
      migrationsFolder: config.out ?? "./drizzle",
      migrationsSchema: config.migrations?.schema,
      migrationsTable: config.migrations?.table,
    });
    committed = true;
    await restorePrintingVisibility(client);
  } catch (error) {
    const reason = disconnect ?? error;
    if (!committed) throw reason;
    throw new Error(
      `Migrations are committed. Printing maintenance failed. Rerun npm run db:migrate to retry.\n${errorMessage(reason)}`,
    );
  } finally {
    await client.end();
  }
}

try {
  await main();
} catch (error) {
  console.error(`db:migrate: ${errorMessage(error)}`);
  process.exitCode = 1;
}
