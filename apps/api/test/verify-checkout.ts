import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Clamp lcb-verify.sh's short polling sleeps (0.2s / 1s) in test stand-ins while
// leaving long sleeps (e.g. `sleep 60` in lock holders) untouched.
export const FAST_VERIFY_SLEEP =
  '#!/bin/sh\ncase "$1" in 0.*) exec /bin/sleep 0.015 ;; 1) exec /bin/sleep 0.03 ;; *) exec /bin/sleep "$@" ;; esac\n';

// migration-status.ts for a checkout whose drizzle/ is always empty, without booting Node and Drizzle
// on every launch and doctor.
export const EMPTY_MIGRATION_STATUS = `#!/bin/sh
if [ "$1" = src/tools/migration-status.ts ] && [ -f "$1" ]; then
  printf 'database   %s (%s), migrations 0 applied of 0 in this checkout\\n' "$2" "$3"
  exit 0
fi
exec "${process.execPath}" "$@"
`;

export function copyVerificationTools(checkout: string) {
  const tools = join(checkout, "src/tools");
  mkdirSync(tools, { recursive: true });
  for (const file of ["lcb-verify.sh", "migration-status.ts"]) {
    copyFileSync(new URL(`../src/tools/${file}`, import.meta.url), join(tools, file));
  }
  symlinkSync(
    new URL("../../../node_modules", import.meta.url),
    join(checkout, "node_modules"),
    "dir",
  );
  return join(tools, "lcb-verify.sh");
}

export function verificationCheckout(commands: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lcb-verify-")));
  const repo = join(root, "checkout");
  const checkout = join(repo, "apps/api");
  const bin = join(root, "bin");
  const pg = join(root, "pg");
  const verifyHome = join(root, "run's home $(printf wrong) &;");
  const script = copyVerificationTools(checkout);
  writeFileSync(join(repo, "package.json"), "{}");
  writeFileSync(join(repo, "bun.lock"), "");
  mkdirSync(bin);
  const git =
    '#!/bin/sh\ncase "$*" in *--show-toplevel) echo "$FAKE_REPO" ;; *HEAD) echo abcdef ;; *) exit 1 ;; esac\n';
  const psql = `#!/bin/sh
case "$*" in *pg_control_system*) echo 1:2:3; exit 0 ;; esac
${commands.psql}`;
  for (const [name, body] of Object.entries({
    git,
    sleep: FAST_VERIFY_SLEEP,
    ...commands,
    psql,
  })) {
    writeFileSync(join(bin, name), body, { mode: 0o755 });
  }
  function verifyWith(env: Record<string, string | undefined>, ...args: string[]) {
    const result = spawnSync("bash", [script, ...args], {
      cwd: checkout,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        LCB_VERIFY_HOME: verifyHome,
        FAKE_PG: pg,
        FAKE_REPO: repo,
        ...env,
      },
      encoding: "utf8",
    });
    return { code: result.status, out: result.stdout + result.stderr, stdout: result.stdout };
  }
  const verify = (...args: string[]) => verifyWith({}, ...args);
  function verifyAsync(...args: string[]) {
    return new Promise<{ code: number | null; out: string; stdout: string }>((resolve) => {
      execFile(
        "bash",
        [script, ...args],
        {
          cwd: checkout,
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            LCB_VERIFY_HOME: verifyHome,
            FAKE_PG: pg,
            FAKE_REPO: repo,
          },
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
          resolve({ code, out: stdout + stderr, stdout });
        },
      );
    });
  }
  // Matches lcb-verify.sh's NAME="${FOLDER:0:24}-$(sha256(CHECKOUT):0:16)" for FOLDER="checkout".
  const runName = `checkout-${createHash("sha256").update(repo).digest("hex").slice(0, 16)}`;
  const runFolder = join(verifyHome, runName);
  const state = join(runFolder, "state");
  mkdirSync(runFolder, { recursive: true });
  const writeState = (fields: string) => writeFileSync(state, "DB_ID=1:2:3\n" + fields);
  writeState("MODE=clone\nHEAD=abcdef\n");
  return {
    checkout,
    pg,
    state,
    writeState,
    verify,
    verifyAsync,
    verifyWith,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
