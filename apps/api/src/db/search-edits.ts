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
});
type State = z.infer<typeof seenState>;

// Postgres counts the rows every commit writes. TRUNCATE isn't counted, but gives the table a
// new file. A crash resets the counts, so the state holds the time of the last reset too: the
// counts alone could reach the same numbers again and hide an edit. After a crash, or a release
// that reads another table, the state differs without an edit. That costs one extra refresh.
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
      UNION ALL SELECT '', 'reset ' || stats_reset FROM pg_stat_bgwriter
    )
    SELECT md5(string_agg(line, ',' ORDER BY line) FILTER (WHERE ${stockSql} ~ name)) AS stock,
      md5(string_agg(line, ',' ORDER BY line) FILTER (WHERE ${cardSql} ~ name)) AS cards
    FROM counted`,
  );
  return seenState.parse(state);
}

// Never skip this for an import's own revision. It may have been published before a later edit.
export function refreshFor(seen: State | undefined, now: State) {
  if (now.cards !== seen?.cards) return "full";
  return now.stock === seen.stock ? null : "stock";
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
    const refresh = refreshFor(parseSeen(process.argv[2]), now);
    if (refresh) {
      await recordSearchChange(db, refresh);
      console.error(`Search data changed since the last refresh. Recorded a ${refresh} refresh.`);
    }
    console.log(JSON.stringify(now));
  } catch (error) {
    console.error(`search-edits: ${errorMessage(error)}`);
    process.exitCode = 1;
  } finally {
    await closeDbs();
  }
}
