import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = new URL("../src/tools/lcb-verify.sh", import.meta.url).pathname;

// Stand-ins for what lcb-verify calls outside the checkout: Postgres says the run's database
// is there, the site answers 200, `next build` writes a new build ID as Next does, and a
// started site is a process that waits.
const FAKES: Record<string, string> = {
  psql: "#!/bin/sh\necho 1\n",
  curl: "#!/bin/sh\nprintf 200\n",
  npx: `#!/bin/sh
[ "$1" = next ] || exit 1
case $2 in
build) mkdir -p .next && od -An -N8 -tx1 /dev/urandom | tr -d ' \\n' >.next/BUILD_ID ;;
*) exec sleep 600 ;;
esac
`,
};

let root: string;
let checkout: string;
let bin: string;

function verify(...args: string[]) {
  const result = spawnSync("bash", [join(checkout, "src/tools/lcb-verify.sh"), ...args], {
    cwd: checkout,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      LCB_VERIFY_HOME: join(root, "runs"),
    },
    encoding: "utf8",
  });
  return { code: result.status, out: result.stdout + result.stderr };
}

function passes(...args: string[]) {
  const result = verify(...args);
  expect(result.code, result.out).toBe(0);
}

function saysStale(...args: string[]) {
  const result = verify(...args);
  expect(result.code, result.out).toBe(1);
  expect(result.out).toContain("STALE");
}

function buildOutsideLcbVerify() {
  spawnSync(join(bin, "npx"), ["next", "build"], { cwd: checkout });
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "lcb-verify-build-")));
  checkout = join(root, "checkout");
  bin = join(root, "bin");
  mkdirSync(join(checkout, "src/tools"), { recursive: true });
  mkdirSync(bin);
  // launch makes the run folder.
  mkdirSync(join(root, "runs/checkout"), { recursive: true });
  spawnSync("git", ["init", "-q", checkout]);
  copyFileSync(SCRIPT, join(checkout, "src/tools/lcb-verify.sh"));
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
});

afterEach(() => {
  verify("web", "stop");
  rmSync(join(checkout, "src/page.ts"), { force: true });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("lcb-verify's production site", () => {
  it("says STALE when a file under src changes, appears or goes away after the build", () => {
    writeFileSync(join(checkout, "src/page.ts"), "export const page = 1;\n");
    passes("web", "prod");
    passes("web", "status");

    for (const change of [
      () => writeFileSync(join(checkout, "src/page.ts"), "export const page = 2;\n"),
      () => writeFileSync(join(checkout, "src/added.ts"), "export {};\n"),
      () => rmSync(join(checkout, "src/added.ts")),
    ]) {
      change();
      saysStale("web", "status");
      saysStale("web", "start", "prod");

      passes("web", "prod");
      passes("web", "status");
    }
  });

  it("says STALE about a build that web prod didn't make, and won't start it", () => {
    passes("web", "prod");
    buildOutsideLcbVerify();
    saysStale("web", "status");
    saysStale("web", "start", "prod");

    passes("web", "prod");
    passes("web", "status");
  });

  it("starts the same build again, and keeps a pair's value out of the state", () => {
    passes("web", "prod");
    passes("web", "start", "prod", "LCB_TOKEN=kept-out");
    passes("web", "status");
    const state = readFileSync(join(root, "runs/checkout/state"), "utf8");
    expect(state).toContain("LCB_TOKEN");
    expect(state).not.toContain("kept-out");
  });

  it("leaves the dev site alone when the source changes", () => {
    passes("web", "dev");
    writeFileSync(join(checkout, "src/page.ts"), "export const page = 3;\n");
    passes("web", "status");
    passes("web", "start");
    passes("web", "status");
  });
});
