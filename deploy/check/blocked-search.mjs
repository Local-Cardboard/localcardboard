import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const [site] = process.argv.slice(2);
const { DATABASE_URL, PGHOST, PGHOSTADDR, PGPORT, PGSERVICE } = process.env;
assert.match(site, /^http:\/\/127\.0\.0\.1:31\d\d$/);
assert.ok(
  PGHOST?.startsWith("/") && !/[,:]/.test(PGHOST) && !PGHOSTADDR && !PGSERVICE,
  "Use one local Postgres socket",
);
assert.match(PGPORT ?? "5432", /^\d+$/);

const launcher = fileURLToPath(new URL("../../apps/api/src/tools/lcb-verify.sh", import.meta.url));
const [dbId, build] = execFileSync(launcher, ["web", "check-prod", site], { encoding: "utf8" })
  .trim()
  .split(" ");
// As in card-trip, require the live site to serve this run's production build.
const manifest = await fetch(`${site}/_next/static/${build}/_buildManifest.js`, {
  redirect: "error",
  signal: AbortSignal.timeout(2_000),
});
await manifest.body?.cancel();
assert.equal(manifest.status, 200, "Site doesn't serve this run's build");

// Poll from a second connection so each sample sees fresh activity.
const sql = postgres(DATABASE_URL, { host: PGHOST, max: 2, connect_timeout: 3 });
const browser = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

const waiting = (locker) => sql`
  SELECT pid, application_name, waitstart FROM pg_stat_activity
  JOIN pg_locks USING (pid)
  WHERE datname = current_database() AND relation = 'stock_line'::regclass
    AND NOT granted AND wait_event_type = 'Lock' AND waitstart IS NOT NULL
    AND ${locker} = ANY(pg_blocking_pids(pid)) ORDER BY pid`;

async function search() {
  const response = await fetch(site + "/api/search?q=bolt", {
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  const { ok, total, cards } = await response.json();
  assert.equal(response.status, 200);
  assert.ok(ok && cards.some((card) => card.name === "Lightning Bolt"));
  return total;
}

let searches;
try {
  await sql.begin(async (tx) => {
    await tx`SET LOCAL statement_timeout = '3s'`;
    const [copy] = await tx`
      SELECT pg_backend_pid() AS locker FROM pg_database, pg_control_system()
      WHERE datname = current_database() AND datname = ${new URL(DATABASE_URL).pathname.slice(1)}
        AND system_identifier || ':' || oid || ':' || datdba = ${dbId}
        AND inet_server_addr() IS NULL AND shobj_description(oid, 'pg_database') = 'development'`;
    assert.ok(copy, "Lock connection isn't this run's development database");
    // The link identifies a printing, so all its offered lines here must be made up.
    const stock = () => tx`
      SELECT shop.id, slug, website, scryfall_id FROM shop
      JOIN stock_line ON shop.id = stock_line.shop_id JOIN card_printing USING (scryfall_id)
      WHERE listed AND card_printing.name = 'Lightning Bolt' AND slug = 'board-wipe-owasso'
        AND in_stock AND NOT content_warning AND missing_since IS NULL
      GROUP BY shop.id, scryfall_id HAVING bool_and(source = 'made-up')
      ORDER BY scryfall_id LIMIT 1`;
    const [shop] = await stock();
    assert.ok(shop, "Need synthetic Lightning Bolt stock at Board Wipe");
    const link = new URLSearchParams({
      shop: shop.slug,
      from: "search",
      printing: shop.scryfall_id,
    });
    const counts = () => tx`
      SELECT count(*)::int AS clicks, count(*) FILTER (
        WHERE shop_id = ${shop.id} AND page = 'search' AND scryfall_id = ${shop.scryfall_id}
      )::int AS matching FROM shop_click`;
    await tx`LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE NOWAIT`;
    assert.deepEqual((await stock())[0], shop, "Stock changed before the lock");
    const [before] = await counts();
    let finished = 0;
    searches = Promise.allSettled(
      Array.from({ length: 4 }, () => search().finally(() => finished++)),
    );
    const until = performance.now() + 3_000;
    let blocked = await waiting(copy.locker);
    while (blocked.length < 2 && !finished && performance.now() < until) {
      await delay(25);
      blocked = await waiting(copy.locker);
    }
    console.log({ before: [...blocked], ...before });
    assert.equal(finished, 0);
    assert.equal(blocked.length, 2);
    assert.notEqual(blocked[0].pid, blocked[1].pid);
    assert.ok(blocked.every((row) => row.application_name === "localcardboard-search"));

    const started = performance.now();
    const response = await fetch(site + "/api/go?" + link, {
      headers: { "User-Agent": browser },
      redirect: "manual",
      signal: AbortSignal.timeout(2_000),
    });
    const ms = performance.now() - started;
    await response.body?.cancel();
    const location = response.headers.get("location");
    console.log({ status: response.status, location, ms });
    assert.equal(response.status, 302);
    assert.equal(location, new URL(shop.website).href);
    assert.ok(ms < 1_000);

    const [click] = await counts();
    const after = await waiting(copy.locker);
    console.log({ after: [...after], ...Object.fromEntries(link), ...click });
    assert.deepEqual(click, { clicks: before.clicks + 1, matching: before.matching + 1 });
    assert.deepEqual([...after], [...blocked]);
    assert.equal(finished, 0);
  });
} finally {
  await sql.end();
  await searches;
}
for (const result of await searches) {
  if (result.status === "rejected") throw result.reason;
  console.log("Search returned", result.value, "cards after release");
}
