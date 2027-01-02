import { spawnSync } from "node:child_process";
import { constants } from "node:os";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import { getDatabaseUrl } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { ROW_KIND } from "@/lib/search/suggest-keys";
import { API_ROOT, apiBin } from "@/tools/api-paths";
import { CARD_NAME_INDEX_VERSION, cardName, rebuildCardNameIndex } from "./card-names";
import { importRunLock } from "./import-run";
import { MTGJSON_SOURCE } from "./prices";
import { rows } from "./query";
import { cardNameIndex, cardPrinting, cardPrintingImage } from "./schema";
import { SCRYFALL_SOURCE } from "./scryfall";
import { readSearchFactsFreshness, refreshSearchFacts } from "./search-facts";
import { copyText } from "./staging";

async function needsPrintingVacuum(client: Client, retry = false): Promise<boolean> {
  const { rows } = await client.query<{ needs_vacuum: boolean }>(
    `
    SELECT CASE WHEN $1 OR relallvisible = 0
      THEN EXISTS (SELECT FROM public.card_printing)
      ELSE false
    END AS needs_vacuum
    FROM pg_catalog.pg_class
    WHERE oid = 'public.card_printing'::regclass
  `,
    [retry],
  );
  return rows[0]?.needs_vacuum === true;
}

async function restorePrintingVisibility(client: Client, retry: boolean) {
  if (!(await needsPrintingVacuum(client, retry))) return;

  // VACUUM marks a page all-visible only once the commit of each row on it is on disk.
  // Postgres tracks that for each group of 32 transaction IDs, so another session's commit
  // in the group that is not on disk yet, as with synchronous_commit = off, holds back the
  // rewritten rows (LCB-303). This message waits until all WAL written so far is on disk.
  await client.query(
    "SELECT pg_logical_emit_message(transactional => false, prefix => 'db:migrate', message => '', flush => true)",
  );

  // PostgreSQL warns and returns success when the role cannot vacuum the table.
  await client.query("SET client_min_messages = WARNING");
  let warning: string | undefined;
  client.on("notice", (notice) => {
    if (notice.severity === "WARNING" || notice.code === "01000") warning ??= notice.message;
  });
  await client.query("VACUUM (TRUNCATE FALSE) public.card_printing");
  if (warning) throw new Error(warning);
  if (await needsPrintingVacuum(client)) {
    throw new Error(
      "card_printing still has no all-visible pages after VACUUM. A transaction that started before the migration may still be open.",
    );
  }
}

// Each Scryfall import builds the card-name index. This builds it when a migration has
// just made its tables or an older CARD_NAME_INDEX_VERSION built it, once any running
// import ends.
async function backfillCardNameIndex(client: Client): Promise<void> {
  await drizzle({ client }).transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${importRunLock(SCRYFALL_SOURCE)})`);
    const { rowKind, indexVersion } = cardNameIndex;
    const [{ stale } = { stale: false }] = await rows<{ stale: boolean }>(
      tx,
      sql`SELECT EXISTS (SELECT FROM ${cardName}) AND (
        (SELECT count(*) FROM ${cardName})
          <> (SELECT count(*) FROM ${cardNameIndex} WHERE ${rowKind} < ${ROW_KIND.flavorName})
        OR (SELECT min(${indexVersion}) FROM ${cardNameIndex}) IS DISTINCT FROM ${CARD_NAME_INDEX_VERSION}
      ) AS stale`,
    );
    if (stale) await rebuildCardNameIndex(tx, copyText(client));
  });
}

// Writes to card_printing keep card_printing_image in sync via trigger. This backfills
// existing printings after the table is created (or if an earlier backfill was interrupted),
// acquiring only ACCESS SHARE and ROW SHARE on card_printing so live reads and writes are
// never blocked.
async function backfillPrintingImages(client: Client): Promise<void> {
  const backfilled = await drizzle({ client }).transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${importRunLock(SCRYFALL_SOURCE)})`);
    const [{ missing } = { missing: false }] = await rows<{ missing: boolean }>(
      tx,
      sql`SELECT EXISTS (
        SELECT 1 FROM ${cardPrinting} p
        WHERE NOT EXISTS (
          SELECT 1 FROM ${cardPrintingImage} i WHERE i.scryfall_id = p.scryfall_id
        )
      ) AS missing`,
    );
    if (!missing) return false;
    await tx.execute(sql`
      INSERT INTO ${cardPrintingImage} (scryfall_id, image_spec, set_name)
      SELECT p.scryfall_id, printing_image_spec(p.data), p.data->>'set_name'
      FROM ${cardPrinting} p
      WHERE NOT EXISTS (
        SELECT 1 FROM ${cardPrintingImage} i WHERE i.scryfall_id = p.scryfall_id
      )
      ON CONFLICT (scryfall_id) DO NOTHING
    `);
    return true;
  });
  if (backfilled) {
    await client.query("ANALYZE public.card_printing_image");
  }
}

// Each Scryfall and price import maintains card_search_facts and printing_search_facts.
// This builds them when a migration has just made the tables or a rollback left them
// stale, once any running Scryfall or price import ends.
async function backfillSearchFacts(client: Client): Promise<void> {
  const rebuilt = await drizzle({ client }).transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${importRunLock(SCRYFALL_SOURCE)})`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${importRunLock(MTGJSON_SOURCE)})`);
    const [{ hasPrintings } = { hasPrintings: false }] = await rows<{ hasPrintings: boolean }>(
      tx,
      sql`SELECT EXISTS (SELECT FROM ${cardPrinting}) AS "hasPrintings"`,
    );
    if (!hasPrintings) return false;
    const fresh = await readSearchFactsFreshness(tx);
    if (fresh.cards && fresh.prices) return false;
    await refreshSearchFacts(tx);
    return true;
  });
  if (rebuilt) {
    await client.query(
      "ANALYZE public.card_search_facts, public.printing_search_facts, public.search_facts_state",
    );
  }
}

// The name folds use lower(), which in a database whose locale is C leaves every letter but
// A to Z alone, so names in other alphabets would fold differently here than in a search.
async function checkLocale(databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    const { rows } = await client.query<{ lowers: boolean }>("SELECT lower('Ω') = 'ω' AS lowers");
    if (rows[0]?.lowers) return;
  } finally {
    await client.end();
  }
  throw new Error(
    "This database's locale lowers only A to Z, so card names in other alphabets couldn't be found. " +
      "Create it again with createdb --template=template0 --locale=C.UTF-8. Nothing was migrated.",
  );
}

async function main() {
  const args = process.argv.slice(2);
  const retry = args.length === 1 && args[0] === "--retry-vacuum";
  if (args.length > 0 && !retry) {
    throw new Error(
      "db:migrate accepts only --retry-vacuum. For Drizzle flags, run npx drizzle-kit migrate from apps/api.",
    );
  }

  const databaseUrl = getDatabaseUrl();
  await checkLocale(databaseUrl);
  const migration = spawnSync(apiBin("drizzle-kit"), ["migrate"], {
    cwd: API_ROOT,
    stdio: "inherit",
  });
  if (migration.error) throw migration.error;
  if (migration.status !== 0) {
    process.exitCode = migration.signal
      ? 128 + constants.signals[migration.signal]
      : (migration.status ?? 1);
    return;
  }

  const client = new Client({ connectionString: databaseUrl });
  let disconnect: Error | undefined;
  client.on("error", (error) => {
    disconnect ??= error;
  });
  try {
    try {
      await client.connect();
      await client.query("SET jit = off");
      await restorePrintingVisibility(client, retry);
    } catch (error) {
      throw new Error(
        `Migrations are committed. Printing maintenance failed. Rerun npm run db:migrate -- --retry-vacuum to retry.\n${errorMessage(disconnect ?? error)}`,
      );
    }
    try {
      await backfillPrintingImages(client);
    } catch (error) {
      throw new Error(
        `Migrations are committed. Backfilling printing images failed. Rerun npm run db:migrate to retry.\n${errorMessage(disconnect ?? error)}`,
      );
    }
    try {
      await backfillCardNameIndex(client);
    } catch (error) {
      throw new Error(
        `Migrations are committed. Building the card-name index failed. Rerun npm run db:migrate to retry.\n${errorMessage(disconnect ?? error)}`,
      );
    }
    try {
      await backfillSearchFacts(client);
    } catch (error) {
      throw new Error(
        `Migrations are committed. Building the search facts failed. Rerun npm run db:migrate to retry.\n${errorMessage(disconnect ?? error)}`,
      );
    }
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
