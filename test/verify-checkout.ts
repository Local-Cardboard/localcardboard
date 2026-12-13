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

export function verificationCheckout(commands: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lcb-verify-")));
  const checkout = join(root, "checkout");
  const bin = join(root, "bin");
  const pg = join(root, "pg");
  const state = join(root, "runs/checkout/state");
  const script = join(checkout, "src/tools/lcb-verify.sh");
  mkdirSync(join(checkout, "src/tools"), { recursive: true });
  mkdirSync(join(root, "runs/checkout"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(state, "MODE=clone\nHEAD=abcdef\n");
  copyFileSync(new URL("../src/tools/lcb-verify.sh", import.meta.url), script);
  symlinkSync(new URL("../node_modules", import.meta.url), join(checkout, "node_modules"), "dir");
  const git =
    '#!/bin/sh\ncase "$*" in *--show-toplevel) pwd ;; *HEAD) echo abcdef ;; *) exit 1 ;; esac\n';
  for (const [name, body] of Object.entries({ git, ...commands })) {
    writeFileSync(join(bin, name), body, { mode: 0o755 });
  }
  return {
    checkout,
    pg,
    state,
    verify(...args: string[]) {
      const result = spawnSync("bash", [script, ...args], {
        cwd: checkout,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          LCB_VERIFY_HOME: join(root, "runs"),
          FAKE_PG: pg,
        },
        encoding: "utf8",
      });
      return { code: result.status, out: result.stdout + result.stderr };
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
