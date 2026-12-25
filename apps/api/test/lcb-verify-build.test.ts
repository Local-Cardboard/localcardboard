import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { onLinux } from "./linux-only";
import { verificationCheckout } from "./verify-checkout";

const linux = onLinux("lcb-verify-build.test.ts", "lcb-verify.sh");

const FAKES: Record<string, string> = {
  psql: '#!/bin/sh\ncase "$*" in *to_regclass*) echo t ;; *__drizzle_migrations*) ;; *) echo 1 ;; esac\n',
  curl: "#!/bin/sh\nprintf 200\n",
  // drizzle/ is always empty in these build-staleness tests; avoid booting Node+Drizzle on every doctor.
  node: `#!/bin/sh
if [ "$1" = src/tools/migration-status.ts ] && [ -f "$1" ]; then
  printf 'database   %s (%s), migrations 0 applied of 0 in this checkout\\n' "$2" "$3"
  exit 0
fi
exec "${process.execPath}" "$@"
`,
  npx: `#!/bin/sh
[ "$1" = next ] || exit 1
case $2 in
build) mkdir -p .next && echo "$$" >.next/BUILD_ID ;;
*)
  for port; do :; done
  exec "${process.execPath}" -e 'require("node:http").createServer((_, res) => res.end()).listen(+process.argv[1], "127.0.0.1")' "$port"
  ;;
esac
`,
};

let copy: ReturnType<typeof verificationCheckout>;

function passes(...args: string[]) {
  const result = copy.verify(...args);
  expect(result.code, result.out).toBe(0);
}

function saysStale(...args: string[]) {
  const result = copy.verify(...args);
  expect(result.code, result.out).toBe(1);
  expect(result.out).toContain("STALE");
}

beforeAll(() => {
  copy = verificationCheckout(FAKES);
  mkdirSync(join(copy.checkout, "drizzle"));
  mkdirSync(join(copy.checkout, "data"));
});

afterEach(() => {
  copy.verify("web", "stop");
  copy.writeState("MODE=clone\nHEAD=abcdef\n");
  rmSync(join(copy.checkout, "src/page.ts"), { force: true });
  rmSync(join(copy.checkout, "src/added.ts"), { force: true });
  rmSync(join(copy.checkout, "data/hidden-tags.json"), { force: true });
});

afterAll(() => {
  copy.cleanup();
});

describe.runIf(linux)("lcb-verify's production site", () => {
  it("reports the site's startup settings even when the daemon is down", () => {
    copy.writeState("MODE=clone\nHEAD=abcdef\nSEARCH_VIA=daemon\n");
    passes("web", "start", "LCB_SEARCH_FALLBACK=off");
    const status = copy.verify("web", "status");
    expect(status.code, status.out).toBe(0);
    expect(status.out).toMatch(
      /^dev site +http:\/\/127\.0\.0\.1:31\d\d .*search configured for daemon/,
    );
    expect(status.out).toContain("with LCB_SEARCH_FALLBACK set for this start only");
    expect(status.out).not.toContain("=off");
    const doctor = copy.verify("doctor");
    expect(doctor.code, doctor.out).toBe(1);
    expect(doctor.out).toContain("daemon DOWN");
    expect(doctor.out).toContain(status.stdout);
    expect(doctor.out).not.toContain("searching on");
  });

  it("says STALE when a file under src changes, appears or goes away after the build", () => {
    const page = join(copy.checkout, "src/page.ts");
    const added = join(copy.checkout, "src/added.ts");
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
    writeFileSync(join(copy.checkout, ".next/BUILD_ID"), "another-build");
    saysStale("web", "status");
    saysStale("web", "start", "prod");
  });

  it("warns in doctor when the bundled data changes", () => {
    const tags = join(copy.checkout, "data/hidden-tags.json");
    writeFileSync(tags, "[]");
    passes("web", "prod");
    passes("doctor");
    writeFileSync(tags, "[{}]");
    saysStale("doctor");
    saysStale("web", "status");
  });

  it("starts the same build again, and keeps a pair's value out of the state", () => {
    passes("web", "prod");
    passes("web", "start", "prod", "LCB_TOKEN=kept-out");
    passes("web", "status");
    const state = readFileSync(copy.state, "utf8");
    expect(state).toContain("LCB_TOKEN");
    expect(state).not.toContain("kept-out");
  });

  it("leaves the dev site alone when the source changes", () => {
    passes("web", "dev");
    writeFileSync(join(copy.checkout, "src/page.ts"), "export const page = 3;\n");
    passes("web", "status");
  });

  it("reuses an unchanged production build unless --force is given or inputs change", () => {
    const page = join(copy.checkout, "src/page.ts");
    const buildIdPath = join(copy.checkout, ".next/BUILD_ID");
    writeFileSync(page, "export const page = 1;\n");

    const first = copy.verify("web", "prod");
    expect(first.code, first.out).toBe(0);
    expect(first.out).toContain("building the production site");
    const firstId = readFileSync(buildIdPath, "utf8");

    const repeat = copy.verify("web", "prod");
    expect(repeat.code, repeat.out).toBe(0);
    expect(repeat.out).toContain("reusing current production build");
    expect(repeat.out).not.toContain("building the production site");
    expect(readFileSync(buildIdPath, "utf8")).toBe(firstId);

    const forced = copy.verify("web", "prod", "--force");
    expect(forced.code, forced.out).toBe(0);
    expect(forced.out).toContain("building the production site");
    expect(readFileSync(buildIdPath, "utf8")).not.toBe(firstId);

    const forcedId = readFileSync(buildIdPath, "utf8");
    writeFileSync(page, "export const page = 2;\n");
    const afterEdit = copy.verify("web", "prod");
    expect(afterEdit.code, afterEdit.out).toBe(0);
    expect(afterEdit.out).toContain("building the production site");
    expect(readFileSync(buildIdPath, "utf8")).not.toBe(forcedId);
  });

  it("calls the workspace next binary directly instead of npx when available", () => {
    const repoNextDir = join(copy.checkout, "../../node_modules/.bin");
    const repoNext = join(repoNextDir, "next");
    const log = join(copy.checkout, "direct-next.log");
    mkdirSync(repoNextDir, { recursive: true });
    writeFileSync(
      repoNext,
      `#!/bin/sh
echo "direct $*" >>"${log}"
case $1 in
build) mkdir -p .next && echo "direct-$$" >.next/BUILD_ID ;;
*)
  for port; do :; done
  exec node -e 'require("node:http").createServer((_, res) => res.end()).listen(+process.argv[1], "127.0.0.1")' "$port"
  ;;
esac
`,
      { mode: 0o755 },
    );
    try {
      const prod = copy.verify("web", "prod");
      expect(prod.code, prod.out).toBe(0);
      const calls = readFileSync(log, "utf8");
      expect(calls).toContain("direct build");
      expect(calls).toContain("direct start -H 127.0.0.1 -p ");
    } finally {
      copy.verify("web", "stop");
      rmSync(join(copy.checkout, "../../node_modules"), { recursive: true, force: true });
      rmSync(log, { force: true });
    }
  });
});
