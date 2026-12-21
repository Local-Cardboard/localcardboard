import { sql } from "drizzle-orm";
import { z } from "zod";
import { errorMessage } from "@/lib/error-message";
import { closeDbs, getDb } from "./client";
import { recordSearchChange } from "./import-run";
import { type Db, rows } from "./query";
import { snapshotPlan } from "./search/closed-sql";

const seenState = z.object({
  stock: z.string(),
  cards: z.string(),
  revision: z.string(),
  full: z.string(),
});
type State = z.infer<typeof seenState>;

// Postgres counts the rows every commit writes. TRUNCATE isn't counted, but gives the table a
// new file. After a crash resets the counts, or a release reads another table, the state differs
// without an edit. That costs one extra refresh.
export async function readSearchState(db: Db): Promise<State> {
  const { queries, terms } = snapshotPlan();
  const { shops, lines, ...cards } = queries;
  const stockSql = `${shops}\n${lines}`;
  const cardSql = [...Object.values(cards), ...terms.map((term) => term.sql)].join("\n");
  const [state] = await rows<State>(
    db,
    sql`WITH counted AS (
      SELECT '\\m' || relname || '\\M' AS name,
        concat_ws(' ', relname, pg_relation_filenode(relid), n_tup_ins, n_tup_upd, n_tup_del) AS line
      FROM pg_stat_user_tables WHERE schemaname = 'public'
    )
    SELECT md5(string_agg(line, ',' ORDER BY line) FILTER (WHERE ${stockSql} ~ name)) AS stock,
      md5(string_agg(line, ',' ORDER BY line) FILTER (WHERE ${cardSql} ~ name)) AS cards,
      coalesce((SELECT revision FROM search_publication), 0)::text AS revision,
      coalesce((SELECT full_revision FROM search_publication), 0)::text AS full
    FROM counted`,
  );
  return seenState.parse(state);
}

// Imports record a revision with their data. Rows that changed without one were edited directly.
export function missedRefresh(seen: State | undefined, now: State) {
  if (!seen || (now.cards !== seen.cards && now.full === seen.full)) return "full";
  return now.stock !== seen.stock && now.revision === seen.revision ? "stock" : null;
}

function parseSeen(text: string | undefined) {
  try {
    return seenState.safeParse(JSON.parse(text ?? "")).data;
  } catch {
    return undefined;
  }
}

if (import.meta.main) {
  try {
    const db = getDb();
    const now = await readSearchState(db);
    const refresh = missedRefresh(parseSeen(process.argv[2]), now);
    if (refresh) {
      now.revision = String(await recordSearchChange(db, refresh));
      if (refresh === "full") now.full = now.revision;
      console.error(`Search data changed outside an import. Recorded a ${refresh} refresh.`);
    }
    console.log(JSON.stringify(now));
  } catch (error) {
    console.error(`search-edits: ${errorMessage(error)}`);
    process.exitCode = 1;
  } finally {
    await closeDbs();
  }
}
