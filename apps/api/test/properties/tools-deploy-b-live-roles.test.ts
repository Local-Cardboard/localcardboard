// What the seed script and the recovery rehearsal let the live services do in Postgres.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { recordShopClick } from "@/db/clicks";
import { searchPublicationStatus } from "@/db/import-run";
import { searchPublication } from "@/db/schema";
import { publishedGeneration } from "@/db/search/daemon-client";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { insertRows } from "@/db/staging";
import {
  resetSubmissionSweep,
  submissionAttempt,
  sweepSubmissions,
} from "@/lib/deck/submission-claims";
import { importStockFile } from "@/lib/stock-import";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { importSnapshot, setListLines, testShops } from "../search-fixtures";
import { runs } from "./runs";
import { cut, REPO, repoFile } from "./tools-deploy-b-scripts";

const SHOP = "test-midtown";
const LINES = [
  {
    scryfallId: syntheticId(1),
    finish: "nonfoil",
    condition: "near_mint",
    lang: "en",
    shopPrice: "1.00",
    quantity: 2,
  },
];

// A role belongs to the whole Postgres server, where other test runs work too.
const own = `lcb_test_${randomBytes(6).toString("hex")}_`;
const ROLES = /\b(TO|FROM) (rehearsal|lcb)\b/g;
const grantsIn = (block: string) =>
  [...block.matchAll(/^(?:GRANT|REVOKE) [^;]+;$/gm)].map(([grant]) =>
    grant.replace(ROLES, `$1 ${own}$2`),
  );

const preparation = repoFile("deploy/check/verify-restore.sh");
const GRANTS = {
  "the seed script": grantsIn(preparation),
  "the recovery rehearsal": grantsIn(
    cut(repoFile("deploy/check/recover.sh"), "BEGIN;\nGRANT", "\nCOMMIT;"),
  ),
};
// createuser lets a role log in, and a member uses its group's rights.
const made = [...preparation.matchAll(/^runuser -u postgres -- createuser (.+)$/gm)].map(
  ([, line]) => {
    const words = line!.split(" ");
    const groups = words.flatMap((word) => /^--member-of=(.+)$/.exec(word)?.[1] ?? []);
    return { name: words.at(-1)!, groups };
  },
);

let database: TestDatabase;
let folder: string;
let publication: (typeof searchPublication.$inferSelect)[];
const submissions: string[] = [];
// Only a superuser may make these roles and act as them. CI's account is one.
let superuser: boolean;
const run = (text: string) => database.rows(sql.raw(text));

beforeAll(async () => {
  database = await openTestDatabase();
  folder = mkdtempSync(join(tmpdir(), "lcb-live-roles-"));
  await resetShops(database);
  await resetScryfall(database);
  await importSnapshot(database, { sets: setListLines, printings: [syntheticPrinting(1)] });
  await loadShops(database.db, testShops);
  // A search shows only what a shop has.
  await WORK["load stock"]();
  publication = await database.db.select().from(searchPublication);
  const [account] = await database.rows<{ rolsuper: boolean }>(
    sql`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`,
  );
  superuser = account!.rolsuper;
  if (!superuser) return;
  for (const { name } of [...made, { name: "unlisted" }])
    await run(`CREATE ROLE ${own}${name} LOGIN`);
  for (const { name, groups } of made) {
    for (const group of groups) await run(`GRANT ${own}${group} TO ${own}${name}`);
  }
});
beforeEach((context) => context.skip(!superuser, "Making roles needs a Postgres superuser"));
afterEach(() => {
  resetSubmissionSweep();
  vi.restoreAllMocks();
});
afterAll(async () => {
  try {
    await run("RESET ROLE");
    for (const { name } of superuser ? [...made, { name: "unlisted" }].toReversed() : []) {
      await run(`DROP OWNED BY ${own}${name}`);
      await run(`DROP ROLE ${own}${name}`);
    }
    for (const id of submissions)
      await database.rows(sql`DELETE FROM deck_submission WHERE id = ${id}`);
    await database.rows(sql`DELETE FROM search_publication`);
    if (publication.length > 0) await database.db.insert(searchPublication).values(publication);
    await resetShops(database);
    await resetScryfall(database);
  } finally {
    await database.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

let arrivals = 0;
// Each thing the scripts ask a service to do, through the service's own code.
const WORK = {
  async "load stock"() {
    const { db } = database;
    const file = join(folder, `${++arrivals}.json`);
    writeFileSync(file, JSON.stringify(LINES));
    const connection = {
      withSession: <T>(
        work: (
          tx: typeof db,
          stage: Parameters<Parameters<typeof db.withSession>[0]>[1],
        ) => Promise<T>,
      ) => work(db, (table, staged) => insertRows(db, table, staged)),
    };
    const outcome = await importStockFile(connection, SHOP, file, { force: true });
    await db.execute(sql`SELECT pg_advisory_unlock_all()`);
    expect(outcome).toMatchObject({ status: "succeeded" });
  },
  // What publish-search.ts saves once the daemon has the new snapshot.
  async "publish search"() {
    const { db } = database;
    await db
      .insert(searchPublication)
      .values({ id: 1, revision: 0n, fullRevision: 0n })
      .onConflictDoNothing();
    const generation = randomBytes(32).toString("hex");
    await db
      .update(searchPublication)
      .set({ publishedRevision: sql`${searchPublication.revision}`, generation })
      .where(eq(searchPublication.id, 1));
    expect(await searchPublicationStatus(db)).toMatchObject({ confirmed: true, pending: 0 });
  },
  async "count a visit"() {
    const click = { slug: SHOP, page: "card", scryfallId: syntheticId(1) };
    expect(await recordShopClick(database.db, click)).toBe(true);
  },
  async "record a deck submission"() {
    const id = randomUUID();
    submissions.push(id);
    const db = () => database.db;
    for (const recovery of [false, true]) {
      const attempt = submissionAttempt(db, id, { recovery });
      expect(await attempt.claim()).toBe("claimed");
      if (recovery) await attempt.release();
    }
    await sweepSubmissions(db);
  },
  async "answer a search"() {
    const found = await search(database.db, { text: "lightning" });
    expect(found.ok && found.cards).toHaveLength(1);
  },
  async "check its health"() {
    await publishedGeneration(database.db, performance.now() + 5_000);
    await searchPublicationStatus(database.db);
  },
};
type Work = keyof typeof WORK;
const SITE: Work[] = [
  "count a visit",
  "record a deck submission",
  "answer a search",
  "check its health",
];

/** Does the work as the role, and names the first piece Postgres refuses it. */
async function refused(role: string, work: readonly Work[]) {
  await run(`SET ROLE ${own}${role}`);
  try {
    for (const name of work) {
      try {
        await WORK[name]();
      } catch (error) {
        return { name, error: String((error as Error).cause ?? error) };
      }
    }
    return undefined;
  } finally {
    await run("RESET ROLE");
    await run("SELECT pg_advisory_unlock_all()");
  }
}

async function withGrants(source: keyof typeof GRANTS, check: () => Promise<void>) {
  for (const grant of GRANTS[source]) await run(grant);
  try {
    await check();
  } finally {
    await run(`DROP OWNED BY ${own}rehearsal`);
  }
}

describe("the rights a rehearsal copy gives", () => {
  // The guide left out the date a publication sets on each import, so publishing failed (#1167).
  it.each([
    ["the seed script", ["load stock", "publish search", ...SITE]],
    ["the recovery rehearsal", ["publish search", ...SITE]],
  ] as const)(
    "cover everything %s then asks of the copy, in any order",
    async (source, work) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(GRANTS[source].length).toBeGreaterThan(4);
      await withGrants(source, () =>
        fc.assert(
          fc.asyncProperty(fc.shuffledSubarray([...work], { minLength: 1 }), async (order) => {
            expect(await refused("rehearsal", order)).toBeUndefined();
          }),
          { ...runs(6), examples: [[[...work]]], endOnFailure: true },
        ),
      );
    },
    300_000,
  );

  // Every live unit connects through the local socket, where Postgres takes its system user's name
  // as the role, and the copy had no such role (#1167).
  it("reach the user that each live service connects as", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const WORK_OF: { [unit: string]: Work[] } = {
      "lcb-player-api.service": SITE,
      "lcb-search-publish.service": ["publish search"],
      // It reads the shop's arrivals and imports, and writes nothing.
      "lcb-stock-check@.service": ["check its health"],
      // Loads one shop's stock delivery and triggers automatic stock publication.
      "lcb-import@.service": ["load stock", "publish search"],
      // Runs the nightly catalog imports in one process.
      "lcb-nightly-imports.service": ["load stock"],
      // Checks publication and import freshness read-only.
      "lcb-watchdog.service": ["check its health"],
      // Exports a read-only database backup (uses lcb_backup on live servers).
      "lcb-backup.service": ["answer a search"],
    };
    const units = readdirSync(join(REPO, "deploy/live")).filter((name) =>
      /^EnvironmentFile=.*\/database\.env$/m.test(repoFile(`deploy/live/${name}`)),
    );
    expect(units.toSorted()).toEqual(Object.keys(WORK_OF).toSorted());
    const names = made.map(({ name }) => name);
    await withGrants("the seed script", async () => {
      for (const unit of units) {
        const user = /^User=(.+)$/m.exec(repoFile(`deploy/live/${unit}`))?.[1] ?? "root";
        expect(names, unit).toContain(user);
        expect(await refused(user, WORK_OF[unit]!), unit).toBeUndefined();
      }
      // A role outside the group has none of this, so the work above does need its rights.
      for (const name of Object.keys(WORK) as Work[]) {
        expect(await refused("unlisted", [name]), name).toBeDefined();
      }
    });
  });
});
