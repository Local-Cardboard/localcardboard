import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { publishImports } from "@/db/publish-search";
import { MESSAGES } from "@/db/search/daemon-connection";
import { search } from "@/db/search/engine";
import { suggest } from "@/db/search/suggest";
import { runSnapshot } from "@/tools/searchd-snapshot";
import type { TestDatabase } from "./db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  openDaemonDatabase,
  SOL_RING_HERE,
  startSearchDaemon,
  verified,
  waitingOnStockLine,
  withSilentDaemon,
  type RunningDaemon,
} from "./search-daemon-fixture";

const daemonAvailability = daemonTestGate("test/search-publication.test.ts");

// Persistent warm tsx child pool for src/db/publish-search.ts so tests avoid ~37 cold Node+tsx
// boots while keeping publish-search in a separate process (required when tests hold Postgres
// table locks while buildSnapshot runs spawnSync).
const PUBLISH_DRIVER = `
import { createInterface } from "node:readline";
import { format } from "node:util";
const { runPublishCli } = await import(process.env.TOOL);
const writeReply = process.stdout.write.bind(process.stdout);
let outLines = [];
console.log = (...args) => outLines.push(format(...args));
let seq = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { args, env } = JSON.parse(line);
  const marker = "__LCB_STDERR_END_" + (++seq) + "__\\n";
  outLines = [];
  for (const key of Object.keys(process.env)) {
    if (!(key in env)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(env)) {
    process.env[key] = value;
  }
  process.exitCode = 0;
  await runPublishCli(args);
  const code = process.exitCode ?? 0;
  const stdout = outLines.length ? outLines.join("\\n") + "\\n" : "";
  process.stderr.write(marker);
  writeReply(JSON.stringify({ code, stdout, marker }) + "\\n");
}
process.exitCode = 0;`;

interface DriverWorker {
  run(
    args: string[],
    env: Record<string, string>,
  ): Promise<{ code: number; stdout: string; stderr: string }>;
  stop(): Promise<void>;
}

function createPublishPool() {
  const driverDir = mkdtempSync(join(tmpdir(), "lcb-publish-driver-"));
  const driverPath = join(driverDir, "driver.mjs");
  writeFileSync(driverPath, PUBLISH_DRIVER);
  const toolUrl = pathToFileURL("src/db/publish-search.ts").href;
  const all: DriverWorker[] = [];
  const idle: DriverWorker[] = [];

  const spawnWorker = (): DriverWorker => {
    const child = spawn(process.execPath, ["--import", "tsx", driverPath], {
      env: { ...process.env, TOOL: toolUrl },
    });
    let stderrBuf = "";
    let waitMarker: { marker: string; resolve: (chunk: string) => void } | undefined;
    const drainStderr = () => {
      if (!waitMarker) return;
      const idx = stderrBuf.indexOf(waitMarker.marker);
      if (idx === -1) return;
      const captured = stderrBuf.slice(0, idx);
      stderrBuf = stderrBuf.slice(idx + waitMarker.marker.length);
      const { resolve } = waitMarker;
      waitMarker = undefined;
      resolve(captured);
    };
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderrBuf += chunk;
      drainStderr();
    });
    const readStderrUntil = (marker: string) =>
      new Promise<string>((resolve) => {
        waitMarker = { marker, resolve };
        drainStderr();
      });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const worker: DriverWorker = {
      async run(args, env) {
        child.stdin.write(`${JSON.stringify({ args, env })}\n`);
        const line = await lines.next();
        if (line.done) throw new Error(`The publish driver stopped: ${stderrBuf}`);
        const { code, stdout, marker } = JSON.parse(line.value) as {
          code: number;
          stdout: string;
          marker: string;
        };
        const stderr = await readStderrUntil(marker);
        return { code, stdout, stderr };
      },
      async stop() {
        child.stdin.end();
        if (child.exitCode === null) await once(child, "exit");
      },
    };
    all.push(worker);
    return worker;
  };

  return {
    async run(args: string[]): Promise<{ stdout: string; stderr: string }> {
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined) env[key] = value;
      }
      const worker = idle.pop() ?? spawnWorker();
      try {
        const result = await worker.run(args, env);
        if (result.code !== 0) {
          throw Object.assign(new Error(result.stderr || `publish exited ${result.code}`), {
            code: result.code,
            stdout: result.stdout,
            stderr: result.stderr,
          });
        }
        return { stdout: result.stdout, stderr: result.stderr };
      } finally {
        idle.push(worker);
      }
    },
    async stop() {
      await Promise.all(all.map((worker) => worker.stop()));
      rmSync(driverDir, { force: true, recursive: true });
    },
  };
}

describe.skipIf(daemonAvailability.skip)(
  "with a daemon serving a snapshot of the test database",
  () => {
    let database: TestDatabase;
    let running: RunningDaemon;
    let publishPool: ReturnType<typeof createPublishPool>;

    beforeAll(async () => {
      const binary = daemonAvailability.requireBinary();
      database = await openDaemonDatabase();
      running = await startSearchDaemon(binary, "lcb-search-publication-");
      publishPool = createPublishPool();
    });

    afterAll(async () => {
      try {
        await publishPool?.stop();
        await running?.stop();
      } finally {
        await closeDaemonDatabase(database);
      }
    });

    beforeEach(async () => {
      await verified(database, running.checkedGeneration());
      vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
      vi.stubEnv("NODE_COMPILE_CACHE", join(running.folder, "compile-cache"));
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    describe("search publication", () => {
      const state = () =>
        database.rows(
          sql`SELECT revision, full_revision, published_revision FROM search_publication`,
        );
      const pending = [{ revision: "8", full_revision: "7", published_revision: "7" }];
      const publishArgs = (...args: string[]) => [
        "--out",
        running.snapshot,
        "--socket",
        running.socket,
        "--binary",
        running.binary,
        ...args,
      ];
      const publish = (...args: string[]) => publishPool.run(publishArgs(...args));
      const publishCli = (...args: string[]) =>
        promisify(execFile)(process.execPath, [
          "--import",
          "tsx",
          "src/db/publish-search.ts",
          ...publishArgs(...args),
        ]);

      beforeEach(async () => {
        await database.db.execute(sql`UPDATE search_publication SET revision = 8`);
      });

      it("leaves publication disabled without a target and refuses incomplete settings", async () => {
        vi.stubEnv("LCB_SEARCH_SNAPSHOT", "");
        await expect(publishImports(running.binary)).rejects.toThrow(/set both/);
        vi.stubEnv("LCB_SEARCH_SOCKET", "");
        expect(await publishImports(running.binary)).toBeUndefined();
        vi.stubEnv("LCB_SEARCH_SNAPSHOT", running.snapshot);
        await expect(publishImports(running.binary)).rejects.toThrow(/set both/);
        expect(await state()).toEqual(pending);
      });

      it("rejects the old generation when a previous publisher advances only the revision", async () => {
        await database.db.execute(sql`UPDATE search_publication SET published_revision = 8`);
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/publication/);
        await expect(suggest(database.db, "sol ring")).rejects.toThrow(/publication/);
        expect(JSON.parse((await publish()).stdout)).toMatchObject({
          revision: "8",
          refresh: "full",
          pending: false,
        });
        expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
      });

      it("holds a full build until allowed, then publishes stock automatically", async () => {
        vi.stubEnv("LCB_SEARCH_SNAPSHOT", running.snapshot);
        vi.stubEnv("LCB_SEARCH_FULL_BUILD", "");
        await database.db.execute(sql`UPDATE search_publication SET full_revision = 8`);
        await expect(publishImports(running.binary)).rejects.toThrow(/full build held/);
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/pending/);
        vi.stubEnv("LCB_SEARCH_FULL_BUILD", "allow");
        expect(await publishImports(running.binary)).toMatchObject({
          revision: "8",
          refresh: "full",
        });
        vi.stubEnv("LCB_SEARCH_FULL_BUILD", "");
        await database.db.execute(sql`UPDATE search_publication SET revision = 9`);
        expect(await publishImports(running.binary)).toMatchObject({
          revision: "9",
          refresh: "stock",
        });
        expect(await publishImports(running.binary)).toEqual({ status: "idle" });
        expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
      });

      it("publishes stock once and verifies the generation on disk and on the socket", async () => {
        const before = await running.ask({ op: "stats" });
        const { stdout } = await publish();
        const after = await running.ask({ op: "stats" });
        expect(after.builtAtMs).toBe(before.builtAtMs);
        expect(after.generation).not.toBe(before.generation);
        expect(running.checkedGeneration()).toBe(after.generation);
        expect((await running.ask({ op: "reload" })).generation).toBe(after.generation);
        expect(JSON.parse(stdout)).toMatchObject({
          revision: "8",
          refresh: "stock",
          generation: after.generation,
        });
        expect(await state()).toEqual([
          { revision: "8", full_revision: "7", published_revision: "8" },
        ]);
        expect(JSON.parse((await publish()).stdout)).toMatchObject({ status: "idle" });
        expect((await running.ask({ op: "ping" })).generation).toBe(after.generation);
      });

      // lcb-verify.sh records its first snapshot itself, so that publishing doesn't build it again.
      it.each([
        { start: "an import waits", published: 7 },
        { start: "nothing was ever published", published: 0 },
      ])(
        "leaves the rows that lcb-verify.sh's own record does when $start",
        async ({ published }) => {
          const script = readFileSync("src/tools/lcb-verify.sh", "utf8");
          const record = /in_db -c "(UPDATE search_publication SET published_revision[^"]+)"/.exec(
            script,
          );
          expect(record, "the UPDATE in lcb-verify.sh").not.toBeNull();
          const was = published ? running.checkedGeneration() : "";
          const begin = async () => {
            await database.rows(sql`DELETE FROM import_run WHERE source = 'route-test'`);
            await database.rows(sql`INSERT INTO import_run
            (source, status, started_at, finished_at, search_revision, counts)
            SELECT 'route-test', 'succeeded', now(), now(), revision, '{}'
            FROM generate_series(7, 8) revision`);
            await database.rows(sql`DELETE FROM search_publication`);
            await database.rows(sql`INSERT INTO search_publication
              (id, revision, full_revision, published_revision, generation)
              VALUES (1, 8, 7, ${published}, NULLIF(${was}, ''))`);
          };
          // Whole rows, so a column added later is compared too. Only the time of day may differ.
          const left = () =>
            database.rows(sql`SELECT to_jsonb(p) AS row FROM search_publication p
            UNION ALL (SELECT to_jsonb(r) - 'id' - 'started_at' - 'finished_at'
              || jsonb_build_object('published_at', r.published_at IS NOT NULL)
              FROM import_run r WHERE source = 'route-test' ORDER BY search_revision)`);
          try {
            await begin();
            const { generation } = JSON.parse((await publish()).stdout) as { generation: string };
            const byPublisher = await left();
            await begin();
            const values: Record<string, string> = {
              pub_rev: "8",
              pub_pub: String(published),
              pub_gen: was,
              served: generation,
            };
            await database.rows(
              sql.raw(record![1]!.replace(/\$(\w+)/g, (_, name: string) => values[name]!)),
            );
            expect(await left()).toEqual(byPublisher);
          } finally {
            await database.rows(sql`DELETE FROM import_run WHERE source = 'route-test'`);
          }
        },
      );

      it("keeps a standby on the installed file for stock and full builds, and repairs it on idle", async () => {
        const standby = await startSearchDaemon(running.binary, "lcb-standby-");
        try {
          await standby.ask({ op: "reload", path: running.snapshot });
          vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standby.socket);
          const stock = JSON.parse((await publish()).stdout);
          expect(stock.refresh).toBe("stock");
          expect((await standby.ask({ op: "ping" })).generation).toBe(stock.generation);
          await database.db.execute(
            sql`UPDATE search_publication SET revision = 9, full_revision = 9`,
          );
          vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "");
          const full = JSON.parse((await publish()).stdout);
          expect(full.refresh).toBe("full");
          expect((await standby.ask({ op: "ping" })).generation).toBe(stock.generation);
          vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standby.socket);
          expect(JSON.parse((await publish()).stdout)).toMatchObject({ status: "idle" });
          expect((await standby.ask({ op: "ping" })).generation).toBe(full.generation);
          vi.stubEnv("LCB_SEARCH_SOCKET", `@offline-${process.pid}`);
          expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
          expect(await suggest(database.db, "sol ring")).toMatchObject({
            mode: "name",
            names: expect.arrayContaining([expect.objectContaining({ name: "Sol Ring" })]),
          });
        } finally {
          await standby.stop();
        }
      }, 15_000);

      it("repairs a reader left on a deleted candidate after an interrupted publication", async () => {
        const standby = await startSearchDaemon(running.binary, "lcb-repair-");
        try {
          await standby.ask({ op: "reload", path: running.snapshot });
          vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standby.socket);
          await running.ask({ op: "reload", path: standby.snapshot });
          rmSync(standby.snapshot);
          await database.db.execute(sql`UPDATE search_publication SET revision = 7`);
          const { stdout, stderr } = await publish();
          expect(JSON.parse(stdout)).toEqual({ status: "idle" });
          expect((await running.ask({ op: "ping" })).generation).toBe(running.checkedGeneration());
          expect(stderr).toBe("");
          expect((await running.ask({ op: "reload" })).generation).toBe(
            running.checkedGeneration(),
          );
        } finally {
          await running.ask({ op: "reload", path: running.snapshot });
          await standby.stop();
        }
      });

      it("brings a primary that missed the first probe up to date in the same run", async () => {
        const before = running.checkedGeneration();
        let first = true;
        let loaded: string | undefined;
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", running.socket);
        await withSilentDaemon(
          undefined,
          async () => {
            const { stdout } = await publish("--socket", process.env.LCB_SEARCH_SOCKET!);
            expect(JSON.parse(stdout)).toMatchObject({ refresh: "stock" });
            expect(loaded).toBe(running.checkedGeneration());
          },
          {
            ping: () => {
              if (!first) return { generation: before };
              first = false;
              return { ok: false, error: "unavailable" };
            },
            reload: (path: string) => {
              loaded = running.checkedGeneration(path);
              return { generation: loaded };
            },
          },
        );
      });

      it("sends only the installed file to the standby when the primary is current", async () => {
        const before = running.checkedGeneration();
        const paths: string[] = [];
        await withSilentDaemon(
          undefined,
          async () => {
            vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", process.env.LCB_SEARCH_SOCKET);
            vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
            expect(JSON.parse((await publish()).stdout)).toMatchObject({ refresh: "stock" });
            expect(paths).toEqual([running.snapshot]);
          },
          {
            ping: { generation: before },
            reload: (path: string) => {
              paths.push(path);
              return { generation: running.checkedGeneration(path) };
            },
          },
        );
      });

      it("says to restart a daemon from another release, which may keep damaged card data", async () => {
        const installed = () => ({
          generation: running.checkedGeneration(),
          messages: MESSAGES - 1,
        });
        await withSilentDaemon(
          undefined,
          async () => {
            vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", process.env.LCB_SEARCH_SOCKET);
            vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
            const { stdout, stderr } = await publish();
            expect(JSON.parse(stdout)).toMatchObject({ refresh: "stock" });
            expect(stderr.match(/is from another release .* Restart it\./g)).toHaveLength(1);
          },
          { ping: installed, reload: installed },
        );
      });

      it("refuses promotion when the standby matches the record but the file is missing", async () => {
        const saved = join(running.folder, "saved");
        const absent = `@absent-${process.pid}`;
        vi.stubEnv("LCB_SEARCH_SOCKET", absent);
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", running.socket);
        renameSync(running.snapshot, saved);
        try {
          await expect(publish("--socket", absent)).rejects.toThrow(/standby/);
          expect(existsSync(running.snapshot)).toBe(false);
          expect(await state()).toMatchObject([{ revision: "8", published_revision: "7" }]);
        } finally {
          renameSync(saved, running.snapshot);
        }
      });

      it("publishes through the standby when the primary is down", async () => {
        const absent = `@absent-${process.pid}`;
        vi.stubEnv("LCB_SEARCH_SOCKET", absent);
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", running.socket);
        vi.stubEnv("LCB_SEARCH_SNAPSHOT", running.snapshot);
        const result = await publishImports(running.binary);
        expect(result).toMatchObject({ revision: "8", refresh: "stock", pending: false });
        expect((await running.ask({ op: "ping" })).generation).toBe(running.checkedGeneration());
        expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
      });

      it("leaves a standby on an unrelated file alone when the primary is down", async () => {
        const other = await startSearchDaemon(running.binary, "lcb-unrelated-");
        const before = other.checkedGeneration();
        const absent = `@absent-${process.pid}`;
        vi.stubEnv("LCB_SEARCH_SOCKET", absent);
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", other.socket);
        try {
          await expect(publish("--socket", absent)).rejects.toThrow(/standby/);
          expect((await other.ask({ op: "ping" })).generation).toBe(before);
          expect(await state()).toMatchObject([{ revision: "8", published_revision: "7" }]);
        } finally {
          await other.stop();
        }
      });

      it("warns without undoing the publication or exposing a missing standby address", async () => {
        const absent = `@absent-${process.pid}`;
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", absent);
        const { stdout, stderr } = await publish();
        expect(stderr).toContain("standby");
        expect(stderr).not.toContain(absent);
        expect(JSON.parse(stdout)).toMatchObject({ revision: "8", pending: false });
        expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
      });

      it.each(["missing", "damaged", "different"] as const)(
        "builds in full when the base is %s",
        async (base) => {
          const before = await running.ask({ op: "stats" });
          rmSync(running.snapshot);
          if (base === "damaged") writeFileSync(running.snapshot, "old format");
          if (base === "different")
            expect(runSnapshot(["--binary", running.binary, "--out", running.snapshot])).toBe(0);
          const { stdout } = await publish();
          const after = await running.ask({ op: "stats" });
          expect(JSON.parse(stdout)).toMatchObject({
            refresh: "full",
            generation: after.generation,
          });
          expect(after.builtAtMs).not.toBe(before.builtAtMs);
          expect(running.checkedGeneration()).toBe(after.generation);
        },
      );

      describe("with one byte of the snapshot changed", () => {
        // A copy of the snapshot with a byte of `section` changed: its first, or the last of `text`.
        const damagedCopy = (section: string, text: string) => {
          const bytes = readFileSync(running.snapshot);
          const directory = JSON.parse(bytes.toString("utf8", 16, 16 + bytes.readUInt32LE(8))) as {
            sections: Record<string, { offset: number; len: number }>;
          };
          const { offset, len } = directory.sections[section]!;
          const at = bytes.indexOf(text, offset) + Math.max(text.length - 1, 0);
          expect(at).toBeGreaterThanOrEqual(offset);
          expect(at).toBeLessThan(offset + len);
          bytes[at]! ^= 1;
          const copy = join(running.folder, "damaged");
          writeFileSync(copy, bytes);
          return copy;
        };
        // Takes the snapshot's place as a new file, so the daemon keeps the bytes it mapped.
        const damageSnapshot = (section: string, text = "") =>
          renameSync(damagedCopy(section, text), running.snapshot);
        // Changes the file itself without cutting it short, so a daemon that maps it serves the damage.
        const damageInPlace = (path = running.snapshot) =>
          writeFileSync(path, readFileSync(damagedCopy("row.json", '"Sol Ring')), { flag: "r+" });
        const names = async () => {
          const found = await search(database.db, SOL_RING_HERE);
          return found.ok ? found.cards.map((card) => card.name) : found;
        };
        const fullCheck = () =>
          spawnSync(running.binary, ["check", "--snapshot", running.snapshot], {
            encoding: "utf8",
          });
        const saved = () => join(running.folder, "saved");
        const importStock = async (revision: number) => {
          await database.db.execute(sql`UPDATE search_publication SET revision = ${revision}`);
          vi.stubEnv("LCB_SEARCH_SNAPSHOT", running.snapshot);
          vi.stubEnv("LCB_SEARCH_FULL_BUILD", "");
          expect(await publishImports(running.binary)).toMatchObject({ refresh: "stock" });
        };

        beforeEach(async () => {
          copyFileSync(running.snapshot, saved());
          await running.ask({ op: "reload", path: running.snapshot, whole: true });
        });

        // A failed test leaves the damaged file in place, which would fail every test after it.
        afterEach(async () => {
          if (fullCheck().status !== 0) renameSync(saved(), running.snapshot);
          rmSync(saved(), { force: true });
          await running.ask({ op: "reload", path: running.snapshot, whole: true });
        });

        it("publishes nothing when the copied card part is damaged, and keeps a snapshot that a daemon can start from", async () => {
          const before = running.checkedGeneration();
          const copy = damagedCopy("str.bytes", "");
          const misread = join(running.folder, "misread.sh");
          writeFileSync(
            misread,
            `#!/bin/sh
if [ "$1" = update-stock ]; then
  for last; do [ "$previous" = --snapshot ] && mv "${copy}" "$last"; previous=$last; done
fi
exec "${running.binary}" "$@"
`,
            { mode: 0o755 },
          );
          await expect(publish("--binary", misread)).rejects.toMatchObject({
            stderr: expect.stringContaining("section str.bytes fails its checksum"),
          });
          expect(existsSync(copy)).toBe(false);
          expect(await state()).toEqual(pending);
          expect(running.checkedGeneration()).toBe(before);
          expect((await running.ask({ op: "ping" })).generation).toBe(before);
          expect(JSON.parse((await publish()).stdout)).toMatchObject({
            revision: "8",
            refresh: "stock",
          });
        });

        // The changed metadata still reads as JSON, so only its checksum shows the damage.
        it.each([
          { section: "str.bytes", text: "" },
          { section: "meta_json", text: '"is|:|split' },
        ])(
          "holds a stock refresh of a file whose $section is damaged until a run that may build in full replaces it",
          async ({ section, text }) => {
            vi.stubEnv("LCB_SEARCH_SNAPSHOT", running.snapshot);
            vi.stubEnv("LCB_SEARCH_FULL_BUILD", "");
            damageSnapshot(section, text);
            for (let attempt = 0; attempt < 2; attempt++) {
              await expect(publishImports(running.binary)).rejects.toThrow(
                /fails its checksum\. Run searchd:publish in a quiet window/,
              );
              expect(await state()).toEqual(pending);
            }
            const { stdout, stderr } = await publish();
            expect(stderr).toContain(
              `${running.snapshot} fails lcb-search check: section ${section} fails its checksum`,
            );
            expect(JSON.parse(stdout)).toMatchObject({ revision: "8", refresh: "full" });
            expect(running.checkedGeneration()).toBe(
              (await running.ask({ op: "ping" })).generation,
            );
            expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
          },
          15_000,
        );

        it.each([
          { waiting: "stock waits", revision: 8 },
          { waiting: "nothing waits", revision: 7 },
        ])(
          "stops a daemon serving the damaged file when $waiting",
          async ({ revision }) => {
            await database.db.execute(sql`UPDATE search_publication SET revision = 7`);
            damageInPlace();
            expect(await names()).toEqual(["Sol Rinf"]);
            await database.db.execute(sql`UPDATE search_publication SET revision = ${revision}`);
            expect(JSON.parse((await publish()).stdout)).toMatchObject({ refresh: "full" });
            expect(await names()).toEqual(["Sol Ring"]);
          },
          15_000,
        );

        // A stock refresh replaces the file, and the daemon keeps the card data it mapped before.
        it.each([
          { result: { status: "idle" }, revision: 8 },
          { result: { refresh: "stock" }, revision: 9 },
        ])(
          "stops both daemons serving damage from a file already replaced, in a run that ends $result",
          async ({ result, revision }) => {
            const replaced = join(running.folder, "replaced");
            linkSync(running.snapshot, replaced);
            const standby = await startSearchDaemon(running.binary, "lcb-replaced-standby-");
            const both = async () => {
              const primary = await names();
              vi.stubEnv("LCB_SEARCH_SOCKET", `@offline-${process.pid}`);
              const other = await names();
              vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
              return [primary, other];
            };
            try {
              await standby.ask({ op: "reload", path: running.snapshot, whole: true });
              vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standby.socket);
              await importStock(8);
              damageInPlace(replaced);
              expect(fullCheck().status).toBe(0);
              expect(await both()).toEqual([["Sol Rinf"], ["Sol Rinf"]]);
              await database.db.execute(sql`UPDATE search_publication SET revision = ${revision}`);
              expect(JSON.parse((await publish()).stdout)).toMatchObject(result);
              expect(await both()).toEqual([["Sol Ring"], ["Sol Ring"]]);
            } finally {
              rmSync(replaced);
              await standby.stop();
            }
          },
          15_000,
        );

        it.each([{ standby: "hears of the repair" }, { standby: "misses the repair" }])(
          "stops a standby serving the damaged file when it $standby",
          async ({ standby: hears }) => {
            await database.db.execute(sql`UPDATE search_publication SET revision = 7`);
            const standby = await startSearchDaemon(running.binary, "lcb-damaged-standby-");
            try {
              await standby.ask({ op: "reload", path: running.snapshot, whole: true });
              damageInPlace();
              const heard = hears === "hears of the repair";
              vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", heard ? standby.socket : "");
              expect(JSON.parse((await publish()).stdout)).toMatchObject({ refresh: "full" });
              vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standby.socket);
              if (!heard) await importStock(8);
              vi.stubEnv("LCB_SEARCH_SOCKET", `@offline-${process.pid}`);
              expect(await names()).toEqual(["Sol Ring"]);
            } finally {
              await standby.stop();
            }
          },
          15_000,
        );

        it("says a check that was killed didn't finish, not that the file fails it", async () => {
          const killed = join(running.folder, "killed.sh");
          writeFileSync(
            killed,
            `#!/bin/sh
if [ "$1" = check ]; then kill -KILL $$; fi
exec "${running.binary}" "$@"
`,
            { mode: 0o755 },
          );
          const { stdout, stderr } = await publish("--binary", killed);
          expect(stderr).toContain("didn't finish (SIGKILL). It needs a full build.");
          expect(stderr).not.toContain("fails");
          expect(JSON.parse(stdout)).toMatchObject({ refresh: "full" });
        });

        it("replaces a damaged file on a manual run even when nothing is pending", async () => {
          await database.db.execute(sql`UPDATE search_publication SET revision = 7`);
          expect(JSON.parse((await publish()).stdout)).toEqual({ status: "idle" });
          damageSnapshot("str.bytes");
          expect(fullCheck().stderr).toContain("section str.bytes fails its checksum");
          expect(JSON.parse((await publish()).stdout)).toMatchObject({
            revision: "7",
            refresh: "full",
          });
          expect(running.checkedGeneration()).toBe((await running.ask({ op: "ping" })).generation);
          expect(JSON.parse((await publish()).stdout)).toEqual({ status: "idle" });
        }, 15_000);
      });

      it.each(["stock", "full"] as const)(
        "excludes another publisher and leaves a later %s change pending",
        async (later) => {
          const first = later === "stock" ? "full" : "stock";
          if (first === "full")
            await database.db.execute(sql`UPDATE search_publication SET published_revision = 6`);
          const other = postgres(process.env.DATABASE_URL!, { max: 1 });
          let runningPublish: ReturnType<typeof publish> | undefined;
          try {
            await other.begin(async (tx) => {
              await tx.unsafe("LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE");
              runningPublish = publish();
              await waitingOnStockLine(tx, runningPublish);
              if (later === "stock") {
                const lock = ["-n", `${running.snapshot}.lock`, "true"];
                expect(spawnSync("flock", lock).status).toBe(1);
                await expect(publish()).rejects.toThrow(/another search publisher/);
              }
              await database.db.execute(
                sql`UPDATE search_publication SET revision = 9, full_revision = ${later === "full" ? 9 : 7}`,
              );
            });
          } finally {
            await other.end();
          }
          const published = await runningPublish;
          expect(JSON.parse(published!.stdout)).toMatchObject({
            revision: "8",
            refresh: first,
            pending: true,
          });
          expect(await state()).toEqual([
            { revision: "9", full_revision: later === "full" ? "9" : "7", published_revision: "8" },
          ]);
          expect(JSON.parse((await publish()).stdout)).toMatchObject({
            revision: "9",
            refresh: later,
            pending: false,
          });
        },
        15_000,
      );

      it("lets the site's daemon answer until a release has published to a file of its own", async () => {
        await database.db.execute(sql`UPDATE search_publication SET revision = 7`);
        const before = running.checkedGeneration();
        const fresh = await startSearchDaemon(running.binary, "lcb-release-");
        const next = join(running.folder, "next.lcb-snap.bin");
        const other = postgres(process.env.DATABASE_URL!, { max: 1 });
        try {
          await fresh.ask({ op: "reload", path: running.snapshot });
          let release: ReturnType<typeof publish> | undefined;
          await other.begin(async (tx) => {
            await tx.unsafe("LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE");
            vi.stubEnv("LCB_SEARCH_SOCKET", fresh.socket);
            release = publish("--out", next, "--socket", fresh.socket);
            vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
            await waitingOnStockLine(tx, release);
            expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
          });
          const { refresh, generation } = JSON.parse((await release!).stdout);
          expect(refresh).toBe("full");
          expect(running.checkedGeneration()).toBe(before);
          await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/published generation/);
          renameSync(next, running.snapshot);
          expect((await running.ask({ op: "reload" })).generation).toBe(generation);
          expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
          expect(JSON.parse((await publish()).stdout)).toEqual({ status: "idle" });
        } finally {
          await other.end();
          await fresh.stop();
        }
      }, 15_000);

      it("leaves a committed revision pending if killed after reload and before acknowledgement", async () => {
        const before = running.checkedGeneration();
        const fail = join(running.folder, "interrupt.sh");
        writeFileSync(
          fail,
          `#!/bin/sh
if [ "$1" = check ]; then exec "${running.binary}" "$@"; fi
"${running.binary}" "$@" || exit 1
kill -KILL "$PPID"
`,
          { mode: 0o755 },
        );
        vi.stubEnv("TMPDIR", running.folder);
        await expect(publishCli("--binary", fail)).rejects.toMatchObject({ signal: "SIGKILL" });
        expect((await running.ask({ op: "ping" })).generation).not.toBe(before);
        expect(running.checkedGeneration()).toBe(before);
        expect(await state()).toEqual(pending);
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/pending/);
        await expect(suggest(database.db, "sol")).rejects.toThrow(/pending/);
        expect(JSON.parse((await publishCli()).stdout)).toMatchObject({
          revision: "8",
          pending: false,
        });
        expect(running.checkedGeneration()).toBe((await running.ask({ op: "ping" })).generation);
        const leftovers = readdirSync(running.folder).filter(
          (name) => name.includes(".publish") || name.startsWith("lcb-snapshot-plan-"),
        );
        expect(leftovers).toEqual([]);
      }, 15_000);

      it("uses the filesystem parent for the build, lock and permanent reload", async () => {
        const aliases = join(running.folder, "aliases");
        const current = join(aliases, "current");
        const release = join(running.folder, "release");
        const other = join(aliases, "search.lcb-snap.bin.publish");
        const saved = join(other, "snapshot");
        mkdirSync(other, { recursive: true });
        mkdirSync(release);
        symlinkSync(release, current);
        writeFileSync(saved, "keep");
        await database.db.execute(sql`UPDATE search_publication SET full_revision = revision`);
        try {
          const result = await publish("--out", `${current}/../search.lcb-snap.bin`);
          const generation = running.checkedGeneration();
          expect(JSON.parse(result.stdout)).toMatchObject({ generation, refresh: "full" });
          expect((await running.ask({ op: "reload" })).generation).toBe(generation);
          expect(readFileSync(saved, "utf8")).toBe("keep");
          expect(readdirSync(other)).toEqual(["snapshot"]);
        } finally {
          rmSync(aliases, { recursive: true });
          rmSync(release, { recursive: true });
        }
      });

      it("refuses a symlink in place of the snapshot", async () => {
        const alias = join(running.folder, "alias");
        symlinkSync(running.snapshot, alias);
        const before = running.checkedGeneration();
        await expect(publish("--out", alias)).rejects.toThrow(/not a snapshot file/);
        expect(running.checkedGeneration()).toBe(before);
        expect((await running.ask({ op: "ping" })).generation).toBe(before);
      });

      it("retries after interrupted setup and cleanup without touching unrelated files", async () => {
        const prefix = join(running.folder, ".search.lcb-snap.bin.publish-");
        const empty = mkdtempSync(prefix);
        const foreign = mkdtempSync(prefix);
        const interrupted = mkdtempSync(prefix);
        writeFileSync(join(foreign, "owner"), "different owner");
        writeFileSync(join(foreign, "snapshot"), "keep");
        linkSync(`${running.snapshot}.lock`, join(interrupted, "owner"));
        mkdirSync(join(interrupted, "build"));
        writeFileSync(join(interrupted, "build", "snapshot.lock"), "");
        try {
          expect(JSON.parse((await publish()).stdout)).toMatchObject({ revision: "8" });
          expect(existsSync(interrupted)).toBe(false);
          expect(readdirSync(empty)).toEqual([]);
          expect(readFileSync(join(foreign, "snapshot"), "utf8")).toBe("keep");
        } finally {
          for (const path of [empty, foreign, interrupted]) {
            rmSync(path, { recursive: true, force: true });
          }
        }
      });

      it("will not acknowledge an unconfigured socket even when the daemon is live", async () => {
        const before = running.checkedGeneration();
        vi.stubEnv("LCB_SEARCH_SOCKET", undefined);
        await expect(publish()).rejects.toThrow(/LCB_SEARCH_SOCKET/);
        expect(running.checkedGeneration()).toBe(before);
        expect((await running.ask({ op: "ping" })).generation).toBe(before);
        expect(await state()).toEqual(pending);
      });

      it("keeps the file and pending revision on a failed build or wrong socket", async () => {
        const before = running.checkedGeneration();
        await expect(publish("--binary", "/bin/false")).rejects.toThrow(/build or reload failed/);
        await expect(publish("--socket", "@wrong")).rejects.toThrow(/LCB_SEARCH_SOCKET/);
        expect(running.checkedGeneration()).toBe(before);
        expect(await state()).toEqual(pending);
      });

      it.each(["refusal", "wrong reload generation", "wrong serving generation"])(
        "keeps the last file and pending revision after a %s",
        async (failure) => {
          const before = running.checkedGeneration();
          let serving = before;
          await withSilentDaemon(
            undefined,
            async () => {
              await expect(publish("--socket", process.env.LCB_SEARCH_SOCKET!)).rejects.toThrow(
                failure === "refusal" ? /refused the reload/ : /did not confirm generation/,
              );
            },
            {
              ping: () => ({ generation: serving }),
              reload: (path: string) => {
                if (failure === "refusal") return { ok: false, error: "refused" };
                const generation = running.checkedGeneration(path);
                if (failure === "wrong serving generation") return { generation };
                serving = generation;
                return { generation: "f".repeat(64) };
              },
            },
          );
          expect(running.checkedGeneration()).toBe(before);
          expect(await state()).toEqual(pending);
        },
      );
    });
  },
);
