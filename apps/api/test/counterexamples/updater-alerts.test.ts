// Laws the dev updater and the drift check should keep and don't yet. Each test states the right
// behaviour, so it turns red when the code is fixed. Then drop its `.fails`.
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { CARD_NAME_INDEX_VERSION, cardName, rebuildCardNameIndex } from "@/db/card-names";
import { cardNameIndex } from "@/db/schema";
import { hasRealPostgres, resetScryfall } from "../db";
import { gitFixtureEnv } from "../git-fixture";
import { withTestDatabase } from "../import-helpers";
import { onLinux } from "../linux-only";
import { loadPrintings, searchLine } from "../search-fixtures";

const linux = onLinux("counterexamples/updater-alerts.test.ts", "the dev machine's updater");

describe.runIf(linux)("the dev updater", () => {
  const cases = new Map<string, { kept: string; left: string }>();
  // Runs the real script in test-sync.sh's sandbox. It fails here, and not in a test below, if a
  // case can't reach the state it is about.
  beforeAll(async () => {
    const names = ["moved-history", "another-build", "migrate-after-wait", "folder-as-record"];
    const script = "test/counterexamples/updater-alerts.sh";
    const runs = await Promise.all(names.map((name) => promisify(execFile)(script, [name])));
    for (const line of runs.flatMap(({ stdout }) => stdout.trim().split("\n"))) {
      const [name, kept, left] = line.split("\t");
      cases.set(name!, { kept: kept!, left: left! });
    }
    expect(cases.size).toBe(4);
  });
  const law = (name: string) => () => {
    const { kept, left } = cases.get(name)!;
    expect(kept, left).toBe("kept");
  };

  it.fails(
    "goes live only on the migrations its drift check read, though db:migrate takes no lock",
    law("moved-history"),
  );
  // The record names two drizzle folders and no build.
  it.fails(
    "releases a database change only from the build that was tried on it",
    law("another-build"),
  );
  it.fails(
    "never undoes a release that passed its live check over a folder in a record's place",
    law("folder-as-record"),
  );
  // The guide's block, docs/agents/local-dev.md: "It stops if either tree has changed".
  it.fails("migrates only to what main has once it holds the lock", law("migrate-after-wait"));
});

describe.runIf(hasRealPostgres)("the drift check", () => {
  const database = withTestDatabase();
  let printed: string;

  // The migrations are applied, but the card-name index is an older version's.
  beforeAll(async () => {
    await resetScryfall(database);
    await loadPrintings(database, [searchLine("Lightning Bolt", "m11")]);
    await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
    await rebuildCardNameIndex(database.db);
    const version = sql.identifier(cardNameIndex.indexVersion.name);
    await database.rows(
      sql`UPDATE ${cardNameIndex} SET ${version} = ${CARD_NAME_INDEX_VERSION - 1}`,
    );
    const command = ["--import", "tsx", "src/tools/dev-drift.ts", "--no-fetch"];
    const env = { ...gitFixtureEnv(), LCB_SEARCH_SOCKET: "" };
    printed = spawnSync(process.execPath, command, { encoding: "utf8", env }).stdout;
    await resetScryfall(database);
    await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
    expect(printed).toMatch(/^Migrations: /m);
  });

  // The updater asks for db:migrate only when the drizzle folder changes. Raising
  // CARD_NAME_INDEX_VERSION needs it too (#906).
  it.fails("reports a card-name index built by an older version of the code", () => {
    expect(printed).toMatch(/^(?!Checkout|Dependencies|Untracked).*(index|card.?name)/im);
  });
});
