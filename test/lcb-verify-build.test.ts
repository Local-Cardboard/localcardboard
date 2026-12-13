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
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../src/tools/lcb-verify.sh", import.meta.url));

const FAKES: Record<string, string> = {
  git: '#!/bin/sh\ncase "$*" in *--show-toplevel) pwd ;; *HEAD) echo abcdef ;; *) exit 1 ;; esac\n',
  psql: '#!/bin/sh\ncase "$*" in *to_regclass*) echo t ;; *__drizzle_migrations*) ;; *) echo 1 ;; esac\n',
  node: "#!/bin/sh\necho 3100\n",
  curl: "#!/bin/sh\nprintf 200\n",
  npx: `#!/bin/sh
[ "$1" = next ] || exit 1
case $2 in
build) mkdir -p .next && echo "$$" >.next/BUILD_ID ;;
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

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "lcb-verify-build-")));
  checkout = join(root, "checkout");
  bin = join(root, "bin");
  mkdirSync(join(checkout, "src/tools"), { recursive: true });
  mkdirSync(join(checkout, "drizzle/initial"), { recursive: true });
  mkdirSync(join(checkout, "data"));
  mkdirSync(bin);
  mkdirSync(join(root, "runs/checkout"), { recursive: true });
  copyFileSync(SCRIPT, join(checkout, "src/tools/lcb-verify.sh"));
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
});

afterEach(() => {
  verify("web", "stop");
  rmSync(join(checkout, "src/page.ts"), { force: true });
  rmSync(join(checkout, "src/added.ts"), { force: true });
  rmSync(join(checkout, "data/hidden-tags.json"), { force: true });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("lcb-verify's production site", () => {
  it("says STALE when a file under src changes, appears or goes away after the build", () => {
    const page = join(checkout, "src/page.ts");
    const added = join(checkout, "src/added.ts");
    const source = "export const page = 1;\n";
    writeFileSync(page, source);
    passes("web", "prod");
    passes("web", "status");

    writeFileSync(page, "export const page = 2;\n");
    saysStale("web", "status");
    saysStale("doctor");
    saysStale("web", "start", "prod");
    writeFileSync(page, source);
    passes("web", "status");

    writeFileSync(added, "export {};\n");
    saysStale("web", "status");
    rmSync(added);
    passes("web", "status");
    rmSync(page);
    saysStale("web", "status");
  });

  it("says STALE about a build that web prod didn't make, and won't start it", () => {
    passes("web", "prod");
    writeFileSync(join(checkout, ".next/BUILD_ID"), "another-build");
    saysStale("web", "status");
    saysStale("web", "start", "prod");
  });

  it("warns in doctor when the bundled search data changes", () => {
    const tags = join(checkout, "data/hidden-tags.json");
    writeFileSync(tags, "[]");
    passes("web", "prod");
    passes("doctor");
    writeFileSync(tags, "[{}]");
    saysStale("doctor");
    saysStale("web", "status");
    passes("web", "prod");
    passes("doctor");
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
  });
});
