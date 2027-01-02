import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { recordShopClick } from "@/db/clicks";
import { recordSearchChange, searchPublicationStatus } from "@/db/import-run";
import { causeWithCode } from "@/db/query";
import { readCardFreshness, readSearchFreshness, readShopsFreshness } from "@/db/response-cache";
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
import { checkStock } from "@/tools/check-stock";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { worktreeRoot } from "./git-fixture";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { importSnapshot, setListLines, testShops } from "./search-fixtures";

const REPO = worktreeRoot(join(import.meta.dirname, ".."));
const LIVE_DIR = join(REPO, "deploy/live");
const POSTGRES_SETUP_SH = join(LIVE_DIR, "postgres-setup.sh");
const BACKUP_SH = join(LIVE_DIR, "backup.sh");
const GRANTS_SQL = join(LIVE_DIR, "grants.sql");
const BACKUP_SERVICE = join(LIVE_DIR, "lcb-backup.service");
const BACKUP_TIMER = join(LIVE_DIR, "lcb-backup.timer");
const CHECKOUT_DRIZZLE_DIR = join(REPO, "apps/api/drizzle");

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

const isInsufficientPrivilege = (error: unknown): boolean =>
  causeWithCode(error, "42501") !== undefined;

async function expectRefused(work: () => Promise<unknown>, label: string): Promise<void> {
  let caught: unknown;
  try {
    await work();
  } catch (error) {
    caught = error;
  }
  expect(caught, `${label} should be refused with 42501`).toBeDefined();
  expect(isInsufficientPrivilege(caught), `${label} threw non-42501 error: ${String(caught)}`).toBe(
    true,
  );
}

function extractMarkedSql(filePath: string, marker: string): string {
  const text = readFileSync(filePath, "utf8");
  const begin = `-- BEGIN ${marker}`;
  const end = `-- END ${marker}`;
  const startIdx = text.indexOf(begin);
  const endIdx = text.indexOf(end);
  if (startIdx < 0 || endIdx <= startIdx) {
    throw new Error(`missing SQL markers ${begin} .. ${end} in ${filePath}`);
  }
  return text.slice(startIdx + begin.length, endIdx).trim();
}

const ALLOWED_PG_URI_PARAMS = new Set([
  "host",
  "hostaddr",
  "port",
  "user",
  "dbname",
  "password",
  "sslmode",
  "sslrootcert",
  "sslcert",
  "sslkey",
  "sslcrl",
  "application_name",
  "connect_timeout",
  "options",
  "channel_binding",
]);

/**
 * Libpq-compatible PostgreSQL URI parser supporting Unix socket URIs with empty host
 * (e.g. `postgresql://lcb_backup@/localcardboard?host=/run/postgresql`), extracting
 * individual PG* env vars and writing any password to a private mode-0600 PGPASSFILE
 * so credentials never enter child process argv or error logs.
 */
function pgEnvFromUrl(
  rawUrl: string,
  scratchDir: string,
): { env: Record<string, string>; cleanup: () => void } {
  const scheme = /^postgres(?:ql)?:\/\//i.exec(rawUrl);
  if (!scheme) throw new Error("invalid PostgreSQL URI scheme");
  const rest = rawUrl.slice(scheme[0].length);
  const beforeHash = rest.split("#", 1)[0] ?? "";
  const qIdx = beforeHash.indexOf("?");
  const authAndPath = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
  const queryStr = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : "";
  const slashIdx = authAndPath.indexOf("/");
  const authority = slashIdx >= 0 ? authAndPath.slice(0, slashIdx) : authAndPath;
  const pathPart = slashIdx >= 0 ? authAndPath.slice(slashIdx + 1) : "";
  const atIdx = authority.lastIndexOf("@");
  const userinfo = atIdx >= 0 ? authority.slice(0, atIdx) : "";
  const hostport = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;

  let user = "";
  let password = "";
  if (userinfo !== "") {
    const colonIdx = userinfo.indexOf(":");
    if (colonIdx >= 0) {
      user = decodeURIComponent(userinfo.slice(0, colonIdx));
      password = decodeURIComponent(userinfo.slice(colonIdx + 1));
    } else {
      user = decodeURIComponent(userinfo);
    }
  }

  let host = "";
  let port = "";
  if (hostport.startsWith("[")) {
    const closeIdx = hostport.indexOf("]");
    if (closeIdx < 0) throw new Error("invalid IPv6 host in PostgreSQL URI");
    host = decodeURIComponent(hostport.slice(1, closeIdx));
    const after = hostport.slice(closeIdx + 1);
    if (after.startsWith(":")) port = after.slice(1);
    else if (after !== "") throw new Error("invalid port after IPv6 host");
  } else if (hostport !== "") {
    const colonIdx = hostport.lastIndexOf(":");
    if (colonIdx >= 0) {
      host = decodeURIComponent(hostport.slice(0, colonIdx));
      port = hostport.slice(colonIdx + 1);
    } else {
      host = decodeURIComponent(hostport);
    }
  }

  const q = new URLSearchParams(queryStr);
  for (const key of q.keys()) {
    if (!ALLOWED_PG_URI_PARAMS.has(key)) {
      throw new Error("invalid DATABASE_URL: unsupported connection parameter");
    }
  }
  if (q.has("host")) host = q.get("host") ?? "";
  if (q.has("port")) port = q.get("port") ?? "";
  if (q.has("user")) user = q.get("user") ?? "";
  if (q.has("password")) password = q.get("password") ?? "";
  const hostaddr = q.get("hostaddr") ?? "";
  const dbname = q.get("dbname") || (pathPart ? decodeURIComponent(pathPart) : "");
  const connectTimeout = q.get("connect_timeout") ?? "";
  if (port !== "" && !/^[1-9][0-9]{0,4}$/.test(port)) {
    throw new Error("DATABASE_URL contains an invalid port");
  }
  if (dbname !== "" && !/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(dbname)) {
    throw new Error("DATABASE_URL contains an invalid database name");
  }
  if (user !== "" && !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$/.test(user)) {
    throw new Error("DATABASE_URL contains an invalid role name");
  }
  if (connectTimeout !== "" && !/^[0-9]{1,5}$/.test(connectTimeout)) {
    throw new Error("DATABASE_URL contains an invalid connect_timeout");
  }

  const extraParams: [string, string][] = [
    ["PGHOSTADDR", hostaddr],
    ["PGSSLMODE", q.get("sslmode") ?? ""],
    ["PGSSLROOTCERT", q.get("sslrootcert") ?? ""],
    ["PGSSLCERT", q.get("sslcert") ?? ""],
    ["PGSSLKEY", q.get("sslkey") ?? ""],
    ["PGSSLCRL", q.get("sslcrl") ?? ""],
    ["PGAPPNAME", q.get("application_name") ?? ""],
    ["PGCONNECT_TIMEOUT", connectTimeout],
    ["PGOPTIONS", q.get("options") ?? ""],
    ["PGCHANNELBINDING", q.get("channel_binding") ?? ""],
  ];

  for (const val of [host, port, user, password, dbname, ...extraParams.map(([, v]) => v)]) {
    if (/[\r\n\0]/.test(val)) {
      throw new Error("invalid DATABASE_URL (control character rejected)");
    }
  }

  const env: Record<string, string> = {};
  if (host) env.PGHOST = host;
  if (port) env.PGPORT = port;
  if (user) env.PGUSER = user;
  if (dbname) env.PGDATABASE = dbname;
  for (const [key, val] of extraParams) {
    if (val) env[key] = val;
  }

  let passFile: string | undefined;
  if (password !== "") {
    passFile = join(scratchDir, `.pgpass-${randomBytes(6).toString("hex")}`);
    const esc = (v: string) => v.replaceAll("\\", "\\\\").replaceAll(":", "\\:");
    const pField = port ? esc(port) : "*";
    const uField = user ? esc(user) : "*";
    const line = `*:${pField}:*:${uField}:${esc(password)}\n`;
    writeFileSync(passFile, line, { mode: 0o600 });
    chmodSync(passFile, 0o600);
    env.PGPASSFILE = passFile;
  }

  return {
    env,
    cleanup: () => {
      if (passFile) rmSync(passFile, { force: true });
    },
  };
}

function pgClientMajorVersion(binaryPath: string): number | undefined {
  const res = spawnSync(binaryPath, ["--version"], { encoding: "utf8" });
  if (res.error || res.status !== 0) return undefined;
  const match = /\(PostgreSQL\)\s+(\d+)/.exec(res.stdout) ?? /\b(\d+)(?:\.\d+)?\b/.exec(res.stdout);
  return match ? Number(match[1]) : undefined;
}

/**
 * Renders `deploy/live/grants.sql` into executable SQL statements when running
 * without `psql` (e.g. PGlite). On real Postgres we invoke `psql` directly with
 * libpq env vars (zero URI on argv) so psql meta-commands are exercised verbatim.
 */
function renderGrantsSqlForDirectExec(vars: Record<string, string>): string {
  const raw = readFileSync(GRANTS_SQL, "utf8");
  const bound: Record<string, string> = { ...vars };
  const out: string[] = [];
  let skipping = false;
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    const ifMatch = /^\\if :\{\?(\w+)\}$/.exec(trimmed);
    if (ifMatch) {
      skipping = !(ifMatch[1]! in bound);
      continue;
    }
    if (trimmed === "\\else") {
      skipping = !skipping;
      continue;
    }
    if (trimmed === "\\endif") {
      skipping = false;
      continue;
    }
    if (skipping) continue;
    const setMatch = /^\\set (\w+)\s+(.+)$/.exec(trimmed);
    if (setMatch) {
      if (setMatch[1] !== "ON_ERROR_STOP") bound[setMatch[1]!] = setMatch[2]!;
      continue;
    }
    out.push(line);
  }
  return out
    .join("\n")
    .replaceAll(/:"(\w+)"/g, (_, name: string) => {
      const value = bound[name];
      if (!value) throw new Error(`missing psql variable ${name}`);
      return `"${value.replaceAll('"', '""')}"`;
    })
    .replaceAll(/:'(\w+)'/g, (_, name: string) => {
      const value = bound[name];
      if (!value) throw new Error(`missing psql variable ${name}`);
      return `'${value.replaceAll("'", "''")}'`;
    });
}

function sha256Hex(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function writeValidBackupFixture(
  dir: string,
  tocBytes: Buffer,
  epochSeconds: number,
  migrationsContent: string,
): void {
  mkdirSync(join(dir, "dump"), { recursive: true });
  writeFileSync(join(dir, "dump", "toc.dat"), tocBytes);
  writeFileSync(join(dir, "epoch"), `${epochSeconds}\n`);
  writeFileSync(join(dir, "migrations"), migrationsContent);
  writeFileSync(join(dir, "manifest"), "drizzle.__drizzle_migrations|1\n");
  const files = ["dump/toc.dat", "epoch", "manifest", "migrations"];
  const checksumLines = files.map((rel) => `${sha256Hex(readFileSync(join(dir, rel)))}  ${rel}`);
  writeFileSync(join(dir, "checksums.sha256"), `${checksumLines.join("\n")}\n`);
}

describe("live Postgres bootstrap & backup scripts", () => {
  it.each([
    ["deploy/live/postgres-setup.sh", POSTGRES_SETUP_SH],
    ["deploy/live/backup.sh", BACKUP_SH],
  ])("%s passes bash -n and is executable", (_, path) => {
    const check = spawnSync("bash", ["-n", path], { encoding: "utf8" });
    expect(check.error).toBeUndefined();
    expect(check.status, check.stderr).toBe(0);
    expect(statSync(path).mode & 0o111).not.toBe(0);
  });

  it("postgres-setup.sh preflights before config/restart, enforces NOBYPASSRLS, uses pg_username, and generates all 5 role env files", () => {
    const setup = readFileSync(POSTGRES_SETUP_SH, "utf8");
    expect(setup).not.toContain("pg_dropcluster");
    expect(setup).not.toContain("pg_user_name");
    expect(setup).toContain("pg_username");
    expect(setup).toContain("LOCALE_PROVIDER = builtin");
    expect(setup).toContain("BUILTIN_LOCALE = 'C.UTF-8'");
    expect(setup).toContain("NOBYPASSRLS");
    expect(setup).toContain("NOT rolbypassrls");
    expect(setup).toContain("lcb_peer");
    expect(setup).toContain("pg_ident.conf");
    expect(setup).toContain("pg_hba.conf");
    expect(setup).toContain("database.env:lcb_api");
    expect(setup).toContain("database-import.env:lcb_import");
    expect(setup).toContain("database-publish.env:lcb_publish");
    expect(setup).toContain("database-monitor.env:lcb_monitor");
    expect(setup).toContain("database-backup.env:lcb_backup");
    expect(setup).toContain(
      'GRANT CONNECT ON DATABASE :"db"\n  TO lcb, lcb_api, lcb_import, lcb_publish, lcb_monitor, lcb_backup;',
    );
    expect(setup).not.toMatch(/install_file_if_changed.*\|\|\s*true/);

    // Ensure install runs preflight_existing_database BEFORE install_postgres_config.
    const installBlock = setup.slice(setup.indexOf("  install)"));
    expect(installBlock.indexOf("preflight_existing_database")).toBeGreaterThan(-1);
    expect(installBlock.indexOf("preflight_existing_database")).toBeLessThan(
      installBlock.indexOf("install_postgres_config"),
    );
  });

  it("ships lcb-backup.service and lcb-backup.timer with required hardening, backup.env, --stamp-file, no mandatory --role, and schedule", () => {
    const service = readFileSync(BACKUP_SERVICE, "utf8");
    expect(service).toContain("Type=oneshot");
    expect(service).toContain("User=lcb");
    expect(service).toContain("WorkingDirectory=/opt/localcardboard/current/apps/api");
    expect(service).toContain("After=postgresql.service lcb-search-publish.service");
    expect(service).toContain("OnFailure=lcb-notify-failure@%n.service");
    expect(service).toContain("EnvironmentFile=/etc/lcb/database.env");
    expect(service).toContain("EnvironmentFile=-/etc/lcb/backup.env");
    expect(service).toContain("EnvironmentFile=-/etc/lcb/database-backup.env");
    expect(service.indexOf("EnvironmentFile=-/etc/lcb/backup.env")).toBeLessThan(
      service.indexOf("EnvironmentFile=-/etc/lcb/database-backup.env"),
    );
    expect(service).toContain("StateDirectory=lcb-backup");
    expect(service).toContain("StateDirectoryMode=0700");
    expect(service).toContain("PrivateTmp=yes");
    expect(service).toContain("UMask=0077");
    expect(service).toContain("TimeoutStartSec=15min");
    expect(service).not.toContain("--role");
    expect(service).toContain(
      "ExecStart=/opt/localcardboard/current/deploy/live/backup.sh --stamp-file /var/lib/lcb-backup/last-success.json export",
    );

    const backupSh = readFileSync(BACKUP_SH, "utf8");
    expect(backupSh).not.toMatch(/--exclude-table-data[=\s'"]*public\.spatial_ref_sys/);

    const timer = readFileSync(BACKUP_TIMER, "utf8");
    expect(timer).toContain("OnCalendar=*-*-* 05:15:00 America/Chicago");
    expect(timer).toContain("RandomizedDelaySec=0");
    expect(timer).toContain("AccuracySec=1min");
    expect(timer).toContain("WantedBy=timers.target");
  });

  it("postgres-setup.sh preflights retained TCP database*.env files BEFORE config/restart unless LCB_REWRITE_ENV_FILES=1", () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-env-preflight-"));
    try {
      const envDir = join(dir, "etc-lcb");
      mkdirSync(envDir, { mode: 0o700 });
      const binDir = join(dir, "bin");
      mkdirSync(binDir);
      const psqlCalled = join(dir, "psql-called");
      writeFileSync(
        join(binDir, "psql"),
        `#!/usr/bin/env bash
echo "called" >"${psqlCalled}"
exit 99
`,
        { mode: 0o755 },
      );

      const runPreflight = (extraEnv: Record<string, string> = {}) =>
        spawnSync(
          "bash",
          [
            "-euo",
            "pipefail",
            "-c",
            `source "$1"; preflight_existing_env_files`,
            "--",
            POSTGRES_SETUP_SH,
          ],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: `${binDir}:${process.env.PATH ?? ""}`,
              LCB_ENV_DIR: envDir,
              ...extraEnv,
            },
          },
        );

      const canary = "super-secret-tcp-pw";
      for (const badUrl of [
        `postgresql://lcb:${canary}@127.0.0.1:5432/localcardboard`,
        "postgresql:///localcardboard",
        "postgresql://lcb@localhost/localcardboard",
        "postgresql://lcb@/localcardboard?host=/run/postgresql&hostaddr=127.0.0.1",
        "postgresql://lcb@/localcardboard?host=/run/postgresql,127.0.0.1",
      ]) {
        writeFileSync(join(envDir, "database.env"), `DATABASE_URL=${badUrl}\n`, { mode: 0o600 });
        const res = runPreflight();
        expect(res.status, `should reject ${badUrl}`).not.toBe(0);
        expect(res.stderr).toContain("LCB_REWRITE_ENV_FILES=1");
        expect(res.stdout).not.toContain(canary);
        expect(res.stderr).not.toContain(canary);
      }

      // Running `postgres-setup.sh roles` with a TCP database.env MUST fail in preflight BEFORE calling psql.
      writeFileSync(
        join(envDir, "database.env"),
        `DATABASE_URL=postgresql://lcb:${canary}@127.0.0.1:5432/localcardboard\n`,
        { mode: 0o600 },
      );
      const rolesFail = spawnSync(POSTGRES_SETUP_SH, ["roles"], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          LCB_ENV_DIR: envDir,
          LCB_PG_DIRECT: "1",
        },
      });
      expect(rolesFail.status).not.toBe(0);
      expect(rolesFail.stderr).toContain("LCB_REWRITE_ENV_FILES=1");
      expect(rolesFail.stderr).not.toContain(canary);
      expect(existsSync(psqlCalled)).toBe(false);

      // Explicit LCB_REWRITE_ENV_FILES=1 allows cutover preflight on existing TCP env files.
      const rewriteOk = runPreflight({ LCB_REWRITE_ENV_FILES: "1" });
      expect(rewriteOk.status, rewriteOk.stderr).toBe(0);

      // Unix-socket URLs (URI query ?host=/... and libpq keyword host=/...) are accepted.
      for (const goodUrl of [
        "postgresql://lcb@/localcardboard?host=/run/postgresql",
        "postgresql://lcb_api@/localcardboard?sslmode=disable&host=%2Frun%2Fpostgresql",
        '"host=/run/postgresql dbname=localcardboard user=lcb"',
      ]) {
        writeFileSync(join(envDir, "database.env"), `DATABASE_URL=${goodUrl}\n`, { mode: 0o600 });
        const ok = runPreflight();
        expect(ok.status, `should accept ${goodUrl}: ${ok.stderr}`).toBe(0);
      }

      // A secondary role env file with TCP URL is also caught even when database.env uses Unix socket.
      writeFileSync(
        join(envDir, "database-monitor.env"),
        "DATABASE_URL=postgresql://lcb_monitor@127.0.0.1:5432/localcardboard\n",
        { mode: 0o600 },
      );
      const monitorFail = runPreflight();
      expect(monitorFail.status).not.toBe(0);
      expect(monitorFail.stderr).toContain("database-monitor.env");
      expect(monitorFail.stderr).toContain("LCB_REWRITE_ENV_FILES=1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("backup.sh parses canonical Unix-socket role URLs, redacts parse errors, rejects password newlines, and syncs --role with PGPASSFILE", () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-uri-parse-"));
    try {
      const binDir = join(dir, "bin");
      mkdirSync(binDir);
      const probeLog = join(dir, "probe.log");
      const pgpassCopy = join(dir, "pgpass.copy");
      writeFileSync(
        join(binDir, "psql"),
        `#!/usr/bin/env bash
printf 'ARGV=%s\\n' "$*" >"${probeLog}"
printf 'PGUSER=%s PGDATABASE=%s PGHOST=%s PGHOSTADDR=%s PGPORT=%s PGSERVICE=%s PGSSLCRL=%s PGAPPNAME=%s PGCONNECT_TIMEOUT=%s PGOPTIONS=%s PGPASSFILE_SET=%s DATABASE_URL_SET=%s\\n' \
  "\${PGUSER:-}" "\${PGDATABASE:-}" "\${PGHOST:-}" "\${PGHOSTADDR:-}" "\${PGPORT:-}" \
  "\${PGSERVICE:-}" "\${PGSSLCRL:-}" "\${PGAPPNAME:-}" "\${PGCONNECT_TIMEOUT:-}" \
  "\${PGOPTIONS:-}" "\${PGPASSFILE:+1}" "\${DATABASE_URL:+1}" >>"${probeLog}"
if [[ -n \${PGPASSFILE:-} && -f \${PGPASSFILE} ]]; then
  cp "\${PGPASSFILE}" "${pgpassCopy}"
fi
exit 42
`,
        { mode: 0o755 },
      );

      const envWithStub = (url: string, extra: Record<string, string> = {}) => ({
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        DATABASE_URL: url,
        LCB_BACKUP_DIR: join(dir, "backups"),
        LCB_BACKUP_JOBS: "1",
        ...extra,
      });

      // 1. Canonical Unix-socket role URL (rejected by WHATWG `new URL`, must succeed here!)
      const socketUrl = "postgresql://lcb_backup@/localcardboard?host=/run/postgresql";
      const r1 = spawnSync(BACKUP_SH, ["export", "probe_socket"], {
        encoding: "utf8",
        env: envWithStub(socketUrl),
      });
      expect(r1.status).not.toBe(0);
      expect(r1.stderr).not.toContain("invalid DATABASE_URL");
      const log1 = readFileSync(probeLog, "utf8");
      expect(log1).toContain("PGUSER=lcb_backup");
      expect(log1).toContain("PGDATABASE=localcardboard");
      expect(log1).toContain("PGHOST=/run/postgresql");
      expect(log1).toContain("PGPASSFILE_SET=");
      expect(log1).not.toContain("PGPASSFILE_SET=1");
      expect(log1).not.toContain("postgresql://");

      // 2. Credential-bearing URL + `--role lcb_backup` override: PGPASSFILE must use effective user `lcb_backup`
      rmSync(probeLog, { force: true });
      rmSync(pgpassCopy, { force: true });
      const secret = "s3cr3t:p@ss\\word";
      const credUrl = `postgresql://other_user:${encodeURIComponent(secret)}@127.0.0.1:5439/lcb_probe_db?sslmode=disable`;
      const r2 = spawnSync(BACKUP_SH, ["--role", "lcb_backup", "export", "probe_role"], {
        encoding: "utf8",
        env: envWithStub(credUrl),
      });
      expect(r2.status).not.toBe(0);
      const log2 = readFileSync(probeLog, "utf8");
      expect(log2).not.toContain(secret);
      expect(log2).not.toContain("postgresql://");
      expect(log2).toContain("PGUSER=lcb_backup");
      expect(log2).toContain("PGDATABASE=lcb_probe_db");
      expect(log2).toContain("PGHOST=127.0.0.1");
      expect(log2).toContain("PGPORT=5439");
      expect(log2).toContain("PGPASSFILE_SET=1");
      expect(log2).not.toContain("DATABASE_URL_SET=1");
      expect(readFileSync(pgpassCopy, "utf8")).toBe("*:5439:*:lcb_backup:s3cr3t\\:p@ss\\\\word\n");

      // 3. Parse error with canary secret MUST NOT leak the secret to stdout or stderr.
      const canary = "s3cr3t-canary-do-not-leak";
      const r3 = spawnSync(BACKUP_SH, ["export", "probe_bad"], {
        encoding: "utf8",
        env: envWithStub(`not-a-pg-scheme://u:${canary}@127.0.0.1/db`),
      });
      expect(r3.status).not.toBe(0);
      expect(r3.stdout).not.toContain(canary);
      expect(r3.stderr).not.toContain(canary);
      expect(r3.stderr).toContain("invalid DATABASE_URL");

      // 4. Password with embedded newline MUST be rejected without leaking the password.
      const r4 = spawnSync(BACKUP_SH, ["export", "probe_nl"], {
        encoding: "utf8",
        env: envWithStub(`postgresql://u:line1%0A${canary}@127.0.0.1:5439/db`),
      });
      expect(r4.status).not.toBe(0);
      expect(r4.stdout).not.toContain(canary);
      expect(r4.stderr).not.toContain(canary);
      expect(r4.stderr).toContain("invalid DATABASE_URL");

      // 5. Malformed authority password containing unescaped `/` MUST NOT leak password text via dbname validation.
      const r5 = spawnSync(BACKUP_SH, ["export", "probe_slash"], {
        encoding: "utf8",
        env: envWithStub("postgresql://user:s3cr3t/canary@localhost/localcardboard"),
      });
      expect(r5.status).not.toBe(0);
      expect(r5.stdout).not.toContain("s3cr3t");
      expect(r5.stdout).not.toContain("canary");
      expect(r5.stderr).not.toContain("s3cr3t");
      expect(r5.stderr).not.toContain("canary");
      expect(r5.stderr).toContain("invalid DATABASE_URL");

      // Test helper also rejects malformed authority `/` without echoing password fragments.
      let helperError: unknown;
      try {
        pgEnvFromUrl("postgresql://user:s3cr3t/canary@localhost/localcardboard", dir);
      } catch (err) {
        helperError = err;
      }
      expect(helperError).toBeInstanceOf(Error);
      expect(String(helperError)).not.toContain("s3cr3t");
      expect(String(helperError)).not.toContain("canary");

      // 6. Preserve hostaddr -> PGHOSTADDR and allowlisted libpq params (sslcrl, application_name, connect_timeout, options).
      rmSync(probeLog, { force: true });
      const hostaddrUrl =
        "postgresql://lcb_backup@db.internal:5433/localcardboard?hostaddr=127.0.0.1&sslcrl=%2Fetc%2Fssl%2Fpg.crl&application_name=lcb-bkp&connect_timeout=15&options=-c%20statement_timeout%3D5000";
      const r6 = spawnSync(BACKUP_SH, ["export", "probe_hostaddr"], {
        encoding: "utf8",
        env: envWithStub(hostaddrUrl),
      });
      expect(r6.status).not.toBe(0);
      expect(r6.stderr).not.toContain("invalid DATABASE_URL");
      const log6 = readFileSync(probeLog, "utf8");
      expect(log6).toContain("PGHOST=db.internal");
      expect(log6).toContain("PGHOSTADDR=127.0.0.1");
      expect(log6).toContain("PGPORT=5433");
      expect(log6).toContain("PGSSLCRL=/etc/ssl/pg.crl");
      expect(log6).toContain("PGAPPNAME=lcb-bkp");
      expect(log6).toContain("PGCONNECT_TIMEOUT=15");
      expect(log6).toContain("PGOPTIONS=-c statement_timeout=5000");

      // 7. Reject service param in DATABASE_URL AND ambient PGSERVICE BEFORE connecting
      //    (libpq gives pg_service.conf precedence over PGDATABASE, which can redirect restore SQL).
      rmSync(probeLog, { force: true });
      const serviceUrl = `postgresql://u:${canary}@/?service=lcb_prod`;
      const r7 = spawnSync(BACKUP_SH, ["export", "probe_service"], {
        encoding: "utf8",
        env: envWithStub(serviceUrl),
      });
      expect(r7.status).not.toBe(0);
      expect(existsSync(probeLog)).toBe(false);
      expect(r7.stdout).not.toContain(canary);
      expect(r7.stderr).not.toContain(canary);
      expect(r7.stderr).toContain("invalid DATABASE_URL: unsupported connection parameter");

      const r7Ambient = spawnSync(BACKUP_SH, ["export", "probe_ambient_service"], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          PGSERVICE: "lcb_prod",
          LCB_BACKUP_DIR: join(dir, "backups"),
          LCB_BACKUP_JOBS: "1",
        },
      });
      expect(r7Ambient.status).not.toBe(0);
      expect(existsSync(probeLog)).toBe(false);
      expect(r7Ambient.stderr).toContain("PGSERVICE is not supported");

      // Ambient PGSERVICE on restore must ALSO be rejected before running any psql/pg_restore SQL.
      const restoreFixture = join(dir, "restore_service_fixture");
      const restoreMigDir = join(dir, "restore_mig");
      mkdirSync(join(restoreMigDir, "20261028034101_init"), { recursive: true });
      const migSql = "SELECT 1;\n";
      writeFileSync(join(restoreMigDir, "20261028034101_init", "migration.sql"), migSql);
      writeValidBackupFixture(
        restoreFixture,
        Buffer.from("PGDMP_VALID\n"),
        1700000100,
        `${sha256Hex(migSql)}  drizzle/20261028034101_init/migration.sql\n`,
      );
      writeFileSync(
        join(binDir, "pg_restore"),
        `#!/usr/bin/env bash
[[ \${1:-} == --list && -f "\${2:-}/toc.dat" ]] && exit 0
exit 99
`,
        { mode: 0o755 },
      );
      const r7RestoreService = spawnSync(
        BACKUP_SH,
        ["restore", restoreFixture, "lcb_restore_dst"],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ""}`,
            PGSERVICE: "lcb_prod",
            LCB_MIGRATIONS_DIR: restoreMigDir,
            LCB_BACKUP_JOBS: "1",
          },
        },
      );
      expect(r7RestoreService.status).not.toBe(0);
      expect(existsSync(probeLog)).toBe(false);
      expect(r7RestoreService.stderr).toContain("PGSERVICE is not supported");

      // 8. Reject unknown/unsupported query params BEFORE connecting without leaking credentials.
      for (const badParamUrl of [
        `postgresql://u:${canary}@127.0.0.1:5432/localcardboard?target_session_attrs=read-write`,
        `postgresql://u:${canary}@127.0.0.1:5432/localcardboard?unknown_host_param=1`,
        serviceUrl,
      ]) {
        rmSync(probeLog, { force: true });
        const badRes = spawnSync(BACKUP_SH, ["export", "probe_unknown_param"], {
          encoding: "utf8",
          env: envWithStub(badParamUrl),
        });
        expect(badRes.status).not.toBe(0);
        expect(existsSync(probeLog)).toBe(false);
        expect(badRes.stdout).not.toContain(canary);
        expect(badRes.stderr).not.toContain(canary);
        expect(badRes.stderr).toContain("invalid DATABASE_URL: unsupported connection parameter");

        let helperErr: unknown;
        try {
          pgEnvFromUrl(badParamUrl, dir);
        } catch (err) {
          helperErr = err;
        }
        expect(helperErr).toBeInstanceOf(Error);
        expect(String(helperErr)).toContain(
          "invalid DATABASE_URL: unsupported connection parameter",
        );
        expect(String(helperErr)).not.toContain(canary);
      }

      // 9. Verify the Python3 fallback URI parser enforces the exact same hostaddr and allowlist rules (including rejecting service).
      const pyBin = join(dir, "py-only-bin");
      mkdirSync(pyBin);
      const whichTool = (tool: string) =>
        spawnSync("which", [tool], { encoding: "utf8" }).stdout.trim();
      const pyPath = whichTool("python3");
      if (pyPath) {
        for (const tool of [
          "bash",
          "env",
          "python3",
          "mktemp",
          "chmod",
          "rm",
          "mkdir",
          "dirname",
          "basename",
          "realpath",
          "flock",
          "awk",
          "date",
          "nproc",
        ]) {
          const found = whichTool(tool);
          if (found) symlinkSync(found, join(pyBin, tool));
        }
        symlinkSync(join(binDir, "psql"), join(pyBin, "psql"));

        const pyEnv = (url: string) => ({
          ...process.env,
          PATH: pyBin,
          DATABASE_URL: url,
          LCB_BACKUP_DIR: join(dir, "backups"),
          LCB_BACKUP_JOBS: "1",
        });

        rmSync(probeLog, { force: true });
        const pyHostaddr = spawnSync(BACKUP_SH, ["export", "probe_py_hostaddr"], {
          encoding: "utf8",
          env: pyEnv(hostaddrUrl),
        });
        expect(pyHostaddr.status).not.toBe(0);
        expect(pyHostaddr.stderr).not.toContain("invalid DATABASE_URL");
        const pyLog1 = readFileSync(probeLog, "utf8");
        expect(pyLog1).toContain("PGHOST=db.internal");
        expect(pyLog1).toContain("PGHOSTADDR=127.0.0.1");
        expect(pyLog1).toContain("PGSSLCRL=/etc/ssl/pg.crl");
        expect(pyLog1).toContain("PGAPPNAME=lcb-bkp");
        expect(pyLog1).toContain("PGCONNECT_TIMEOUT=15");
        expect(pyLog1).toContain("PGOPTIONS=-c statement_timeout=5000");

        rmSync(probeLog, { force: true });
        const pyService = spawnSync(BACKUP_SH, ["export", "probe_py_service"], {
          encoding: "utf8",
          env: pyEnv(serviceUrl),
        });
        expect(pyService.status).not.toBe(0);
        expect(existsSync(probeLog)).toBe(false);
        expect(pyService.stderr).not.toContain(canary);
        expect(pyService.stderr).toContain(
          "invalid DATABASE_URL: unsupported connection parameter",
        );

        rmSync(probeLog, { force: true });
        const pyBad = spawnSync(BACKUP_SH, ["export", "probe_py_bad"], {
          encoding: "utf8",
          env: pyEnv(
            `postgresql://u:${canary}@127.0.0.1:5432/localcardboard?target_session_attrs=read-write`,
          ),
        });
        expect(pyBad.status).not.toBe(0);
        expect(existsSync(probeLog)).toBe(false);
        expect(pyBad.stderr).not.toContain(canary);
        expect(pyBad.stderr).toContain("invalid DATABASE_URL: unsupported connection parameter");
      }

      // Also verify our test helper parses canonical Unix-socket and hostaddr URLs identically.
      const parsed = pgEnvFromUrl(socketUrl, dir);
      try {
        expect(parsed.env).toEqual({
          PGHOST: "/run/postgresql",
          PGUSER: "lcb_backup",
          PGDATABASE: "localcardboard",
        });
      } finally {
        parsed.cleanup();
      }
      const parsedHostaddr = pgEnvFromUrl(hostaddrUrl, dir);
      try {
        expect(parsedHostaddr.env).toEqual({
          PGHOST: "db.internal",
          PGHOSTADDR: "127.0.0.1",
          PGPORT: "5433",
          PGUSER: "lcb_backup",
          PGDATABASE: "localcardboard",
          PGSSLCRL: "/etc/ssl/pg.crl",
          PGAPPNAME: "lcb-bkp",
          PGCONNECT_TIMEOUT: "15",
          PGOPTIONS: "-c statement_timeout=5000",
        });
      } finally {
        parsedHostaddr.cleanup();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("backup.sh canonicalizes symlinked LCB_BACKUP_DIR for export+stamp+prune and rejects invalid stamp targets BEFORE archiving", () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-symlink-root-"));
    try {
      const binDir = join(dir, "bin");
      mkdirSync(binDir);
      const psqlCalled = join(dir, "psql-called");
      writeFileSync(
        join(binDir, "pg_dump"),
        `#!/usr/bin/env bash
out=""
while [[ $# -gt 0 ]]; do
  case $1 in
    -f) out=$2; shift 2 ;;
    *) shift ;;
  esac
done
mkdir -p "$out"
printf 'PGDMP_VALID\\n' >"$out/toc.dat"
exit 0
`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(binDir, "pg_restore"),
        `#!/usr/bin/env bash
[[ \${1:-} == --list && -f "\${2:-}/toc.dat" ]] && grep -q '^PGDMP_VALID$' "\${2}/toc.dat"
`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(binDir, "psql"),
        `#!/usr/bin/env bash
echo "called" >>"${psqlCalled}"
epoch_file=""
migrations_file=""
manifest_file=""
while [[ $# -gt 0 ]]; do
  case $1 in
    -v)
      case $2 in
        epoch_file=*) epoch_file=\${2#epoch_file=} ;;
        migrations_file=*) migrations_file=\${2#migrations_file=} ;;
        manifest_file=*) manifest_file=\${2#manifest_file=} ;;
      esac
      shift 2
      ;;
    *) shift ;;
  esac
done
printf '1700000500\\n' >"$epoch_file"
printf '%064d  drizzle/20261028034101_init/migration.sql\\n' 1 >"$migrations_file"
printf 'drizzle.__drizzle_migrations|1\\n' >"$manifest_file"
pg_dump -f "$LCB_DUMP_DIR"
`,
        { mode: 0o755 },
      );

      // 1. Symlinked backup volume mount (`LCB_BACKUP_DIR -> realVolume`): export, stamp, and prune all succeed.
      const realVolume = join(dir, "mounted-volume");
      mkdirSync(realVolume, { mode: 0o700 });
      const symlinkRoot = join(dir, "lcb-backup-link");
      symlinkSync(realVolume, symlinkRoot);

      // Seed 2 older backups on the volume with KEEP_DAILY=2 so the new export prunes the oldest.
      const mig = `${"1".repeat(64)}  drizzle/20261028034101_init/migration.sql\n`;
      writeValidBackupFixture(
        join(realVolume, "b_old_1"),
        Buffer.from("PGDMP_VALID\n"),
        1700000100,
        mig,
      );
      writeValidBackupFixture(
        join(realVolume, "b_old_2"),
        Buffer.from("PGDMP_VALID\n"),
        1700000200,
        mig,
      );

      const okRes = spawnSync(
        BACKUP_SH,
        ["--stamp-file", join(symlinkRoot, "last-success.json"), "export", "b_new_3"],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ""}`,
            LCB_BACKUP_DIR: symlinkRoot,
            LCB_BACKUP_JOBS: "1",
            LCB_BACKUP_KEEP_DAILY: "2",
          },
        },
      );
      expect(okRes.status, `${okRes.stdout}\n${okRes.stderr}`).toBe(0);
      expect(existsSync(join(realVolume, "b_new_3"))).toBe(true);
      expect(existsSync(join(realVolume, "b_old_2"))).toBe(true);
      expect(existsSync(join(realVolume, "b_old_1"))).toBe(false);
      const stamp = JSON.parse(readFileSync(join(realVolume, "last-success.json"), "utf8")) as {
        backup: string;
        bytes: number;
      };
      expect(stamp.backup).toBe("b_new_3");
      expect(stamp.bytes).toBeGreaterThan(0);

      // 2. Symlinked stamp file MUST be rejected BEFORE calling psql / committing any archive.
      rmSync(psqlCalled, { force: true });
      const evilTarget = join(dir, "evil.txt");
      writeFileSync(evilTarget, "do-not-touch");
      const evilStamp = join(dir, "evil-stamp.json");
      symlinkSync(evilTarget, evilStamp);
      const badStampRes = spawnSync(
        BACKUP_SH,
        ["--stamp-file", evilStamp, "export", "b_must_not_exist"],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ""}`,
            LCB_BACKUP_DIR: symlinkRoot,
            LCB_BACKUP_JOBS: "1",
          },
        },
      );
      expect(badStampRes.status).not.toBe(0);
      expect(badStampRes.stderr).toContain("symlink");
      expect(existsSync(psqlCalled)).toBe(false);
      expect(existsSync(join(realVolume, "b_must_not_exist"))).toBe(false);
      expect(readFileSync(evilTarget, "utf8")).toBe("do-not-touch");

      // 3. Broken symlink LCB_BACKUP_DIR MUST fail BEFORE calling psql.
      const brokenRoot = join(dir, "broken-root");
      symlinkSync(join(dir, "does-not-exist"), brokenRoot);
      const brokenRes = spawnSync(BACKUP_SH, ["export", "b_broken"], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          LCB_BACKUP_DIR: brokenRoot,
          LCB_BACKUP_JOBS: "1",
        },
      });
      expect(brokenRes.status).not.toBe(0);
      expect(brokenRes.stderr).toContain("broken symlink");
      expect(existsSync(psqlCalled)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("postgres-setup.sh player API cutover", () => {
    let dir: string;
    let envDir: string;
    let marker: string;
    let log: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "lcb-api-cutover-"));
      envDir = join(dir, "live env");
      marker = join(dir, "state", "lcb-player-api.service.restart-pending");
      log = join(dir, "systemctl.log");
    });

    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    // Run the actual command dispatch in a new shell each time. Keep the files
    // across attempts but isolate packages, ownership, PostgreSQL and systemd.
    function run(command: "install" | "env-files" | "verify", extra: Record<string, string> = {}) {
      writeFileSync(log, "");
      const script = `
source "$1"
API_RESTART_DIR="$STUB_DIR/state"
SYSTEMD_SYSTEM_DIR="$STUB_DIR/systemd"
PG_CONF_DIR="$STUB_DIR/conf.d"
PG_MAIN_CONF="$STUB_DIR/postgresql.conf"
PG_HBA_CONF="$STUB_DIR/pg_hba.conf"
PG_IDENT_CONF="$STUB_DIR/pg_ident.conf"
require_root() { :; }
install_pins() { :; }
install_packages() { :; }
ensure_cluster_running() { :; }
wait_for_postgres() { :; }
preflight_existing_database() { :; }
setup_roles_and_db() { :; }
apply_grants() { [[ \${STUB_FAIL_GRANTS:-0} != 1 ]] || exit 42; }
if [[ $2 != verify ]]; then verify_setup() { :; }; fi
psql_at() {
  case $* in
    *current_setting*listen_addresses*) echo "\${STUB_LISTEN:-}" ;;
    *to_regclass*) echo "\${STUB_MIGRATED:-t}" ;;
    *) echo 0 ;;
  esac
}
chown() { :; }
install() {
  local dest=\${!#}
  if [[ $dest == "\${STUB_EXPECT_PENDING_BEFORE:-}" && ! -f $API_RESTART_MARKER ]]; then
    fail "missing restart marker before writing $dest"
  fi
  if [[ $1 == -d ]]; then
    command install -d -m "$3" -- "$dest"
  else
    command install -m "$2" -- "$7" "$dest"
  fi
}
systemctl() {
  echo "$*" >>"$STUB_DIR/systemctl.log"
  case $1 in
    is-active)
      if [[ $2 == --quiet ]]; then
        [[ \${STUB_API_AFTER_RESTART:-active} == active ]]
      else
        echo "\${STUB_API_STATE:-active}"
        [[ \${STUB_API_STATE:-active} == active ]]
      fi
      ;;
    show)
      if [[ $2 == --property=Id ]]; then
        if [[ -n \${STUB_EMPTY_ID_EXIT:-} ]]; then return "$STUB_EMPTY_ID_EXIT"; fi
        case \${!#} in
          lcb-player-api|player-alias.service) echo lcb-player-api.service ;;
          *) echo "\${!#}" ;;
        esac
        return
      fi
      echo '/etc/lcb/other.env (ignore_errors=yes)'
      echo "$STUB_DIR/live env/database.env (ignore_errors=no)"
      ;;
  esac
}
curl() {
  [[ \${STUB_HEALTH_FAIL:-0} != 1 ]] || return 22
  echo "{\\"checks\\":[{\\"name\\":\\"postgres\\",\\"status\\":\\"\${STUB_PG_HEALTH:-ok}\\"}]}"
}
main "$2"
`;
      const result = spawnSync("bash", ["-c", script, "--", POSTGRES_SETUP_SH, command], {
        encoding: "utf8",
        env: {
          ...process.env,
          STUB_DIR: dir,
          LCB_ENV_DIR: envDir,
          LCB_API_SERVICE: "lcb-player-api.service",
          LCB_API_HEALTH_TIMEOUT_SEC: "1",
          ...extra,
        },
      });
      expect(result.error).toBeUndefined();
      return { ...result, calls: readFileSync(log, "utf8") };
    }

    it.each(["0", "1"])("writes all five offline env files when Id is empty (exit %s)", (exit) => {
      const offline = run("env-files", { STUB_EMPTY_ID_EXIT: exit });
      expect(offline.status, offline.stderr).toBe(0);
      expect(readdirSync(envDir).sort()).toEqual([
        "database-backup.env",
        "database-import.env",
        "database-monitor.env",
        "database-publish.env",
        "database.env",
      ]);
      expect(offline.calls.trim()).toBe("show --property=Id --value lcb-player-api.service");
      expect(existsSync(join(dir, "state"))).toBe(false);
    });

    it("rejects an empty Id on a running host or with pending restart state", () => {
      const empty = { STUB_EMPTY_ID_EXIT: "0" };
      const manager = join(dir, "systemd");
      mkdirSync(manager);
      const live = run("env-files", empty);
      expect(live.status).not.toBe(0);
      expect(existsSync(envDir)).toBe(false);

      rmSync(manager, { recursive: true });
      mkdirSync(join(dir, "state"));
      writeFileSync(marker, "needs-grants\n");
      const pending = run("env-files", empty);
      expect(pending.status).not.toBe(0);
      expect(existsSync(envDir)).toBe(false);
      expect(readFileSync(marker, "utf8")).toBe("needs-grants\n");
    });

    it("restarts the selected unit only when its database.env changes", () => {
      const options = { LCB_API_SERVICE: "custom-api.service" };
      const changed = run("env-files", {
        ...options,
        STUB_EXPECT_PENDING_BEFORE: join(envDir, "database.env"),
      });
      expect(changed.status, changed.stderr).toBe(0);
      expect(changed.calls).toContain(
        "show --property=EnvironmentFiles --value custom-api.service",
      );
      expect(changed.calls).toContain("restart custom-api.service");
      expect(existsSync(marker)).toBe(false);
      const unchanged = run("env-files", options);
      expect(unchanged.status, unchanged.stderr).toBe(0);
      expect(unchanged.calls).not.toContain("restart");
    });

    it("leaves an inactive API stopped", () => {
      const inactive = run("env-files", { STUB_API_STATE: "inactive" });
      expect(inactive.status, inactive.stderr).toBe(0);
      expect(inactive.calls).not.toContain("restart");
      expect(existsSync(marker)).toBe(false);
    });

    it("never restarts the live API for staged env files, even with a pending live restart", () => {
      const staging = { LCB_ENV_DIR: join(dir, "staging"), STUB_HEALTH_FAIL: "1" };
      const staged = run("env-files", staging);
      expect(staged.status, staged.stderr).toBe(0);
      expect(existsSync(join(staging.LCB_ENV_DIR, "database.env"))).toBe(true);
      expect(staged.calls).not.toContain("restart");
      expect(existsSync(marker)).toBe(false);

      const cutover = run("install", {
        ...staging,
        STUB_EXPECT_PENDING_BEFORE: join(dir, "conf.d", "localcardboard-socket.conf"),
        STUB_LISTEN: "localhost",
        STUB_FAIL_GRANTS: "1",
      });
      expect(cutover.status, cutover.stderr).toBe(42);
      expect(cutover.calls).toContain("restart postgresql@18-main.service");
      expect(existsSync(marker)).toBe(true);
      const unrelated = run("env-files", staging);
      expect(unrelated.status, unrelated.stderr).toBe(0);
      expect(unrelated.calls).not.toContain("restart");
      expect(existsSync(marker)).toBe(true);

      const retry = run("install", { LCB_ENV_DIR: staging.LCB_ENV_DIR, STUB_API_STATE: "failed" });
      expect(retry.status, retry.stderr).toBe(0);
      expect(retry.calls).not.toContain("restart postgresql");
      expect(retry.calls).toContain("restart lcb-player-api.service");
      expect(existsSync(marker)).toBe(false);
    });

    it.each(["lcb-player-api", "player-alias.service"])(
      "finds the canonical unit's pending restart after a cutover using %s",
      (service) => {
        const interrupted = run("install", {
          LCB_API_SERVICE: service,
          STUB_FAIL_GRANTS: "1",
        });
        expect(interrupted.status, interrupted.stderr).toBe(42);
        const verify = run("verify");
        expect(verify.stderr).toContain("health check still pending");
        expect(existsSync(marker)).toBe(true);
        const retry = run("install");
        expect(retry.status, retry.stderr).toBe(0);
        expect(retry.calls).toContain("restart lcb-player-api.service");
        expect(existsSync(marker)).toBe(false);
      },
    );

    it("requires a successful install after grants fail between a live env rewrite and restart", () => {
      // Start socket-only, with the API still using the old database.env.
      const initial = run("install", { STUB_API_STATE: "inactive", LCB_PG_PORT: "5433" });
      expect(initial.status, initial.stderr).toBe(0);
      const interrupted = run("install", {
        STUB_EXPECT_PENDING_BEFORE: join(envDir, "database.env"),
        STUB_FAIL_GRANTS: "1",
      });
      expect(interrupted.status, interrupted.stderr).toBe(42);
      expect(interrupted.calls).not.toContain("restart");
      const verify = run("verify");
      expect(verify.status).not.toBe(0);
      expect(verify.stderr).toContain("health check still pending");

      const envOnly = run("env-files");
      expect(envOnly.calls).not.toContain("restart");
      expect(envOnly.status).not.toBe(0);
      expect(envOnly.stderr).toContain("rerun install");
      expect(existsSync(marker)).toBe(true);

      const retry = run("install");
      expect(retry.status, retry.stderr).toBe(0);
      expect(retry.calls).toContain("restart lcb-player-api.service");
      expect(existsSync(marker)).toBe(false);
    });

    it("allows a fresh database but does not restart an active API before migrations", () => {
      const fresh = run("install", { STUB_MIGRATED: "f", STUB_API_STATE: "inactive" });
      expect(fresh.status, fresh.stderr).toBe(0);
      expect(existsSync(marker)).toBe(false);

      const live = run("install", { STUB_MIGRATED: "f", LCB_PG_PORT: "5433" });
      expect(live.status).not.toBe(0);
      expect(live.stderr).toContain("run db:migrate");
      expect(live.calls).not.toContain("restart lcb-player-api.service");
      expect(readFileSync(marker, "utf8").trim()).toBe("needs-grants");
      const envOnly = run("env-files");
      expect(envOnly.status).not.toBe(0);
      expect(readFileSync(join(envDir, "database.env"), "utf8")).toContain("port=5433");
    });

    it("allows a health retry through an alias only after install applied grants", () => {
      const failed = run("install", { STUB_API_AFTER_RESTART: "failed" });
      expect(failed.status).not.toBe(0);
      expect(readFileSync(marker, "utf8").trim()).toBe("ready");
      const retry = run("env-files", { LCB_API_SERVICE: "player-alias.service" });
      expect(retry.status, retry.stderr).toBe(0);
      expect(retry.calls).toContain("restart lcb-player-api.service");
      expect(existsSync(marker)).toBe(false);
    });

    it("blocks an older pending health retry when a subsequent install fails grants", () => {
      const failed = run("env-files", { STUB_API_AFTER_RESTART: "failed" });
      expect(failed.status).not.toBe(0);
      expect(readFileSync(marker, "utf8").trim()).toBe("ready");
      const install = run("install", { STUB_FAIL_GRANTS: "1" });
      expect(install.status, install.stderr).toBe(42);
      const blocked = run("env-files", { LCB_API_SERVICE: "lcb-player-api" });
      expect(blocked.calls).not.toContain("restart");
      expect(blocked.stderr).toContain("rerun install");
      expect(readFileSync(marker, "utf8").trim()).toBe("needs-grants");
    });

    it.each([
      ["inactive unit", { STUB_API_AFTER_RESTART: "failed" }, "not active after cutover"],
      ["HTTP failure", { STUB_HEALTH_FAIL: "1" }, "failed PostgreSQL health check"],
      ["unhealthy database", { STUB_PG_HEALTH: "failed" }, "failed PostgreSQL health check"],
    ] as const)("retries unchanged env files after %s", (_, failure, diagnostic) => {
      const failed = run("env-files", failure);
      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toContain(diagnostic);
      expect(existsSync(marker)).toBe(true);
      const retry = run("env-files");
      expect(retry.status, retry.stderr).toBe(0);
      expect(retry.calls).toContain("restart lcb-player-api.service");
      expect(existsSync(marker)).toBe(false);
    });
  });

  it("backup.sh prune uses directory-FD locking (no .backup.lock file), survives damaged backups, rejects symlinks, and cleans stale staging dirs", () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-prune-test-"));
    try {
      const binDir = join(dir, "bin");
      mkdirSync(binDir);
      writeFileSync(
        join(binDir, "pg_restore"),
        `#!/usr/bin/env bash
if [[ \${1:-} == --list && -f "\${2:-}/toc.dat" ]]; then
  grep -q '^PGDMP_VALID$' "\${2}/toc.dat"
  exit $?
fi
exit 1
`,
        { mode: 0o755 },
      );

      const backupsDir = join(dir, "backups");
      mkdirSync(backupsDir, { mode: 0o700 });
      const validToc = Buffer.from("PGDMP_VALID\n");
      const mig =
        "00f3cbd3409161d14f9909f19cb7e24a1848683d3d748dcb2fb93b5e39b7f6cf  drizzle/20261028034101_enable_extensions/migration.sql\n";

      writeValidBackupFixture(join(backupsDir, "b1_oldest"), validToc, 1700000100, mig);
      writeValidBackupFixture(join(backupsDir, "b2_middle"), validToc, 1700000200, mig);
      writeValidBackupFixture(join(backupsDir, "b3_newest"), validToc, 1700000300, mig);

      // Damaged historical backup (tampered manifest) must NOT abort pruning.
      writeValidBackupFixture(join(backupsDir, "b0_damaged"), validToc, 1700000400, mig);
      writeFileSync(join(backupsDir, "b0_damaged", "manifest"), "corrupted\n");

      // Symlink alias to b3_newest must NOT inflate the valid backup count.
      symlinkSync(join(backupsDir, "b3_newest"), join(backupsDir, "b4_alias"));

      // Stale staging dir (>1 day old) should be removed; fresh staging dir kept.
      const staleTmp = join(backupsDir, ".backup_20250101T000000Z_1.tmp");
      const freshTmp = join(backupsDir, ".backup_20270101T000000Z_2.tmp");
      mkdirSync(staleTmp, { mode: 0o700 });
      mkdirSync(freshTmp, { mode: 0o700 });
      const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
      utimesSync(staleTmp, twoDaysAgo, twoDaysAgo);

      const env = {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        LCB_BACKUP_DIR: backupsDir,
        LCB_BACKUP_KEEP_DAILY: "2",
        LCB_BACKUP_JOBS: "2",
      };

      const run1 = spawnSync(BACKUP_SH, ["prune"], { encoding: "utf8", env });
      expect(run1.status, `${run1.stdout}\n${run1.stderr}`).toBe(0);
      expect(run1.stderr).toContain("skipping damaged backup candidate");
      expect(run1.stderr).toContain("ignoring symlink");

      // No `.backup.lock` file should be created inside backupsDir (directory FD lock only).
      expect(readdirSync(backupsDir)).not.toContain(".backup.lock");
      expect(existsSync(join(backupsDir, "b1_oldest"))).toBe(false);
      expect(existsSync(join(backupsDir, "b2_middle"))).toBe(true);
      expect(existsSync(join(backupsDir, "b3_newest"))).toBe(true);
      expect(existsSync(join(backupsDir, "b0_damaged"))).toBe(true);
      expect(existsSync(staleTmp)).toBe(false);
      expect(existsSync(freshTmp)).toBe(true);

      // Second prune with only 2 valid backups + 1 symlink alias must NOT prune b2_middle.
      const run2 = spawnSync(BACKUP_SH, ["prune"], { encoding: "utf8", env });
      expect(run2.status, `${run2.stdout}\n${run2.stderr}`).toBe(0);
      expect(existsSync(join(backupsDir, "b2_middle"))).toBe(true);
      expect(existsSync(join(backupsDir, "b3_newest"))).toBe(true);

      // Bounded integer validation: 64-bit wrap, zero, leading zeros, and out-of-range values
      // MUST fail BEFORE any Bash arithmetic and delete ZERO backups.
      for (const badEnv of [
        { LCB_BACKUP_KEEP_DAILY: "18446744073709551616" },
        { LCB_BACKUP_KEEP_DAILY: "0" },
        { LCB_BACKUP_KEEP_DAILY: "07" },
        { LCB_BACKUP_KEEP_DAILY: "3651" },
        { LCB_BACKUP_JOBS: "0" },
        { LCB_BACKUP_JOBS: "65" },
        { LCB_BACKUP_JOBS: "18446744073709551616" },
      ]) {
        const badRun = spawnSync(BACKUP_SH, ["prune"], {
          encoding: "utf8",
          env: { ...env, ...badEnv },
        });
        expect(badRun.status, `expected non-zero for ${JSON.stringify(badEnv)}`).not.toBe(0);
        expect(existsSync(join(backupsDir, "b2_middle"))).toBe(true);
        expect(existsSync(join(backupsDir, "b3_newest"))).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("backup.sh export --stamp-file writes last-success.json inside overridden LCB_BACKUP_DIR AND atomically to --stamp-file", () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-stamp-test-"));
    try {
      const binDir = join(dir, "bin");
      mkdirSync(binDir);
      writeFileSync(
        join(binDir, "pg_dump"),
        `#!/usr/bin/env bash
if [[ \${1:-} == --help ]]; then
  echo "--statistics"
  exit 0
fi
exit 0
`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(binDir, "pg_restore"),
        `#!/usr/bin/env bash
[[ \${1:-} == --list && -f "\${2:-}/toc.dat" ]] && exit 0
exit 1
`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(binDir, "psql"),
        `#!/usr/bin/env bash
epoch_file="" migrations_file="" manifest_file=""
while [[ $# -gt 0 ]]; do
  case $1 in
    -v)
      case $2 in
        epoch_file=*) epoch_file=\${2#*=} ;;
        migrations_file=*) migrations_file=\${2#*=} ;;
        manifest_file=*) manifest_file=\${2#*=} ;;
      esac
      shift 2
      ;;
    *) shift ;;
  esac
done
mkdir -p "$LCB_DUMP_DIR"
printf 'PGDMP_VALID\\n' >"\${LCB_DUMP_DIR}/toc.dat"
printf '1700000500\\n' >"$epoch_file"
printf '%s  drizzle/20261028034101_init/migration.sql\\n' "${"a".repeat(64)}" >"$migrations_file"
printf 'drizzle.__drizzle_migrations|1\\n' >"$manifest_file"
exit 0
`,
        { mode: 0o755 },
      );

      const altBackupDir = join(dir, "mnt-backups");
      const stampDir = join(dir, "var-lib-lcb-backup");
      const stampFile = join(stampDir, "last-success.json");
      const res = spawnSync(BACKUP_SH, ["--stamp-file", stampFile, "export", "b_stamp"], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          LCB_BACKUP_DIR: altBackupDir,
          LCB_BACKUP_JOBS: "1",
        },
      });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);

      const dirStamp = join(altBackupDir, "last-success.json");
      expect(existsSync(dirStamp)).toBe(true);
      expect(existsSync(stampFile)).toBe(true);
      expect(statSync(dirStamp).mode & 0o777).toBe(0o600);
      expect(statSync(stampFile).mode & 0o777).toBe(0o600);

      const dirJson = JSON.parse(readFileSync(dirStamp, "utf8")) as {
        completedAt: string;
        backup: string;
        bytes: number;
        durationMs: number;
      };
      const watchdogJson = JSON.parse(readFileSync(stampFile, "utf8")) as typeof dirJson;
      expect(watchdogJson).toEqual(dirJson);
      expect(watchdogJson.backup).toBe("b_stamp");
      expect(watchdogJson.bytes).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("backup.sh restore waits for an exclusive lock on dirname(backup_dir), releases shared lock before CREATE DATABASE, and survives post-copy backup deletion", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-restore-lock-"));
    try {
      const binDir = join(dir, "bin");
      mkdirSync(binDir);
      const backupsDir = join(dir, "backups");
      mkdirSync(backupsDir, { mode: 0o700 });
      const backupDir = join(backupsDir, "b_locked");
      const migrationsDir = join(dir, "drizzle");
      mkdirSync(join(migrationsDir, "20261028034101_init"), { recursive: true });
      const migSql = "SELECT 1;\n";
      writeFileSync(join(migrationsDir, "20261028034101_init", "migration.sql"), migSql);
      const migLine = `${sha256Hex(migSql)}  drizzle/20261028034101_init/migration.sql\n`;
      writeValidBackupFixture(backupDir, Buffer.from("PGDMP_VALID\n"), 1700000600, migLine);

      const eventsLog = join(dir, "events.log");
      const lockReadyFile = join(dir, "lock-ready");
      const lockReleasedFile = join(dir, "lock-released");

      writeFileSync(
        join(binDir, "pg_restore"),
        `#!/usr/bin/env bash
if [[ \${1:-} == --help ]]; then
  echo "--statistics"
  exit 0
fi
if [[ \${1:-} == --list ]]; then
  if [[ -f "${lockReleasedFile}" ]]; then
    echo "verify_after_unlock" >>"${eventsLog}"
  else
    echo "verify_while_locked" >>"${eventsLog}"
  fi
  [[ -f "\${2:-}/toc.dat" ]] && exit 0
  exit 1
fi
# Actual restore invocation: the original backupDir has ALREADY been deleted by our psql stub;
# the dump source passed to pg_restore must still exist in the private staging copy.
dump_arg="\${@: -1}"
if [[ "$dump_arg" == "${backupDir}"* ]]; then
  echo "pg_restore_read_original_dir" >&2
  exit 1
fi
[[ -f "\${dump_arg}/toc.dat" ]] || { echo "missing staged toc.dat" >&2; exit 1; }
echo "pg_restore_from_stage_ok" >>"${eventsLog}"
exit 0
`,
        { mode: 0o755 },
      );

      writeFileSync(
        join(binDir, "psql"),
        `#!/usr/bin/env bash
migrations_file="" manifest_file="" cmd=""
while [[ $# -gt 0 ]]; do
  case $1 in
    -v)
      case $2 in
        migrations_file=*) migrations_file=\${2#*=} ;;
        manifest_file=*) manifest_file=\${2#*=} ;;
      esac
      shift 2
      ;;
    -c) cmd=$2; shift 2 ;;
    *) shift ;;
  esac
done
stdin_sql=""
if [[ -z $cmd ]]; then
  stdin_sql=$(cat)
fi
if [[ $stdin_sql == *"WITH checks AS"* ]]; then
  # Preflight runs AFTER shared lock release and BEFORE CREATE DATABASE: prove flock -n -x
  # succeeds immediately (shared lock released!) and delete the original backup directory!
  if ( exec 9<"${backupsDir}"; flock -n -x 9 ); then
    echo "shared_lock_released_before_createdb" >>"${eventsLog}"
  else
    echo "shared_lock_still_held" >>"${eventsLog}"
    exit 1
  fi
  rm -rf -- "${backupDir}"
  echo "ok"
  exit 0
fi
if [[ -n $migrations_file && -n $manifest_file ]]; then
  printf '%s' '${migLine}' >"$migrations_file"
  printf 'drizzle.__drizzle_migrations|1\\n' >"$manifest_file"
  exit 0
fi
if [[ $cmd == *"has_table_privilege"* ]]; then
  echo "t"
  exit 0
fi
if [[ $cmd == *"pg_checkpoint"* ]]; then
  echo "f"
  exit 0
fi
exit 0
`,
        { mode: 0o755 },
      );

      // Hold an exclusive lock on dirname(backupDir) for 350ms before releasing.
      const holder = spawn(
        "bash",
        [
          "-c",
          `exec 9<"$1"
flock -x 9
touch "$2"
sleep 0.35
touch "$3"
flock -u 9
exec 9<&-`,
          "--",
          backupsDir,
          lockReadyFile,
          lockReleasedFile,
        ],
        { stdio: "ignore" },
      );

      const waitDeadline = Date.now() + 5_000;
      while (!existsSync(lockReadyFile) && Date.now() < waitDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(existsSync(lockReadyFile)).toBe(true);

      const restoreExit = await new Promise<{
        status: number | null;
        stdout: string;
        stderr: string;
      }>((resolve) => {
        const child = spawn(
          BACKUP_SH,
          ["--skip-ownership-repair", "--skip-grants", "restore", backupDir, "lcb_stage_dst"],
          {
            env: {
              ...process.env,
              PATH: `${binDir}:${process.env.PATH ?? ""}`,
              LCB_BACKUP_DIR: backupsDir,
              LCB_MIGRATIONS_DIR: migrationsDir,
              LCB_BACKUP_JOBS: "1",
            },
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });

      await new Promise<void>((resolve) => {
        if (holder.exitCode !== null) resolve();
        else holder.on("close", () => resolve());
      });

      expect(restoreExit.status, `${restoreExit.stdout}\n${restoreExit.stderr}`).toBe(0);
      expect(existsSync(backupDir)).toBe(false);
      const events = readFileSync(eventsLog, "utf8").trim().split("\n");
      expect(events).toEqual([
        "verify_after_unlock",
        "shared_lock_released_before_createdb",
        "pg_restore_from_stage_ok",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("backup.sh restore rejects incompatible migrations BEFORE touching Postgres or creating a target DB", () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-incompat-restore-"));
    try {
      const binDir = join(dir, "bin");
      mkdirSync(binDir);
      const psqlCalled = join(dir, "psql-called");
      writeFileSync(
        join(binDir, "pg_restore"),
        `#!/usr/bin/env bash
[[ \${1:-} == --list && -f "\${2:-}/toc.dat" ]] && exit 0
exit 1
`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(binDir, "psql"),
        `#!/usr/bin/env bash
echo "called" >"${psqlCalled}"
exit 99
`,
        { mode: 0o755 },
      );

      const migrationsDir = join(dir, "drizzle");
      mkdirSync(join(migrationsDir, "20261028034101_init"), { recursive: true });
      writeFileSync(join(migrationsDir, "20261028034101_init", "migration.sql"), "SELECT 1;\n");

      const backupDir = join(dir, "backup_old");
      writeValidBackupFixture(
        backupDir,
        Buffer.from("PGDMP_VALID\n"),
        1700000100,
        `${"0".repeat(64)}  drizzle/20261028034101_init/migration.sql\n`,
      );

      const result = spawnSync(BACKUP_SH, ["restore", backupDir, "lcb_should_never_exist"], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          LCB_BACKUP_DIR: dir,
          LCB_MIGRATIONS_DIR: migrationsDir,
          LCB_BACKUP_JOBS: "1",
        },
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("do not match checkout migrations");
      expect(existsSync(psqlCalled)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("deploy/live/grants.sql least-privilege enforcement", { timeout: 60_000 }, () => {
  const prefix = `lcb_g_${randomBytes(5).toString("hex")}_`;
  const roles = {
    migrate: `${prefix}migrate`,
    api: `${prefix}api`,
    import: `${prefix}import`,
    publisher: `${prefix}publish`,
    monitor: `${prefix}monitor`,
    backup: `${prefix}backup`,
    serviceLcb: `${prefix}lcb`,
  };

  let database: TestDatabase;
  let folder: string;
  let superuser = false;
  let hadPublicTemp = false;
  let shopId = 0;
  let stockImports = 0;
  const createdRoles: string[] = [];
  const submissions: string[] = [];
  let priorPublication: (typeof searchPublication.$inferSelect)[] = [];

  const runSql = (statement: string) => database.rows(sql.raw(statement));

  const applyGrants = async () => {
    const vars = {
      api_role: roles.api,
      import_role: roles.import,
      publisher_role: roles.publisher,
      monitor_role: roles.monitor,
      backup_role: roles.backup,
      service_login: roles.serviceLcb,
    };
    if (database.backend === "postgres" && process.env.DATABASE_URL) {
      const { env: pgEnv, cleanup } = pgEnvFromUrl(process.env.DATABASE_URL, folder);
      try {
        const args = [
          "-X",
          "-v",
          "ON_ERROR_STOP=1",
          ...Object.entries(vars).flatMap(([k, v]) => ["-v", `${k}=${v}`]),
          "-f",
          GRANTS_SQL,
        ];
        const childEnv = { ...process.env, ...pgEnv };
        delete childEnv.DATABASE_URL;
        const result = spawnSync("psql", args, { encoding: "utf8", env: childEnv });
        expect(result.error).toBeUndefined();
        expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      } finally {
        cleanup();
      }
      return;
    }
    const rendered = renderGrantsSqlForDirectExec(vars);
    const client = (
      database.db as unknown as { $client?: { exec?: (s: string) => Promise<unknown> } }
    ).$client;
    if (typeof client?.exec === "function") {
      await client.exec(rendered);
      return;
    }
    await runSql(rendered);
  };

  const asRole = async <T>(role: string, work: () => Promise<T>): Promise<T> => {
    await runSql(`SET ROLE "${role}"`);
    try {
      return await work();
    } finally {
      await runSql("RESET ROLE");
      await runSql("SELECT pg_advisory_unlock_all()");
    }
  };

  beforeAll(async () => {
    database = await openTestDatabase();
    folder = mkdtempSync(join(tmpdir(), "lcb-grants-test-"));
    priorPublication = await database.db.select().from(searchPublication);

    const [pubTemp] = await database.rows<{ has_temp: boolean }>(
      sql`SELECT has_database_privilege('public', current_database(), 'TEMP') AS has_temp`,
    );
    hadPublicTemp = pubTemp?.has_temp === true;

    await resetShops(database);
    await resetScryfall(database);
    await database.rows(sql`DELETE FROM deck_submission`);
    await database.rows(sql`DELETE FROM moxfield_pace`);
    await database.rows(sql`DELETE FROM search_publication`);

    await importSnapshot(database, { sets: setListLines, printings: [syntheticPrinting(1)] });
    await loadShops(database.db, testShops);
    const [foundShop] = await database.rows<{ id: number }>(
      sql`SELECT id FROM shop WHERE slug = ${SHOP}`,
    );
    shopId = foundShop!.id;

    const seedFile = join(folder, "seed-stock.json");
    writeFileSync(seedFile, JSON.stringify(LINES));
    const seedOutcome = await importStockFile(database.db, SHOP, seedFile, { force: true });
    expect(seedOutcome).toMatchObject({ status: "succeeded" });
    await database.rows(
      sql`UPDATE search_publication SET published_revision = revision, generation = repeat('0', 64) WHERE id = 1`,
    );

    const [account] = await database.rows<{ rolsuper: boolean }>(
      sql`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`,
    );
    superuser = account?.rolsuper === true;
    if (!superuser) return;

    for (const role of Object.values(roles)) {
      await runSql(
        `CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT`,
      );
      createdRoles.push(role);
    }

    // Mirror postgres-setup.sh: default `lcb` login inherits ONLY `api_role`.
    await runSql(`GRANT "${roles.api}" TO "${roles.serviceLcb}"`);
    await runSql(
      `GRANT EXECUTE ON FUNCTION pg_catalog.pg_logical_emit_message(boolean, text, text, boolean) TO "${roles.migrate}"`,
    );

    // Apply grants.sql once, then inject accidental direct drift on runtime roles,
    // `serviceLcb`, and `PUBLIC TEMPORARY`, and re-apply to prove drift revocation.
    await applyGrants();
    await runSql(`GRANT SELECT ON public.import_run TO "${roles.api}"`);
    await runSql(`GRANT INSERT ON public.shop_click TO "${roles.monitor}"`);
    await runSql(`GRANT SELECT ON public.import_run TO "${roles.serviceLcb}"`);
    await runSql(`GRANT UPDATE ON public.stock_line TO "${roles.serviceLcb}"`);
    await runSql(
      `DO $$ BEGIN EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO %I', current_database(), '${roles.serviceLcb}'); END $$`,
    );
    await runSql(
      `DO $$ BEGIN EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO PUBLIC', current_database()); END $$`,
    );
    await applyGrants();
  });

  beforeEach((context) => {
    context.skip(!superuser, "Creating test roles requires a Postgres superuser");
  });

  afterEach(() => {
    resetSubmissionSweep();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    const cleanupErrors: unknown[] = [];
    try {
      await runSql("RESET ROLE").catch((err) => cleanupErrors.push(err));
      await runSql("SELECT pg_advisory_unlock_all()").catch((err) => cleanupErrors.push(err));
      if (superuser && hadPublicTemp) {
        await runSql(
          `DO $$ BEGIN EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO PUBLIC', current_database()); END $$`,
        ).catch((err) => cleanupErrors.push(err));
      }
      for (const role of [...createdRoles].reverse()) {
        try {
          if (role === roles.backup) {
            await runSql(`REVOKE pg_read_all_data FROM "${role}"`);
          }
          await runSql(`DROP OWNED BY "${role}"`);
          await runSql(`DROP ROLE IF EXISTS "${role}"`);
        } catch (err) {
          cleanupErrors.push(err);
        }
      }
      for (const id of submissions) {
        await database.rows(sql`DELETE FROM deck_submission WHERE id = ${id}`);
      }
      await database.rows(sql`DELETE FROM moxfield_pace`);
      await database.rows(sql`DELETE FROM search_publication`);
      if (priorPublication.length > 0) {
        await database.db.insert(searchPublication).values(priorPublication);
      }
      await resetShops(database);
      await resetScryfall(database);
    } finally {
      await database.close();
      rmSync(folder, { recursive: true, force: true });
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, "live-postgres-grants cleanup failed");
    }
  });

  it("executes the exact pg_ident_file_mappings, pg_hba_file_rules, and locale summary queries without SQL errors (no 42703 / 42725)", async () => {
    const identSql = extractMarkedSql(POSTGRES_SETUP_SH, "LCB_VERIFY_IDENT_SQL");
    const hbaSql = extractMarkedSql(POSTGRES_SETUP_SH, "LCB_VERIFY_HBA_SQL");
    expect(identSql).toContain("pg_username");
    expect(identSql).not.toContain("pg_user_name");

    const identRows = await runSql(identSql);
    const hbaRows = await runSql(hbaSql);
    expect(identRows).toHaveLength(1);
    expect(hbaRows).toHaveLength(1);

    // Regression check for SQLSTATE 42725: datlocprovider ("char") must cast to text before ||.
    const [localeSummary] = await database.rows<{ info: string }>(sql`
      SELECT pg_encoding_to_char(encoding) || '|' || datlocprovider::text || '|' || coalesce(datlocale, '') AS info
      FROM pg_catalog.pg_database
      WHERE datname = current_database()
    `);
    expect(localeSummary?.info).toMatch(/^UTF8\|[bci]\|/);
  });

  it("reconciles unauthorized role memberships across ALL 7 managed roles (including monitor granted publisher)", async () => {
    const reconcileSql = extractMarkedSql(POSTGRES_SETUP_SH, "LCB_RECONCILE_ROLES_SQL");
    const runReconcile = async () => {
      await database.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('lcb.migrate_role', ${roles.migrate}, true)`);
        await tx.execute(sql`SELECT set_config('lcb.api_role', ${roles.api}, true)`);
        await tx.execute(sql`SELECT set_config('lcb.import_role', ${roles.import}, true)`);
        await tx.execute(sql`SELECT set_config('lcb.publisher_role', ${roles.publisher}, true)`);
        await tx.execute(sql`SELECT set_config('lcb.monitor_role', ${roles.monitor}, true)`);
        await tx.execute(sql`SELECT set_config('lcb.backup_role', ${roles.backup}, true)`);
        await tx.execute(sql`SELECT set_config('lcb.service_login', ${roles.serviceLcb}, true)`);
        await tx.execute(sql.raw(reconcileSql));
      });
      await applyGrants();
    };

    // Inject unauthorized role grants: give monitor -> publisher (column UPDATE escalation) and import -> pg_read_all_data.
    await runSql(`GRANT "${roles.publisher}" TO "${roles.monitor}"`);
    await runSql(`GRANT pg_read_all_data TO "${roles.import}"`);
    try {
      const [before] = await database.rows<{ mon_upd: boolean; imp_read_all: boolean }>(sql`
        SELECT
          has_column_privilege(${roles.monitor}, 'public.search_publication', 'published_revision', 'UPDATE') AS mon_upd,
          pg_has_role(${roles.import}, 'pg_read_all_data', 'MEMBER') AS imp_read_all
      `);
      expect(before).toEqual({ mon_upd: true, imp_read_all: true });

      // Execute the EXACT production reconciliation block from postgres-setup.sh, then re-apply grants.sql.
      await runReconcile();

      const [after] = await database.rows<{
        mon_upd: boolean;
        imp_read_all: boolean;
        lcb_has_api: boolean;
        bkp_has_read_all: boolean;
      }>(sql`
        SELECT
          has_column_privilege(${roles.monitor}, 'public.search_publication', 'published_revision', 'UPDATE') AS mon_upd,
          pg_has_role(${roles.import}, 'pg_read_all_data', 'MEMBER') AS imp_read_all,
          pg_has_role(${roles.serviceLcb}, ${roles.api}, 'USAGE') AS lcb_has_api,
          pg_has_role(${roles.backup}, 'pg_read_all_data', 'MEMBER') AS bkp_has_read_all
      `);
      expect(after).toEqual({
        mon_upd: false,
        imp_read_all: false,
        lcb_has_api: true,
        bkp_has_read_all: true,
      });

      await asRole(roles.monitor, async () => {
        await expectRefused(
          () => database.rows(sql`UPDATE search_publication SET published_revision = 0`),
          "monitor UPDATE search_publication after reconciliation",
        );
      });
      await asRole(roles.import, async () => {
        await expectRefused(
          () => database.rows(sql`SELECT * FROM shop_click`),
          "import SELECT shop_click after reconciliation",
        );
      });
    } finally {
      await runReconcile();
    }
  });

  it("grants fresh-install CONNECT to all 6 runtime roles even before grants.sql runs", async () => {
    // Mirrors postgres-setup.sh setup_roles_and_db() on a fresh unmigrated DB (REVOKE ALL FROM PUBLIC,
    // GRANT CONNECT to the 6 runtime roles without running grants.sql) inside a rolled-back transaction.
    const runtimeRoles = [
      roles.serviceLcb,
      roles.api,
      roles.import,
      roles.publisher,
      roles.monitor,
      roles.backup,
    ];
    const rollbackSentinel = new Error("intentional-rollback");
    await expect(
      database.db.transaction(async (tx) => {
        await tx.execute(
          sql.raw(
            `DO $$ BEGIN EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()); END $$`,
          ),
        );
        const roleList = runtimeRoles.map((r) => `"${r}"`).join(", ");
        await tx.execute(
          sql.raw(
            `DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO ${roleList}', current_database()); END $$`,
          ),
        );
        for (const r of runtimeRoles) {
          const res = await tx.execute(sql`
            SELECT
              has_database_privilege(${r}, current_database(), 'CONNECT') AS can_connect,
              has_database_privilege(${r}, current_database(), 'TEMP') AS can_temp
          `);
          const row = (
            Array.isArray(res)
              ? res[0]
              : (res as { rows: { can_connect: boolean; can_temp: boolean }[] }).rows[0]
          ) as {
            can_connect: boolean;
            can_temp: boolean;
          };
          expect(row.can_connect, `${r} CONNECT`).toBe(true);
        }
        throw rollbackSentinel;
      }),
    ).rejects.toThrow(rollbackSentinel);
  });

  it("enforces least privilege for api_role including negative CREATE TEMP TABLE", async () => {
    await asRole(roles.api, async () => {
      const found = await search(database.db, { text: "lightning" });
      expect(found.ok && found.cards).toHaveLength(1);

      expect(
        await recordShopClick(database.db, {
          slug: SHOP,
          page: "card",
          scryfallId: syntheticId(1),
        }),
      ).toBe(true);

      const submissionId = randomUUID();
      submissions.push(submissionId);
      const db = () => database.db;
      const firstAttempt = submissionAttempt(db, submissionId, { recovery: false });
      expect(await firstAttempt.claim()).toBe("claimed");
      const recoveryAttempt = submissionAttempt(db, submissionId, { recovery: true });
      expect(await recoveryAttempt.claim()).toBe("claimed");
      await recoveryAttempt.release();
      await sweepSubmissions(db);

      await database.rows(sql`
        INSERT INTO moxfield_pace (id, last_reason)
        VALUES (1, 'grants-test')
        ON CONFLICT (id) DO UPDATE SET last_reason = EXCLUDED.last_reason, updated_at = now()
      `);

      const gen = await publishedGeneration(database.db, performance.now() + 5_000);
      expect(gen).toMatch(/^[0-9a-f]{64}$/);

      // Response-cache freshness readers run on lcb_api (pg_class, pg_database, pg_stat_get_*,
      // search_publication, shop, shop_weekly_event, stock_arrival, card_printing_image).
      const deadline = performance.now() + 5_000;
      const [searchFresh, cardFresh, shopsFresh] = await Promise.all([
        readSearchFreshness(database.db, deadline),
        readCardFreshness(database.db, deadline),
        readShopsFreshness(database.db, deadline),
      ]);
      expect(searchFresh).toMatchObject({ generation: gen });
      expect(cardFresh).toMatchObject({ generation: gen });
      expect(cardFresh?.cardAux.length).toBeGreaterThan(0);
      expect(shopsFresh).toMatchObject({ generation: gen });
      expect(shopsFresh?.shopsFp.length).toBeGreaterThan(0);

      await expectRefused(
        () => database.rows(sql`CREATE TEMP TABLE lcb_api_temp_denied (id int)`),
        "api CREATE TEMP TABLE",
      );
      await expectRefused(
        () => database.rows(sql`SELECT id FROM import_run`),
        "api SELECT import_run",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM shop_click`),
        "api SELECT shop_click",
      );
      await expectRefused(
        () => database.rows(sql`UPDATE stock_line SET in_stock = false`),
        "api UPDATE stock_line",
      );
      await expectRefused(
        () => database.rows(sql`DELETE FROM card_printing WHERE scryfall_id = ${syntheticId(1)}`),
        "api DELETE card_printing",
      );
      await expectRefused(
        () =>
          database.rows(sql`DELETE FROM card_printing_image WHERE scryfall_id = ${syntheticId(1)}`),
        "api DELETE card_printing_image",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM card_printing_hash`),
        "api SELECT card_printing_hash",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM dropped_stock_line`),
        "api SELECT dropped_stock_line",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM card_symbol`),
        "api SELECT card_symbol",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM drizzle.__drizzle_migrations`),
        "api SELECT drizzle.__drizzle_migrations",
      );
    });
  });

  it("revokes legacy direct grants on default lcb login and keeps it strictly at player-API rights", async () => {
    // Remember beforeAll injected direct SELECT on import_run, UPDATE on stock_line, and DB TEMP
    // onto serviceLcb before re-running grants.sql — verify ALL were stripped cleanly.
    const [effective] = await database.rows<{
      has_read_all: boolean;
      has_backup: boolean;
      can_set_backup: boolean;
      can_set_import: boolean;
      can_set_migrate: boolean;
      can_use_api: boolean;
      has_temp: boolean;
      can_select_import_run: boolean;
      can_update_stock: boolean;
    }>(sql`
      SELECT
        pg_has_role(${roles.serviceLcb}, 'pg_read_all_data', 'MEMBER') AS has_read_all,
        pg_has_role(${roles.serviceLcb}, ${roles.backup}, 'MEMBER') AS has_backup,
        pg_has_role(${roles.serviceLcb}, ${roles.backup}, 'SET') AS can_set_backup,
        pg_has_role(${roles.serviceLcb}, ${roles.import}, 'SET') AS can_set_import,
        pg_has_role(${roles.serviceLcb}, ${roles.migrate}, 'SET') AS can_set_migrate,
        pg_has_role(${roles.serviceLcb}, ${roles.api}, 'USAGE') AS can_use_api,
        has_database_privilege(${roles.serviceLcb}, current_database(), 'TEMP') AS has_temp,
        has_table_privilege(${roles.serviceLcb}, 'public.import_run', 'SELECT') AS can_select_import_run,
        has_table_privilege(${roles.serviceLcb}, 'public.stock_line', 'UPDATE') AS can_update_stock
    `);
    expect(effective).toEqual({
      has_read_all: false,
      has_backup: false,
      can_set_backup: false,
      can_set_import: false,
      can_set_migrate: false,
      can_use_api: true,
      has_temp: false,
      can_select_import_run: false,
      can_update_stock: false,
    });

    await asRole(roles.serviceLcb, async () => {
      const found = await search(database.db, { text: "lightning" });
      expect(found.ok && found.cards).toHaveLength(1);
      expect(
        await recordShopClick(database.db, {
          slug: SHOP,
          page: "card",
          scryfallId: syntheticId(1),
        }),
      ).toBe(true);

      await expectRefused(
        () => database.rows(sql`SELECT * FROM shop_click`),
        "lcb SELECT shop_click",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM import_run`),
        "lcb SELECT import_run",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM drizzle.__drizzle_migrations`),
        "lcb SELECT drizzle.__drizzle_migrations",
      );
      await expectRefused(
        () => database.rows(sql`UPDATE stock_line SET in_stock = false`),
        "lcb UPDATE stock_line",
      );
      await expectRefused(
        () => database.rows(sql`CREATE TEMP TABLE lcb_service_temp_denied (id int)`),
        "lcb CREATE TEMP TABLE",
      );
    });

    if (database.backend === "postgres" && process.env.DATABASE_URL) {
      const probe = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
      try {
        await probe.unsafe(`SET SESSION AUTHORIZATION "${roles.serviceLcb}"`);
        for (const target of [roles.backup, roles.import, roles.migrate]) {
          await expectRefused(() => probe.unsafe(`SET ROLE "${target}"`), `lcb SET ROLE ${target}`);
        }
      } finally {
        await probe.end();
      }
    }
  });

  it("enforces least privilege for import_role including TEMP staging, triggers, PG 18 MAINTAIN, and post-import publishImports()", async () => {
    await asRole(roles.import, async () => {
      const file = join(folder, `import-${++stockImports}.json`);
      writeFileSync(file, JSON.stringify(LINES));
      const { db } = database;
      const connection = {
        withSession: <T>(
          work: (
            tx: typeof db,
            stage: Parameters<Parameters<typeof db.withSession>[0]>[1],
          ) => Promise<T>,
        ) => work(db, (table, staged) => insertRows(db, table, staged)),
      };
      const outcome = await importStockFile(connection, SHOP, file, { force: true });
      expect(outcome).toMatchObject({ status: "succeeded" });

      const loaded = await loadShops(database.db, testShops);
      expect(loaded.notInFile).toEqual([]);

      const rev = await recordSearchChange(database.db, "stock");
      expect(rev).toBeGreaterThan(0n);

      await database.rows(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY public.card_name`);

      await database.rows(
        sql`UPDATE card_printing SET updated_at = now() WHERE scryfall_id = ${syntheticId(1)}`,
      );
      // Non-revision-bumping importers (rulings, set-symbols, redated prices) flush pgstat on commit.
      await database.rows(sql`SELECT pg_stat_force_next_flush()`);

      // Post-import search publication ack (lcb-import@.service runs publishImports() on lcb_import):
      // Drizzle's `db.insert(searchPublication).values({ id: 1, revision: 0n, fullRevision: 0n }).onConflictDoNothing()`
      // emits an INSERT naming all 5 columns (with DEFAULT for published_revision and generation).
      await database.db
        .insert(searchPublication)
        .values({ id: 1, revision: 0n, fullRevision: 0n })
        .onConflictDoNothing();
      await database.rows(sql`
        INSERT INTO search_publication (id, revision, full_revision, published_revision, generation)
        VALUES (1, 0, 0, DEFAULT, DEFAULT)
        ON CONFLICT DO NOTHING
      `);
      const generation = randomBytes(32).toString("hex");
      await database.db
        .update(searchPublication)
        .set({ publishedRevision: sql`${searchPublication.revision}`, generation })
        .where(eq(searchPublication.id, 1));
      expect(await searchPublicationStatus(database.db)).toMatchObject({
        confirmed: true,
        pending: 0,
      });

      // Refused operations (42501): cannot mutate non-published_at columns of import_run,
      // cannot touch player click/deck/pace tables, card_symbol, or drizzle migrations.
      await expectRefused(
        () => database.rows(sql`UPDATE import_run SET error = 'tampered'`),
        "import UPDATE import_run.error",
      );
      await expectRefused(
        () => database.rows(sql`DELETE FROM import_run`),
        "import DELETE import_run",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM shop_click`),
        "import SELECT shop_click",
      );
      await expectRefused(
        () =>
          database.rows(
            sql`INSERT INTO shop_click (shop_id, scryfall_id, page) VALUES (${shopId}, ${syntheticId(1)}, 'card')`,
          ),
        "import INSERT shop_click",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM deck_submission`),
        "import SELECT deck_submission",
      );
      await expectRefused(
        () => database.rows(sql`INSERT INTO deck_submission (id) VALUES (${randomUUID()})`),
        "import INSERT deck_submission",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM moxfield_pace`),
        "import SELECT moxfield_pace",
      );
      await expectRefused(
        () => database.rows(sql`UPDATE moxfield_pace SET last_reason = 'nope'`),
        "import UPDATE moxfield_pace",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM card_symbol`),
        "import SELECT card_symbol",
      );
      await expectRefused(
        () => database.rows(sql`SELECT * FROM drizzle.__drizzle_migrations`),
        "import SELECT drizzle.__drizzle_migrations",
      );
    });
  });

  it("lets import_role write card_printing before grants.sql grants card_printing_image via hardened SECURITY DEFINER trigger", async () => {
    const id = syntheticId(99);
    const tail = `/${id[0]}/${id[1]}/${id}.webp?`;
    const uris = (ts: string) => ({
      thumb: `https://cards.scryfall.io/thumb/front${tail}${ts}`,
      grid: `https://cards.scryfall.io/grid/front${tail}${ts}`,
      display: `https://cards.scryfall.io/display/front${tail}${ts}`,
    });
    const inserted = syntheticPrinting(99, {
      set_name: "Pre-Grant Set",
      image_uris: uris("1783941999"),
    });
    const updated = syntheticPrinting(99, {
      set_name: "Updated Pre-Grant Set",
      image_uris: uris("1783942000"),
    });

    // Simulate the window after the migration commits and before deploy/live/grants.sql runs.
    await runSql(
      `REVOKE ALL PRIVILEGES ON TABLE public.card_printing_image FROM "${roles.import}"`,
    );
    try {
      const [fnPriv] = await database.rows<{ can_exec: boolean }>(sql`
        SELECT has_function_privilege(${roles.import}, 'public.sync_card_printing_image()', 'EXECUTE') AS can_exec
      `);
      expect(fnPriv?.can_exec).toBe(false);

      await asRole(roles.import, async () => {
        await expectRefused(
          () => database.rows(sql`SELECT * FROM card_printing_image`),
          "pre-grant import SELECT card_printing_image",
        );
        await expectRefused(
          () =>
            database.rows(
              sql`INSERT INTO card_printing_image (scryfall_id, image_spec) VALUES (${id}::uuid, '')`,
            ),
          "pre-grant import INSERT card_printing_image",
        );
        await expectRefused(
          () =>
            database.rows(
              sql`UPDATE card_printing_image SET image_spec = '' WHERE scryfall_id = ${id}::uuid`,
            ),
          "pre-grant import UPDATE card_printing_image",
        );
        await expectRefused(
          () => database.rows(sql`DELETE FROM card_printing_image WHERE scryfall_id = ${id}::uuid`),
          "pre-grant import DELETE card_printing_image",
        );

        await database.rows(
          sql`INSERT INTO card_printing (data) VALUES (${inserted}::text::jsonb)`,
        );
      });

      const [afterInsert] = await database.rows<{
        image_spec: string | null;
        set_name: string | null;
      }>(sql`
        SELECT image_spec, set_name FROM card_printing_image WHERE scryfall_id = ${id}::uuid
      `);
      expect(afterInsert).toEqual({ image_spec: "c:1783941999", set_name: "Pre-Grant Set" });

      await asRole(roles.import, async () => {
        await database.rows(sql`
          UPDATE card_printing SET data = ${updated}::text::jsonb WHERE scryfall_id = ${id}::uuid
        `);
      });

      const [afterUpdate] = await database.rows<{
        image_spec: string | null;
        set_name: string | null;
      }>(sql`
        SELECT image_spec, set_name FROM card_printing_image WHERE scryfall_id = ${id}::uuid
      `);
      expect(afterUpdate).toEqual({
        image_spec: "c:1783942000",
        set_name: "Updated Pre-Grant Set",
      });

      await asRole(roles.import, async () => {
        await expectRefused(
          () => database.rows(sql`DELETE FROM card_printing WHERE scryfall_id = ${id}::uuid`),
          "import DELETE card_printing (soft-deleted via missing_since)",
        );
      });

      await database.rows(sql`DELETE FROM card_printing WHERE scryfall_id = ${id}::uuid`);
      const afterDelete = await database.rows(sql`
        SELECT 1 FROM card_printing_image WHERE scryfall_id = ${id}::uuid
      `);
      expect(afterDelete).toEqual([]);
    } finally {
      await database.rows(sql`DELETE FROM card_printing WHERE scryfall_id = ${id}::uuid`);
      await applyGrants();
    }
  });

  it("revokes EXECUTE on sync_card_printing_image() from PUBLIC and all runtime roles after a --no-acl restore", async () => {
    const id = syntheticId(100);
    const tail = `/${id[0]}/${id[1]}/${id}.webp?`;
    const uris = (ts: string) => ({
      thumb: `https://cards.scryfall.io/thumb/front${tail}${ts}`,
      grid: `https://cards.scryfall.io/grid/front${tail}${ts}`,
      display: `https://cards.scryfall.io/display/front${tail}${ts}`,
    });
    const inserted = syntheticPrinting(100, {
      set_name: "Restored Set",
      image_uris: uris("1783942100"),
    });
    const updated = syntheticPrinting(100, {
      set_name: "Updated Restored Set",
      image_uris: uris("1783942101"),
    });
    const runtimeRoles = [
      roles.api,
      roles.import,
      roles.publisher,
      roles.monitor,
      roles.backup,
      roles.serviceLcb,
    ];

    try {
      // Simulate `pg_restore --no-acl` recreating sync_card_printing_image() with default PUBLIC
      // EXECUTE plus any drifted direct grants to managed roles or service_login.
      const roleList = runtimeRoles.map((r) => `"${r}"`).join(", ");
      await runSql(
        `GRANT EXECUTE ON FUNCTION public.sync_card_printing_image() TO PUBLIC, ${roleList}`,
      );
      const [before] = await database.rows<{ pub_exec: boolean }>(sql`
        SELECT has_function_privilege('public', 'public.sync_card_printing_image()', 'EXECUTE') AS pub_exec
      `);
      expect(before?.pub_exec).toBe(true);

      await applyGrants();

      const [afterPub] = await database.rows<{ pub_exec: boolean }>(sql`
        SELECT has_function_privilege('public', 'public.sync_card_printing_image()', 'EXECUTE') AS pub_exec
      `);
      expect(afterPub?.pub_exec).toBe(false);

      for (const role of runtimeRoles) {
        const [priv] = await database.rows<{ can_exec: boolean }>(sql`
          SELECT has_function_privilege(${role}, 'public.sync_card_printing_image()', 'EXECUTE') AS can_exec
        `);
        expect(priv?.can_exec, `${role} EXECUTE sync_card_printing_image()`).toBe(false);
      }

      // import_role's INSERT and UPDATE on card_printing still fire the SECURITY DEFINER trigger.
      await asRole(roles.import, async () => {
        await database.rows(
          sql`INSERT INTO card_printing (data) VALUES (${inserted}::text::jsonb)`,
        );
        await database.rows(sql`
          UPDATE card_printing SET data = ${updated}::text::jsonb WHERE scryfall_id = ${id}::uuid
        `);
      });

      const [synced] = await database.rows<{
        image_spec: string | null;
        set_name: string | null;
      }>(sql`
        SELECT image_spec, set_name FROM card_printing_image WHERE scryfall_id = ${id}::uuid
      `);
      expect(synced).toEqual({
        image_spec: "c:1783942101",
        set_name: "Updated Restored Set",
      });
    } finally {
      await database.rows(sql`DELETE FROM card_printing WHERE scryfall_id = ${id}::uuid`);
      await applyGrants();
    }
  });

  it("enforces least privilege for publisher_role including date_published_imports() trigger and negative TEMP", async () => {
    await asRole(roles.import, async () => {
      const file = join(folder, `import-${++stockImports}.json`);
      writeFileSync(file, JSON.stringify(LINES));
      const { db } = database;
      const connection = {
        withSession: <T>(
          work: (
            tx: typeof db,
            stage: Parameters<Parameters<typeof db.withSession>[0]>[1],
          ) => Promise<T>,
        ) => work(db, (table, staged) => insertRows(db, table, staged)),
      };
      await importStockFile(connection, SHOP, file, { force: true });
    });

    await asRole(roles.publisher, async () => {
      for (const table of [
        "card_printing",
        "card_printing_image",
        "card_set",
        "card_keyword",
        "digital_printing",
        "card_type",
        "card_name",
        "card_name_index",
        "card_name_vocab",
        "card_name_vkey",
        "card_name_mwkey",
        "card_price",
        "shop",
        "stock_line",
        "stock_arrival",
        "tag",
        "tagging",
        "card_search_facts",
        "printing_search_facts",
        "search_facts_state",
        "spatial_ref_sys",
      ]) {
        await runSql(`SELECT 1 FROM public.${table} LIMIT 1`);
      }

      const generation = randomBytes(32).toString("hex");
      await database.db
        .insert(searchPublication)
        .values({ id: 1, revision: 0n, fullRevision: 0n })
        .onConflictDoNothing();
      await database.db
        .update(searchPublication)
        .set({ publishedRevision: sql`${searchPublication.revision}`, generation })
        .where(eq(searchPublication.id, 1));
      expect(await searchPublicationStatus(database.db)).toMatchObject({
        confirmed: true,
        pending: 0,
      });

      await expectRefused(
        () => database.rows(sql`CREATE TEMP TABLE lcb_pub_temp_denied (id int)`),
        "publisher CREATE TEMP TABLE",
      );
      await expectRefused(
        () =>
          database.rows(
            sql`INSERT INTO shop_click (shop_id, scryfall_id, page) VALUES (${shopId}, ${syntheticId(1)}, 'card')`,
          ),
        "publisher INSERT shop_click",
      );
      await expectRefused(
        () =>
          database.rows(sql`
            INSERT INTO stock_line (shop_id, scryfall_id, finish, condition, lang, in_stock, source)
            VALUES (${shopId}, ${syntheticId(1)}, 'foil', 'damaged', 'en', true, 'test')
          `),
        "publisher INSERT stock_line",
      );
      await expectRefused(
        () => database.rows(sql`SELECT error FROM import_run`),
        "publisher SELECT import_run.error",
      );
      await expectRefused(
        () => database.rows(sql`UPDATE search_publication SET revision = 9999`),
        "publisher UPDATE search_publication.revision",
      );
    });
  });

  it("enforces least privilege for monitor_role (read-only stock check & watchdog, negative TEMP)", async () => {
    const alertDir = mkdtempSync(join(folder, "stock-check-"));
    await asRole(roles.monitor, async () => {
      const status = await checkStock(database.db, {
        slug: SHOP,
        firstDay: "2026-11-01",
        directory: alertDir,
        now: new Date("2026-11-01T12:01:00Z"),
        service: () => "unavailable",
      });
      expect(status.source).toBe(`stock:${SHOP}`);
      expect(await searchPublicationStatus(database.db)).toMatchObject({ confirmed: true });

      await expectRefused(
        () => database.rows(sql`CREATE TEMP TABLE lcb_mon_temp_denied (id int)`),
        "monitor CREATE TEMP TABLE",
      );
      await expectRefused(
        () => database.rows(sql`SELECT error FROM import_run`),
        "monitor SELECT import_run.error",
      );
      await expectRefused(
        () =>
          database.rows(sql`
            INSERT INTO import_run (source, status, started_at, finished_at, counts)
            VALUES ('monitor-test', 'succeeded', now(), now(), '{}'::jsonb)
          `),
        "monitor INSERT import_run",
      );
      await expectRefused(
        () => database.rows(sql`UPDATE search_publication SET published_revision = 0`),
        "monitor UPDATE search_publication",
      );
      await expectRefused(
        () =>
          database.rows(
            sql`INSERT INTO shop_click (shop_id, scryfall_id, page) VALUES (${shopId}, ${syntheticId(1)}, 'card')`,
          ),
        "monitor INSERT shop_click",
      );
    });
  });

  it("enforces read-only full-data access for backup_role including negative TEMP", async () => {
    await asRole(roles.backup, async () => {
      await database.rows(sql`SELECT count(*) FROM public.shop`);
      await database.rows(sql`SELECT count(*) FROM public.import_run`);
      await database.rows(sql`SELECT count(*) FROM public.shop_click`);
      await database.rows(sql`SELECT count(*) FROM drizzle.__drizzle_migrations`);

      await expectRefused(
        () => database.rows(sql`CREATE TEMP TABLE lcb_bkp_temp_denied (id int)`),
        "backup CREATE TEMP TABLE",
      );
      await expectRefused(
        () =>
          database.rows(
            sql`INSERT INTO shop_click (shop_id, scryfall_id, page) VALUES (${shopId}, ${syntheticId(1)}, 'card')`,
          ),
        "backup INSERT shop_click",
      );
      await expectRefused(
        () => database.rows(sql`UPDATE search_publication SET published_revision = 0`),
        "backup UPDATE search_publication",
      );
    });
  });

  it("executes the exact production ownership-repair SQL from backup.sh over all real tables and identity/serial sequences without 0A000", async () => {
    const productionRepairSql = extractMarkedSql(BACKUP_SH, "LCB_OWNERSHIP_REPAIR_SQL");
    expect(productionRepairSql).toContain("AND d.deptype IN ('a', 'i')");
    // Verify postgres-setup.sh uses the exact same sequence dependency exclusion guard.
    expect(readFileSync(POSTGRES_SETUP_SH, "utf8")).toContain("AND d.deptype IN ('a', 'i')");

    // Run inside a rolled-back transaction against ALL real migrated tables, identity sequences
    // (shop_id_seq, shop_weekly_event_id_seq, import_run_id_seq), Drizzle's SERIAL sequence,
    // card_name matview, functions, and enums — leaving the shared worker database untouched.
    const rollbackSentinel = new Error("intentional-rollback");
    await expect(
      database.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('lcb.migrate_role', ${roles.migrate}, true)`);
        await tx.execute(sql.raw(productionRepairSql));

        const seqOwners = await tx.execute(sql`
          SELECT n.nspname || '.' || c.relname AS name, pg_get_userbyid(c.relowner)::text AS owner
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname IN ('public', 'drizzle') AND c.relkind = 'S'
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
          ORDER BY 1
        `);
        const seqRows = (
          Array.isArray(seqOwners)
            ? seqOwners
            : (seqOwners as { rows: { name: string; owner: string }[] }).rows
        ) as {
          name: string;
          owner: string;
        }[];
        expect(seqRows.map((r) => r.name)).toEqual(
          expect.arrayContaining([
            "drizzle.__drizzle_migrations_id_seq",
            "public.import_run_id_seq",
            "public.shop_id_seq",
            "public.shop_weekly_event_id_seq",
          ]),
        );
        for (const row of seqRows) {
          expect(row.owner, row.name).toBe(roles.migrate);
        }

        // Zero non-extension user objects in public/drizzle left under another owner.
        const foreignResult = await tx.execute(sql`
          SELECT count(*)::int AS n
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname IN ('public', 'drizzle')
            AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
            AND pg_get_userbyid(c.relowner) <> ${roles.migrate}
        `);
        const foreignRows = (
          Array.isArray(foreignResult)
            ? foreignResult
            : (foreignResult as { rows: { n: number }[] }).rows
        ) as { n: number }[];
        expect(foreignRows[0]?.n).toBe(0);

        // PostGIS extension table spatial_ref_sys must NOT be reassigned.
        const postgisResult = await tx.execute(sql`
          SELECT pg_get_userbyid(relowner)::text AS owner
          FROM pg_catalog.pg_class
          WHERE oid = 'public.spatial_ref_sys'::regclass
        `);
        const postgisRows = (
          Array.isArray(postgisResult)
            ? postgisResult
            : (postgisResult as { rows: { owner: string }[] }).rows
        ) as { owner: string }[];
        expect(postgisRows[0]?.owner).not.toBe(roles.migrate);

        const fnPrivResult = await tx.execute(sql`
          SELECT has_function_privilege(
            ${roles.migrate},
            'pg_catalog.pg_logical_emit_message(boolean, text, text, boolean)',
            'EXECUTE'
          ) AS can_exec
        `);
        const fnPrivRows = (
          Array.isArray(fnPrivResult)
            ? fnPrivResult
            : (fnPrivResult as { rows: { can_exec: boolean }[] }).rows
        ) as { can_exec: boolean }[];
        expect(fnPrivRows[0]?.can_exec).toBe(true);

        throw rollbackSentinel;
      }),
    ).rejects.toThrow(rollbackSentinel);
  });
});

// Real PostgreSQL 18 lifecycle check against the REAL migrated schema (all 89 checkout migrations).
describe("deploy/live/backup.sh live PostgreSQL 18 lifecycle", { timeout: 60_000 }, () => {
  let database: TestDatabase;
  let canCreateDb = false;
  let isSuperuser = false;
  let pgBinDir: string | undefined;
  let pgClientSkipReason: string | undefined;

  beforeAll(async () => {
    database = await openTestDatabase();
    if (database.backend !== "postgres") return;
    const [row] = await database.rows<{ rolcreatedb: boolean; rolsuper: boolean }>(
      sql`SELECT rolcreatedb, rolsuper FROM pg_roles WHERE rolname = current_user`,
    );
    canCreateDb = row?.rolcreatedb === true;
    isSuperuser = row?.rolsuper === true;

    const [versionRow] = await database.rows<{ server_version_num: string }>(
      sql`SHOW server_version_num`,
    );
    const serverMajor = Math.floor(Number(versionRow?.server_version_num ?? 0) / 10000);
    if (serverMajor > 0) {
      const versionedDir = `/usr/lib/postgresql/${serverMajor}/bin`;
      const versionedDump = join(versionedDir, "pg_dump");
      const versionedRestore = join(versionedDir, "pg_restore");
      if (existsSync(versionedDump) && existsSync(versionedRestore)) {
        const dumpMajor = pgClientMajorVersion(versionedDump);
        const restoreMajor = pgClientMajorVersion(versionedRestore);
        if (
          dumpMajor !== undefined &&
          restoreMajor !== undefined &&
          dumpMajor >= serverMajor &&
          restoreMajor >= serverMajor
        ) {
          pgBinDir = versionedDir;
        }
      }
      if (!pgBinDir) {
        const dumpMajor = pgClientMajorVersion("pg_dump");
        const restoreMajor = pgClientMajorVersion("pg_restore");
        if (
          dumpMajor === undefined ||
          restoreMajor === undefined ||
          dumpMajor < serverMajor ||
          restoreMajor < serverMajor
        ) {
          pgClientSkipReason = `Requires pg_dump/pg_restore >= PostgreSQL ${serverMajor}`;
        }
      }
    }
  });

  afterAll(async () => {
    await database.close();
  });

  it("exports real migrated schema, enforces restore preflight before createdb, restores cleanly, and rejects incompatible migrations without creating target DB", async (context) => {
    context.skip(!canCreateDb, "Requires real Postgres with CREATEDB");
    context.skip(Boolean(pgClientSkipReason), pgClientSkipReason);
    const scratch = mkdtempSync(join(tmpdir(), "lcb-bkp-live-"));
    const tag = randomBytes(4).toString("hex");
    const dstDb = `lcb_bkp_dst_${tag}`;
    const preflightFailDb = `lcb_bkp_pre_${tag}`;
    const badDb = `lcb_bkp_bad_${tag}`;
    const backupsDir = join(scratch, "backups");

    await resetShops(database);
    await loadShops(database.db, testShops);

    const { env: pgEnv, cleanup } = pgEnvFromUrl(process.env.DATABASE_URL!, scratch);
    const srcDb = pgEnv.PGDATABASE!;
    const pathEnv = pgBinDir ? `${pgBinDir}:${process.env.PATH ?? ""}` : process.env.PATH;
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...(pathEnv !== undefined ? { PATH: pathEnv } : {}),
      ...pgEnv,
      LCB_BACKUP_DIR: backupsDir,
      LCB_MIGRATIONS_DIR: CHECKOUT_DRIZZLE_DIR,
      LCB_BACKUP_JOBS: "2",
      LCB_BACKUP_KEEP_DAILY: "2",
    };
    delete baseEnv.DATABASE_URL;
    delete baseEnv.PGDATABASE;

    const psql = (db: string, query: string) =>
      spawnSync("psql", ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", query], {
        encoding: "utf8",
        env: baseEnv,
      });

    const tempRoles: string[] = [];
    const rolePrefix = `lcb_r_${tag}_`;

    try {
      // 1. Export the REAL migrated worker database (all 89 checkout migrations, all 29 tables).
      const exp = spawnSync(BACKUP_SH, ["export", "b_real"], {
        encoding: "utf8",
        env: { ...baseEnv, LCB_PG_DB: srcDb },
      });
      expect(exp.status, `${exp.stdout}\n${exp.stderr}`).toBe(0);
      expect(existsSync(join(backupsDir, "last-success.json"))).toBe(true);
      expect(readdirSync(backupsDir)).not.toContain(".backup.lock");

      // 2. Restore with missing required roles MUST fail in preflight BEFORE creating preflightFailDb.
      const missingRoleEnv: NodeJS.ProcessEnv = {
        ...baseEnv,
        LCB_MIGRATE_ROLE: `lcb_nonexistent_${tag}`,
      };
      const preFail = spawnSync(
        BACKUP_SH,
        ["restore", join(backupsDir, "b_real"), preflightFailDb],
        { encoding: "utf8", env: missingRoleEnv },
      );
      expect(preFail.status).not.toBe(0);
      expect(
        psql(
          "postgres",
          `SELECT count(*) FROM pg_database WHERE datname = '${preflightFailDb}'`,
        ).stdout.trim(),
      ).toBe("0");

      // 3. Restore into dstDb:
      //    - On superuser Postgres (CI): exercise FULL default restore with `template0`
      //      (UTF8 / PG18 builtin C.UTF-8), real ownership repair, and real `grants.sql`!
      //    - On non-superuser local dev Postgres (no superuser for `CREATE EXTENSION postgis`
      //      on template0 or `CREATE ROLE`): pass explicit `--skip-ownership-repair --skip-grants`
      //      with `template1` (where PostGIS is pre-installed).
      let restoreArgs: string[];
      let restoreEnv: NodeJS.ProcessEnv;
      if (isSuperuser) {
        for (const suffix of ["migrate", "api", "import", "publish", "monitor", "backup", "lcb"]) {
          const r = `${rolePrefix}${suffix}`;
          expect(
            psql(
              "postgres",
              `CREATE ROLE "${r}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT`,
            ).status,
          ).toBe(0);
          tempRoles.push(r);
        }
        restoreArgs = ["restore", join(backupsDir, "b_real"), dstDb];
        restoreEnv = {
          ...baseEnv,
          LCB_MIGRATE_ROLE: `${rolePrefix}migrate`,
          LCB_API_ROLE: `${rolePrefix}api`,
          LCB_IMPORT_ROLE: `${rolePrefix}import`,
          LCB_PUBLISHER_ROLE: `${rolePrefix}publish`,
          LCB_MONITOR_ROLE: `${rolePrefix}monitor`,
          LCB_GRANT_BACKUP_ROLE: `${rolePrefix}backup`,
          LCB_SERVICE_LOGIN: `${rolePrefix}lcb`,
        };
      } else {
        restoreArgs = [
          "--skip-ownership-repair",
          "--skip-grants",
          "restore",
          join(backupsDir, "b_real"),
          dstDb,
        ];
        restoreEnv = { ...baseEnv, LCB_RESTORE_TEMPLATE: "template1" };
      }

      const res = spawnSync(BACKUP_SH, restoreArgs, { encoding: "utf8", env: restoreEnv });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);

      const checkShops = psql(dstDb, "SELECT count(*) FROM public.shop");
      expect(checkShops.status).toBe(0);
      expect(Number(checkShops.stdout.trim())).toBe(testShops.length);

      if (isSuperuser) {
        const localeCheck = psql(
          "postgres",
          `SELECT pg_encoding_to_char(encoding) || '|' || datlocprovider::text || '|' || coalesce(datlocale, '') FROM pg_database WHERE datname = '${dstDb}'`,
        );
        expect(localeCheck.status, localeCheck.stderr).toBe(0);
        expect(localeCheck.stdout.trim()).toBe("UTF8|b|C.UTF-8");
      }

      // 4. Incompatible migration backup must abort BEFORE creating badDb.
      const badBackup = join(scratch, "b_incompat");
      cpSync(join(backupsDir, "b_real"), badBackup, { recursive: true });
      writeFileSync(
        join(badBackup, "migrations"),
        `${"f".repeat(64)}  drizzle/20261028034101_enable_extensions/migration.sql\n`,
      );
      const files = [
        ...spawnSync("find", ["dump", "-maxdepth", "1", "-type", "f"], {
          cwd: badBackup,
          encoding: "utf8",
        })
          .stdout.trim()
          .split("\n"),
        "epoch",
        "manifest",
        "migrations",
      ].sort();
      const checksumLines = files.map(
        (f) => `${sha256Hex(readFileSync(join(badBackup, f)))}  ${f}`,
      );
      writeFileSync(join(badBackup, "checksums.sha256"), `${checksumLines.join("\n")}\n`);

      const badRes = spawnSync(BACKUP_SH, ["restore", badBackup, badDb], {
        encoding: "utf8",
        env: baseEnv,
      });
      expect(badRes.status).not.toBe(0);
      expect(badRes.stderr).toContain("do not match checkout migrations");
      const badCheck = psql(
        "postgres",
        `SELECT count(*) FROM pg_database WHERE datname = '${badDb}'`,
      );
      expect(badCheck.status, badCheck.stderr).toBe(0);
      expect(badCheck.stdout.trim()).toBe("0");
    } finally {
      const cleanupErrors: Error[] = [];
      for (const dbName of [dstDb, preflightFailDb, badDb]) {
        const drop = psql("postgres", `DROP DATABASE IF EXISTS "${dbName}"`);
        if (drop.status !== 0) {
          cleanupErrors.push(
            new Error(`DROP DATABASE ${dbName} failed (${drop.status}): ${drop.stderr}`),
          );
        }
      }
      for (const r of [...tempRoles].reverse()) {
        if (r === `${rolePrefix}backup`) {
          const rev = psql("postgres", `REVOKE pg_read_all_data FROM "${r}"`);
          if (rev.status !== 0) {
            cleanupErrors.push(
              new Error(`REVOKE pg_read_all_data FROM ${r} failed (${rev.status}): ${rev.stderr}`),
            );
          }
        }
        const dropRole = psql("postgres", `DROP ROLE IF EXISTS "${r}"`);
        if (dropRole.status !== 0) {
          cleanupErrors.push(
            new Error(`DROP ROLE ${r} failed (${dropRole.status}): ${dropRole.stderr}`),
          );
        }
      }
      try {
        await resetShops(database);
      } catch (err) {
        cleanupErrors.push(err instanceof Error ? err : new Error(String(err)));
      }
      cleanup();
      rmSync(scratch, { recursive: true, force: true });
      if (cleanupErrors.length > 0) {
        throw new AggregateError(cleanupErrors, "live backup lifecycle cleanup failed");
      }
    }
  });
});
