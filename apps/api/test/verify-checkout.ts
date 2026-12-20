import { spawnSync } from "node:child_process";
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
  const script = copyVerificationTools(checkout);
  writeFileSync(join(repo, "package.json"), "{}");
  writeFileSync(join(repo, "bun.lock"), "");
  mkdirSync(bin);
  const git =
    '#!/bin/sh\ncase "$*" in *--show-toplevel) echo "$FAKE_REPO" ;; *HEAD) echo abcdef ;; *) exit 1 ;; esac\n';
  const psql = `#!/bin/sh
case "$*" in *pg_control_system*) echo 1:2:3; exit 0 ;; esac
${commands.psql}`;
  for (const [name, body] of Object.entries({ git, ...commands, psql })) {
    writeFileSync(join(bin, name), body, { mode: 0o755 });
  }
  function verifyWith(env: Record<string, string | undefined>, ...args: string[]) {
    const result = spawnSync("bash", [script, ...args], {
      cwd: checkout,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        LCB_VERIFY_HOME: join(root, "run's home $(printf wrong) &;"),
        FAKE_PG: pg,
        FAKE_REPO: repo,
        ...env,
      },
      encoding: "utf8",
    });
    return { code: result.status, out: result.stdout + result.stderr, stdout: result.stdout };
  }
  const verify = (...args: string[]) => verifyWith({}, ...args);
  const runFolder = /^run folder (.+)$/m.exec(verify("doctor").out)![1]!;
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
    verifyWith,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
