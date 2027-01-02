// Claims about the dev updater (deploy/dev/sync.sh), the migrations it lets out
// (src/tools/migration-status.ts and Drizzle's migrator), the live units (deploy/live), the
// published contract (src/tools/contract-types.ts), the stock check's grants and the replies the
// website's card details are built from (src/db/card-endpoint.ts). Each runs the real code on
// every value of the finite domain that its comment names. The verify-invariants skill's
// DevUpdater model covers the updater, main and an operator side by side.
// A normal run takes a small part of the larger domains. LCB_PROOFS=full takes every one.
import { execFile, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { getMigrationsToRun } from "drizzle-orm/migrator.utils";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { z } from "zod";
import type { CardFound } from "@localcardboard/contracts";
import { answerCard } from "@/db/card-endpoint";
import { connectForImport } from "@/db/import-client";
import { loadShops } from "@/db/shops";
import { deckRequest, deckSubmissionHeaders, placesRequest, RESPONSES } from "@/lib/contract";
import { STOCK_ALERT_DIRECTORY } from "@/lib/stock-alert-file";
import { WATCHDOG_STATE_DIRECTORY } from "@/lib/watchdog-state";
import { apiBin } from "@/tools/api-paths";
import { CLI_ENTRYPOINTS } from "@/tools/build-cli";
import { checkStock } from "@/tools/check-stock";
import { migrationStatus } from "@/tools/migration-status";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import { onLinux } from "../linux-only";
import { loadPrintings, searchLine, testShops } from "../search-fixtures";
import { databaseName } from "../test-database";
import { dropDatabase, migrationProofDatabaseUrl } from "../worker-databases";

const full = process.env.LCB_PROOFS === "full";
const linux = onLinux("proofs/updater-alerts.test.ts", "the dev machine's updater");

/** Every way to take up to `most` of these in order, without the same name twice. */
function sequences<T extends { name: string | null }>(from: T[], most: number): T[][] {
  const all: T[][] = [[]];
  for (let at = 0; at < all.length; at++) {
    const taken = all[at]!;
    if (taken.length === most) continue;
    for (const one of from) {
      if (one.name === null || !taken.some(({ name }) => name === one.name)) {
        all.push([...taken, one]);
      }
    }
  }
  return all;
}

describe("the check before migrating", () => {
  // Every folder of up to 4 migrations, each with one of two texts, against every history of up
  // to 4 rows, each with one of those names, or none as in the oldest rows, and one of those
  // texts: 81 x 4,023 = 325,863 pairs. A normal run takes up to 2 of each. Equal counts once
  // passed a copy that had applied other SQL (LCB-321).
  it("lets through exactly the histories from which Drizzle reaches the checkout's own", () => {
    const names = ["20260101000000_a", "20260102000000_b", "20260103000000_c", "20260104000000_d"];
    const used = names.slice(0, full ? 4 : 2);
    const texts = ["SELECT 1;", "SELECT 2;"];
    const folder = mkdtempSync(join(tmpdir(), "migration-proof-"));
    const before = process.cwd();
    process.chdir(folder);
    const wrong: unknown[] = [];
    let pairs = 0;
    try {
      const write = (chosen: (string | undefined)[]) => {
        rmSync("drizzle", { recursive: true, force: true });
        mkdirSync("drizzle");
        for (const [at, text] of chosen.entries()) {
          if (text === undefined) continue;
          mkdirSync(`drizzle/${used[at]}`);
          writeFileSync(`drizzle/${used[at]}/migration.sql`, text);
        }
        return readMigrationFiles({ migrationsFolder: "drizzle" });
      };
      const hashes = texts.map((text) => write([text])[0]!.hash);
      const entries = [...used, null].flatMap((name) => hashes.map((hash) => ({ name, hash })));
      const histories = sequences(entries, used.length);
      const choices = [undefined, ...texts];
      for (let folderAt = 0; folderAt < 3 ** used.length; folderAt++) {
        const files = write(used.map((_, at) => choices[Math.floor(folderAt / 3 ** at) % 3]));
        // Check once per folder layout that migrationStatus reads the same drizzle/ files from disk.
        expect(migrationStatus(files)).toEqual(migrationStatus(files, undefined, files));
        for (const applied of histories) {
          const { state } = migrationStatus(applied, undefined, files);
          const isPrefix = applied.every(
            ({ name, hash }, at) => files[at]?.name === name && files[at].hash === hash,
          );
          const toRun = getMigrationsToRun({
            localMigrations: files,
            dbMigrations: applied as never,
          });
          const after = [...applied, ...toRun.map(({ name, hash }) => ({ name, hash }))];
          const right =
            isPrefix === ["OK", "STALE"].includes(state) &&
            isPrefix === (migrationStatus(after, undefined, files).state === "OK") &&
            (state === "OK") === (isPrefix && applied.length === files.length);
          if (!right) wrong.push({ files, applied, state });
          pairs++;
        }
      }
    } finally {
      process.chdir(before);
      rmSync(folder, { recursive: true, force: true });
    }
    expect(wrong).toEqual([]);
    expect(pairs).toBe(full ? 325_863 : 315);
  }, 600_000);
});

describe.runIf(hasRealPostgres)("a run of the migrations", () => {
  const base = process.env.DATABASE_URL!;
  /** Runs work with a connection to a database, and a copy of the migrations to change. */
  async function onDatabase(
    url: string,
    work: (client: Client, migrationsFolder: string, folder: string) => Promise<void>,
  ) {
    const folder = mkdtempSync(join(tmpdir(), "failed-migration-"));
    const migrationsFolder = join(folder, "drizzle");
    cpSync("drizzle", migrationsFolder, { recursive: true });
    const client = new Client({ connectionString: url });
    try {
      await client.connect();
      await work(client, migrationsFolder, folder);
    } finally {
      await client.end();
      rmSync(folder, { recursive: true, force: true });
    }
  }
  const count = async (client: Client, from: string) => {
    const { rows } = await client.query<{ count: string }>(`SELECT count(*) FROM ${from}`);
    return Number(rows[0]!.count);
  };
  const history = "drizzle.__drizzle_migrations";

  it("adds nothing when a later one fails", async () => {
    await onDatabase(base, async (client, migrationsFolder) => {
      const before = await count(client, history);
      const texts = ["CREATE TABLE public.left_behind ();", "SELECT 1 / 0;"];
      for (const [at, text] of texts.entries()) {
        const next = join(migrationsFolder, `9999010100000${at}_next`);
        mkdirSync(next);
        writeFileSync(join(next, "migration.sql"), text);
      }
      await expect(migrate(drizzle({ client }), { migrationsFolder })).rejects.toThrow();
      expect(await count(client, "pg_class WHERE relname = 'left_behind'")).toBe(0);
      expect(await count(client, history)).toBe(before);
    });
  });

  // From an empty database, each migration in turn fails at its end, after its own changes and
  // those of all before it. Then the last does under the command that db:migrate runs, and that
  // command makes the rest. xmin names the transaction that wrote a row.
  it.runIf(full)(
    "is one transaction, with the history and every table in it",
    async () => {
      // DATABASE_URL already has a worker suffix. Start from the run's base.
      const run = inject("testDatabase");
      if (run.kind === "pglite") throw new Error("This proof needs Postgres");
      const server = postgres(base, { max: 1, onnotice: () => {} });
      let created: string | undefined;
      try {
        const prefix = databaseName(new URL(run.url)) + "_w";
        const occupied = await server<{ datname: string }[]>`
          SELECT datname FROM pg_database WHERE starts_with(datname, ${prefix})`;
        const url = migrationProofDatabaseUrl(
          run.url,
          occupied.map(({ datname }) => datname),
        );
        const name = databaseName(new URL(url));
        await server`CREATE DATABASE ${server.identifier(name)}`;
        created = name;
        if (!name.endsWith("_w00"))
          await server`COMMENT ON DATABASE ${server.identifier(name)} IS 'Local Cardboard migration proof'`;
        await server`ALTER DATABASE ${server.identifier(name)} SET synchronous_commit = on`;
        await server`ALTER DATABASE ${server.identifier(name)} SET jit = off`;
        await onDatabase(url, async (client, migrationsFolder, folder) => {
          // template1 can supply PostGIS to roles that cannot install it. Compare
          // object identities and writers so inherited rows alone are excluded.
          const objects = `
            SELECT 'relation' AS kind, oid, 0 AS column_number, xmin::text AS writer
              FROM pg_class WHERE relnamespace = 'public'::regnamespace
            UNION ALL SELECT 'function', oid, 0, xmin::text FROM pg_proc
              WHERE pronamespace = 'public'::regnamespace
            UNION ALL SELECT 'trigger', oid, 0, xmin::text FROM pg_trigger WHERE NOT tgisinternal
            UNION ALL SELECT 'column', attrelid, attnum, xmin::text FROM pg_attribute
              WHERE attrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)`;
          await client.query(`CREATE TEMP TABLE inherited_objects AS ${objects}`);
          const made = `(${objects} EXCEPT SELECT * FROM inherited_objects) AS made`;
          const names = readMigrationFiles({ migrationsFolder }).map(({ name }) => name);
          expect(names.length).toBeGreaterThan(80);
          const config = join(folder, "drizzle.config.ts");
          const settings = {
            dialect: "postgresql",
            out: migrationsFolder,
            dbCredentials: { url },
          };
          writeFileSync(config, `export default ${JSON.stringify(settings)};`);
          const command = () =>
            spawnSync(apiBin("drizzle-kit"), ["migrate", "--config", config], { encoding: "utf8" });
          for (const name of names) {
            const file = join(migrationsFolder, name, "migration.sql");
            const text = readFileSync(file, "utf8");
            writeFileSync(file, `${text}\n--> statement-breakpoint\nSELECT 1 / 0;`);
            const run = migrate(drizzle({ client }), { migrationsFolder });
            await expect(run, name).rejects.toThrow();
            if (name === names.at(-1)) expect(command().status).toBe(1);
            writeFileSync(file, text);
            expect(await count(client, made), name).toBe(0);
            expect(await count(client, history), name).toBe(0);
          }

          const { status, stderr } = command();
          expect(status, stderr).toBe(0);
          expect(await count(client, history)).toBe(names.length);
          const writers = `(SELECT xmin::text FROM ${history}
            UNION SELECT writer FROM ${made}) AS writers`;
          expect(await count(client, writers)).toBe(1);
        });
      } finally {
        try {
          // Only drop the database this proof created, never one that was already there.
          if (created) await dropDatabase(server, created);
        } finally {
          await server.end();
        }
      }
    },
    600_000,
  );
});

describe.runIf(linux)("one release by the dev updater", () => {
  // The ways, runs and points that updater-alerts.sh in this folder names. A normal run kills one
  // release right after it finished its switch and one before it cleared the hold, fails one live
  // check and offers one new updater.
  const some = [
    ["KILL", "mv -Tf pending previous"],
    ["KILL-moved", "mv -Tf verified.next verified"],
    ["fault-1", "jq -se length"],
    ["offer", "5", "5"],
  ];
  const every = [
    ...["KILL", "KILL-moved", "TERM", "history", "rollback"].flatMap((way) =>
      ["1 90", "91 180", "181 270", "271 999"].map((points) => `${way} ${points}`),
    ),
    ...["KILL-recovery", "rollback-recheck", "fault-1", "fault-75"].flatMap((way) =>
      ["1 50", "51 999"].map((points) => `${way} ${points}`),
    ),
    ...["web", "held", "recheck", "recovery"].flatMap((run) =>
      ["1", "75"].map((status) => `fault-${status}-${run} 1 999`),
    ),
    "offer 1 9",
  ].map((job) => job.split(" "));
  const jobs = full ? every : some;
  // Knip doesn't read shell scripts, so this names the file they run.
  const history = fileURLToPath(new URL("../updater-history.ts", import.meta.url));

  it(`keeps its laws whatever stops it and wherever: ${full ? "every" : "a few"}`, async () => {
    const waiting = [...jobs];
    let points = 0;
    const work = async () => {
      for (let job = waiting.shift(); job; job = waiting.shift()) {
        const { stdout } = await promisify(execFile)("test/proofs/updater-alerts.sh", job, {
          maxBuffer: 1 << 26,
          env: { ...process.env, UPDATER_HISTORY: history },
        });
        const broken = stdout.split("\n").filter((line) => line.startsWith("broken"));
        expect(broken, job.join(" ")).toEqual([]);
        points += Number(stdout.match(/^checked (\d+)$/m)![1]);
      }
    };
    await Promise.all([work(), work(), work(), work()]);
    // Past the end of a run there are no points to check.
    expect(points).toBeGreaterThanOrEqual(full ? 2300 : 4);
  }, 2_700_000);
});

type Setting = [key: string, value: string];
const settings = (text: string): Setting[] =>
  text.split("\n").flatMap((line) => {
    const [, key, value] = line.match(/^([A-Za-z]+)=(.*)$/) ?? [];
    return key === undefined ? [] : [[key, value!]];
  });
const live = (file: string) => settings(readFileSync(`../../deploy/live/${file}`, "utf8"));

/** What a unit runs with. An empty value drops what was given before, and a later one wins. */
function resolve(given: Setting[]) {
  const lists = new Set(["EnvironmentFile", "RuntimeDirectory", "StateDirectory"]);
  const env = new Map<string, string>();
  const rest = new Map<string, string[]>();
  for (const [key, value] of given) {
    if (key === "Environment") {
      // One line can hold several settings, all in quotes or none.
      for (const one of value.replaceAll('"', "").split(" ")) {
        const at = one.indexOf("=");
        env.set(one.slice(0, at), one.slice(at + 1));
      }
    } else if (value === "") rest.delete(key);
    else rest.set(key, lists.has(key) ? [...(rest.get(key) ?? []), value] : [value]);
  }
  return {
    env,
    one: (key: string) => rest.get(key)?.at(-1),
    all: (key: string) => rest.get(key) ?? [],
  };
}

describe("the live units", () => {
  const files = readdirSync("../../deploy/live").filter((file) => /\.(service|timer)$/.test(file));
  const services = files.filter((file) => file.endsWith(".service"));
  const unit = (name: string) => resolve(live(`${name}.service`));

  // Every unit in deploy/live.
  it("agree with each other and the code on each path, port, folder and account", () => {
    expect(services).toHaveLength(11);
    const [site, searchd, publisher] = ["player-api", "searchd", "search-publish"].map((name) =>
      unit(`lcb-${name}`),
    ) as [ReturnType<typeof unit>, ReturnType<typeof unit>, ReturnType<typeof unit>];
    const socket = searchd.env.get("LCB_SEARCH_SOCKET");
    expect(socket?.startsWith(`/run/${searchd.one("RuntimeDirectory")}/`)).toBe(true);
    expect([site, publisher].map(({ env }) => env.get("LCB_SEARCH_SOCKET"))).toEqual([
      socket,
      socket,
    ]);
    // The standby's socket is in the same folder and must survive the serving daemon's restart.
    expect(searchd.one("RuntimeDirectoryPreserve")).toBe("restart");
    const snapshot = searchd.env.get("LCB_SEARCH_SNAPSHOT");
    expect(snapshot?.startsWith(`/var/lib/${searchd.one("StateDirectory")}/`)).toBe(true);
    expect(publisher.env.get("LCB_SEARCH_SNAPSHOT")).toBe(snapshot);

    const photon = unit("lcb-photon").one("ExecStart")!;
    const [, ip] = photon.match(/-listen-ip (\S+)/)!;
    const [, port] = photon.match(/-listen-port (\d+)/)!;
    expect(site.env.get("LCB_PHOTON_URL")).toBe(`http://${ip}:${port}`);
    expect(site.one("ExecStart")).toContain(`-H ${ip} -p 3000 `);

    for (const name of ["lcb-stock-check@", "lcb-stock-alerts"]) {
      expect(`/var/lib/${unit(name).one("StateDirectory")}`).toBe(STOCK_ALERT_DIRECTORY);
    }
    for (const name of ["lcb-watchdog", "lcb-notify-failure@"]) {
      expect(`/var/lib/${unit(name).one("StateDirectory")}`).toBe(WATCHDOG_STATE_DIRECTORY);
    }
    const owned = services.flatMap((file) => {
      const found = resolve(live(file));
      return [
        ...found.all("RuntimeDirectory").map((folder) => `/run/${folder}/`),
        ...found.all("StateDirectory").map((folder) => `/var/lib/${folder}/`),
      ];
    });
    const folders = new Set<string | undefined>();
    const entrypoints = new Set<string>(CLI_ENTRYPOINTS);
    for (const file of services) {
      const found = resolve(live(file));
      // Only the daemon's own user may reload it (searchd/src/serve/peer.rs). Whoever publishes by
      // hand must use that account too.
      expect(found.one("User"), file).toBe("lcb");
      const command = found.one("ExecStart")!;
      const named = [...found.env.values(), found.one("WorkingDirectory")!, command].join(" ");
      for (const [path] of named.matchAll(/\/(?:run|var\/lib)\/\S+/g)) {
        expect(
          owned.some((folder) => path.startsWith(folder)),
          `${file}: ${path}`,
        ).toBe(true);
      }
      if (file !== "lcb-photon.service") folders.add(found.one("WorkingDirectory"));
      // Each tool a unit runs is in the checkout (or pre-bundled from CLI_ENTRYPOINTS), and reads
      // the settings the unit gives it.
      const [tool] = command.match(/src\/\S+\.ts/) ?? [];
      if (tool) expect(existsSync(tool), tool).toBe(true);
      const [, bundled] = command.match(/dist\/(\S+)\.mjs/) ?? [];
      if (bundled) {
        const source = `src/${bundled}.ts`;
        expect(existsSync(source), source).toBe(true);
        expect(entrypoints.has(source), `${file}: ${source} missing from CLI_ENTRYPOINTS`).toBe(
          true,
        );
      }
      for (const [, name] of command.matchAll(/\$\{(\w+)\}/g)) {
        const fromFile =
          name === "FIRST_DAY" && found.all("EnvironmentFile").includes("/etc/lcb/stock/%i.env");
        expect(found.env.has(name!) || fromFile, `${file}: ${name}`).toBe(true);
      }
    }
    expect([...folders]).toEqual(["/opt/localcardboard/current/apps/api"]);
    for (const file of files.filter((one) => one.endsWith(".timer"))) {
      expect(services).toContain(file.replace(".timer", ".service"));
    }
  });

  // Every copy that a script makes with deploy/check/live-unit.sh.
  it("lend a rehearsal copy none of their secrets, folders, sockets or addresses", () => {
    const starter = readFileSync("../../deploy/check/live-unit.sh", "utf8");
    const [, dropped] = starter.match(/printf '%s=\\n' (.*)/)!;
    const always = [
      ...settings(starter.replaceAll(/^ *echo '(.*)'$/gm, "$1")),
      ...dropped!.split(" ").map((key): Setting => [key, ""]),
    ];
    expect(always.map(([key]) => key)).toEqual(
      expect.arrayContaining(["User", "WorkingDirectory", "EnvironmentFile"]),
    );
    const texts = globSync("../../deploy/**/*.sh").toSorted();
    const copies = texts.flatMap((maker) => {
      const text = readFileSync(maker, "utf8");
      const made = /live[-_]unit(?:\.sh)?"? (lcb-[\w-]+@?) .*<<'?UNIT'?\n([\s\S]*?)\nUNIT\n/g;
      const found = [...text.matchAll(made)].map(([, name, given]) => ({
        maker,
        name: name!,
        given: given!,
      }));
      expect(found, maker).toHaveLength(text.match(/live[-_]unit(\.sh)?"? lcb-/g)?.length ?? 0);
      return found;
    });
    expect(copies.map(({ name }) => name)).toEqual([
      "lcb-searchd",
      "lcb-player-api",
      "lcb-stock-check@",
      "lcb-stock-alerts",
      "lcb-player-api",
    ]);
    for (const { maker, name, given } of copies) {
      const found = resolve([...live(`${name}.service`), ...always, ...settings(given)]);
      const where = `${name} in ${maker}`;
      expect(found.one("User"), where).toBe("rehearsal");
      expect(found.one("WorkingDirectory"), where).toBe("/checkout/apps/api");
      const reached = [...found.env.values(), ...found.all("EnvironmentFile")];
      expect(
        reached.filter((value) =>
          /^-?\/(etc|run|var\/lib)\/(lcb|localcardboard)|:\/\/127\./.test(value),
        ),
        where,
      ).toEqual([]);
      expect(found.all("RuntimeDirectory"), where).toEqual([]);
      // The stock tools have one folder in the code. In the box it is the box's own.
      const own = name.startsWith("lcb-stock") ? ["lcb-stock"] : [];
      expect(found.all("StateDirectory"), where).toEqual(own);
    }
  });
});

describe("the contract generator", () => {
  interface Schema {
    $defs?: Record<string, Schema>;
    description?: string;
    type?: unknown;
    properties?: Record<string, Schema>;
  }
  // Every schema that a reply or a request is made of. contract.test.ts checks that the published
  // file is what they generate and that it compiles.
  it("meets no name, key or description that TypeScript would read as something else", () => {
    const roots = [
      ...Object.values(RESPONSES).flatMap((replies) => Object.values<z.ZodType>(replies)),
      deckRequest,
      deckSubmissionHeaders,
      placesRequest,
    ];
    const shapes = new Map<string, Set<string>>();
    let keys = 0;
    const visit = (at: string, value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      const { description, properties } = value as Schema;
      if (typeof description === "string") expect(description, at).not.toMatch(/\*\/|\n/);
      // The generator quotes every key but these.
      for (const key of Object.keys(properties ?? {}).filter((name) => /^\w+$/.test(name))) {
        expect(key, at).toMatch(/^[A-Za-z_]\w*$/);
        keys++;
      }
      for (const [key, one] of Object.entries(value)) visit(`${at}/${key}`, one);
    };
    for (const root of roots) {
      const { $defs = {} } = z.toJSONSchema(root) as Schema;
      for (const [name, schema] of Object.entries($defs)) {
        expect(name).toMatch(/^[A-Z][A-Za-z0-9]*$/);
        // A name for a list would lose its brackets wherever a list of it is written.
        expect(schema.type, name).not.toBe("array");
        shapes.set(name, (shapes.get(name) ?? new Set()).add(JSON.stringify(schema)));
        visit(name, schema);
      }
    }
    expect(shapes.size).toBeGreaterThan(50);
    expect(keys).toBeGreaterThan(150);
    expect([...shapes].filter(([, seen]) => seen.size > 1)).toEqual([]);
  });
});

describe.runIf(hasRealPostgres)("the stock check", () => {
  // Each of these left out in turn. A server's role needs a grant on them, or every check fails.
  it("reads these columns of import_run and no others", async () => {
    const needed = ["id", "source", "status", "started_at", "finished_at", "file_updated_at"];
    needed.push("search_revision", "published_at");
    // Roles belong to the whole server, so this acts as one that every server has.
    const role = sql`pg_database_owner`;
    const [slug, firstDay, directory] = ["no-such-shop", "2999-01-01", tmpdir()];
    await connectForImport().withSession(async (db) => {
      const runsWith = async (columns: string[]) => {
        const names = sql.join(
          columns.map((name) => sql.identifier(name)),
          sql`, `,
        );
        await db.execute(sql`REVOKE ALL ON import_run FROM ${role}`);
        await db.execute(sql`GRANT SELECT (${names}) ON import_run TO ${role}`);
        await db.execute(sql`SET ROLE ${role}`);
        try {
          await checkStock(db, { slug, firstDay, directory, service: () => "unavailable" });
          return true;
        } catch (error) {
          expect((error as Error).cause).toMatchObject({ code: "42501" });
          return false;
        } finally {
          await db.execute(sql`RESET ROLE`);
        }
      };
      await db.execute(sql`GRANT SELECT ON shop, stock_arrival TO ${role}`);
      try {
        expect(await runsWith(needed)).toBe(true);
        for (const one of needed) {
          expect(await runsWith(needed.filter((name) => name !== one)), one).toBe(false);
        }
      } finally {
        await db.execute(sql`REVOKE ALL ON shop, stock_arrival, import_run FROM ${role}`);
      }
    });
  });
});

describe("a card's reply", () => {
  let database: TestDatabase;
  let cardKey: string;
  let printing: string;

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetScryfall(database);
    await resetShops(database);
    await loadShops(database.db, testShops);
    const line = searchLine("Lightning Bolt", "m11");
    await loadPrintings(database, [line]);
    ({ id: printing, oracle_id: cardKey } = JSON.parse(line) as { id: string; oracle_id: string });
  });
  afterAll(async () => {
    await resetShops(database);
    await resetScryfall(database);
    await database.close();
  });

  const ask = async (card: string, params: Record<string, string> = {}) => {
    const address = `https://api.test/api/cards/${card}?${new URLSearchParams(params)}`;
    const { response } = await answerCard(database.db, new Request(address), { cardKey: card });
    return (await response.json()) as CardFound | { ok: false; refusal: string };
  };

  // Everything the website can send: each ID as it should be, in capitals, cut short or made up,
  // and each other setting there or not. 4 x 5 x 5 x 3 = 300 links. A normal run leaves out the
  // page sizes: 100 links.
  it("is a bad request exactly when the ID of the card or the printing is damaged", async () => {
    const forms = (id: string) => [id, id.toUpperCase(), id.slice(0, 18), "x"];
    let links = 0;
    for (const card of forms(cardKey)) {
      for (const one of [undefined, ...forms(printing)]) {
        for (const cursor of [undefined, ...forms(printing)]) {
          for (const pageSize of full ? [undefined, "1", "48"] : ["48"]) {
            const given = { printing: one, cursor, pageSize };
            const params = Object.entries(given).filter((entry): entry is Setting => !!entry[1]);
            const reply = await ask(card, Object.fromEntries(params));
            const damaged = card.length !== 36 || (one !== undefined && one.length !== 36);
            const refusal = "refusal" in reply ? reply.refusal : undefined;
            expect(refusal === "bad-request", JSON.stringify({ card, ...given })).toBe(damaged);
            links++;
          }
        }
      }
    }
    expect(links).toBe(full ? 300 : 100);
  });
});
