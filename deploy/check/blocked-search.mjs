import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";

const [site] = process.argv.slice(2);
assert.match(site, /^http:\/\/127\.0\.0\.1:31\d\d$/);
assert.match(process.env.DATABASE_URL, /^postgresql:\/\/\/lcb_verify_\w+$/);
const sql = postgres(process.env.DATABASE_URL, { host: process.env.PGHOST });
const browser = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

const waiting = () => sql`
  SELECT pid, application_name, wait_event FROM pg_stat_activity
  JOIN pg_locks USING (pid)
  WHERE datname = current_database() AND relation = 'stock_line'::regclass
    AND NOT granted AND wait_event_type = 'Lock' ORDER BY pid`;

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
  const [shop] = await sql`
    SELECT slug, website, scryfall_id FROM shop
    JOIN stock_line ON shop.id = stock_line.shop_id JOIN card_printing USING (scryfall_id)
    WHERE listed AND card_printing.name = 'Lightning Bolt' AND slug = 'board-wipe-owasso'
    ORDER BY scryfall_id LIMIT 1`;
  assert.ok(shop, "Need synthetic Lightning Bolt stock at Board Wipe");
  const link = new URLSearchParams({ shop: shop.slug, from: "search", printing: shop.scryfall_id });
  const [before] = await sql`SELECT count(*)::int AS clicks FROM shop_click`;
  await sql.begin(async (tx) => {
    await tx`LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE`;
    searches = Promise.allSettled(Array.from({ length: 4 }, search));
    const until = performance.now() + 3_000;
    let blocked = await waiting();
    while (blocked.length < 2 && performance.now() < until) {
      await delay(25);
      blocked = await waiting();
    }
    console.log({ before: [...blocked], clicks: before.clicks });
    assert.equal(blocked.length, 2);

    const started = performance.now();
    const response = await fetch(site + "/api/go?" + link, {
      headers: { "User-Agent": browser },
      redirect: "manual",
      signal: AbortSignal.timeout(2_000),
    });
    const ms = performance.now() - started;
    const location = response.headers.get("location");
    console.log({ status: response.status, location, ms });
    assert.equal(response.status, 302);
    assert.equal(location, new URL(shop.website).href);
    assert.ok(ms < 1_000);

    const [click] = await sql`
      SELECT count(*) OVER ()::int AS clicks, slug, page, scryfall_id
      FROM shop_click JOIN shop ON shop.id = shop_click.shop_id ORDER BY clicked_at DESC LIMIT 1`;
    const after = await waiting();
    console.log({ after: [...after], click });
    assert.deepEqual(click, {
      clicks: before.clicks + 1,
      slug: shop.slug,
      page: "search",
      scryfall_id: shop.scryfall_id,
    });
    assert.deepEqual([...after], [...blocked]);
  });
} finally {
  await sql.end();
  await searches;
}
for (const result of await searches) {
  if (result.status === "rejected") throw result.reason;
  console.log("Search returned", result.value, "cards after release");
}
