import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { onLinux } from "../linux-only";
import { runs } from "./runs";
import { type Copy, each, SLOW, verifier } from "./tools-verify-copy";

const linux = onLinux("properties/tools-verify-site.test.ts", "lcb-verify.sh");

// The nth start of the site follows the nth word of the plan. `port <n>` holds the process
// that listens on a port, which ss reports and curl reaches.
const STAND_INS = {
  npx: `#!/bin/sh
if [ "$2" = build ]; then mkdir -p .next; echo "build-$$" >.next/BUILD_ID; exit; fi
for port; do :; done
step=start
. "$FAKE_BIN/step"
count
case $(echo "$PLAN" | cut -d' ' -f"$nth") in
taken) echo "$RIVAL" >"$FAKE_PG/port $port"; echo EADDRINUSE; exit 1 ;;
"taken-late") echo "$RIVAL" >"$FAKE_PG/port $port"; /bin/sleep 0.1; echo EADDRINUSE; exit 1 ;;
"broken") echo "$RIVAL" >"$FAKE_PG/port $port"; echo crashed; exit 1 ;;
"slow") /bin/sleep 0.1 ;;
esac
echo $$ >"$FAKE_PG/port $port"
exec /bin/sleep 600
`,
  ss: `#!/bin/sh
file="$FAKE_PG/port \${2##*:}"
[ ! -f "$file" ] || echo "LISTEN 0 511 127.0.0.1:1 0.0.0.0:* users:((\\"node\\",pid=$(cat "$file"),fd=21))"
`,
  curl: `#!/bin/sh
for url; do :; done
port=\${url#http://127.0.0.1:}
if [ -f "$FAKE_PG/port \${port%%/*}" ]; then printf 200; else printf 000; exit 7; fi
`,
};

let tool: ReturnType<typeof verifier>;
let another: number;

beforeAll(() => {
  tool = verifier(STAND_INS);
  another = tool.hold();
});

afterAll(() => {
  tool.cleanup();
});

const at = (path: string) => join(tool.checkout, path);
const put = (path: string, text: string | undefined) => {
  if (text === undefined) return rmSync(at(path), { force: true });
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};
const saved = (path: string) => (existsSync(at(path)) ? readFileSync(at(path), "utf8") : undefined);
const launched = () => {
  const copy = tool.copy();
  copy.launched();
  return copy;
};
const field = (copy: Copy, name: string) =>
  new RegExp(`^${name}=(.*)$`, "m").exec(copy.savedState()!)?.[1];

describe.runIf(linux)("lcb-verify's site", SLOW, () => {
  // Two sites started on one port both said ready, though one had exited (LCB-326).
  it("is called ready only on a port where a process of its own listens", async () => {
    const lost = ["", "taken ", "taken-late taken "];
    const cases = lost.flatMap((before) =>
      ["serves", "broken"].map((last) => ({ plan: before + last, last })),
    );
    cases.push({ plan: "slow", last: "slow" });
    await each(cases, async ({ plan, last }) => {
      const copy = launched();
      const start = await copy.start(["web", "start"], { PLAN: plan, RIVAL: `${another}` });
      const ready = [...start.stdout.matchAll(/site ready at http:\/\/127\.0\.0\.1:(\d+)/g)];
      expect(ready, plan + start.stderr).toHaveLength(last === "broken" ? 0 : 1);
      expect(start.code, plan).toBe(last === "broken" ? 1 : 0);
      if (ready[0]) {
        expect(copy.read(`port ${ready[0][1]}`)?.trim(), plan).toBe(field(copy, "WEB_PID"));
      }
      expect(copy.steps().filter((step) => step === "start")).toHaveLength(plan.split(" ").length);
      expect((await copy.start(["web", "status"])).code, plan).toBe(last === "broken" ? 1 : 0);
      await copy.start(["web", "stop"]);
    });
  });

  const INPUTS = [
    ...["src/page.ts", "src/a b/it's.ts", "src/new\nline.ts", "src/deep/er/x.css"],
    ...["data/hidden-tags.json", "data/land-lists.json", "next.config.ts", "tsconfig.json"],
    ...["package.json", "../../package.json", "../../bun.lock"],
  ];
  const UNRELATED = ["data/other.json", "test/page.test.ts", "README.md", "../../README.md"];
  // status and doctor passed a site built from older source, and start served it (LCB-308).
  it("is STALE, and won't start again, exactly when a file that goes into the build changed", async () => {
    const before = new Map<string, string | undefined>();
    for (const path of [...INPUTS, ...UNRELATED]) before.set(path, "1");
    // Files the build didn't have.
    for (const path of ["src/added.ts", "src/deep/added é.ts"]) before.set(path, undefined);
    before.set("../../bun.lock", "");
    const original = [...before.keys()].map((path) => [path, saved(path)] as const);
    for (const [path, text] of before) put(path, text);
    const copy = launched();
    const build = await copy.start(["web", "prod"], { PLAN: "serves" });
    expect(build.code, build.stderr).toBe(0);
    const edit = fc.tuple(
      fc.oneof(fc.constantFrom(...before.keys()), fc.constantFrom(...UNRELATED)),
      // A file saved with the same text is not a change.
      fc.constantFrom("1", "1", "2", "", undefined),
    );
    try {
      await fc.assert(
        fc.asyncProperty(fc.array(edit, { minLength: 1, maxLength: 3 }), async (edits) => {
          for (const [path, text] of edits) put(path, text);
          const now = new Map([...before, ...edits]);
          const stale = [...now].some(
            ([path, text]) => !UNRELATED.includes(path) && text !== before.get(path),
          );
          const status = await copy.start(["web", "status"]);
          expect(status.stdout.includes("STALE"), status.stdout).toBe(stale);
          expect(status.code).toBe(stale ? 1 : 0);
          if (stale) {
            copy.clearSteps();
            const start = await copy.start(["web", "start", "prod"], { PLAN: "serves" });
            expect(start.code).toBe(1);
            expect(start.stderr).toContain("STALE");
            expect(copy.steps()).toEqual([]);
          }
          for (const [path] of edits) put(path, before.get(path));
        }),
        runs(6),
      );

      const id = readFileSync(at(".next/BUILD_ID"), "utf8");
      for (const other of ["another", "", undefined, id]) {
        put(".next/BUILD_ID", other);
        const start = await copy.start(["web", "start", "prod"], { PLAN: "serves serves" });
        expect(start.code, start.stderr).toBe(other === id ? 0 : 1);
        if (other !== id) expect(start.stderr).toContain("STALE");
      }
    } finally {
      await copy.start(["web", "stop"]);
      for (const [path, text] of original) put(path, text);
    }
  });
});

// The probe records a real shop visit, so it must first prove whose site and data it drives.
describe.runIf(linux)("the blocked-search probe", SLOW, () => {
  let site: Server;
  let requests: string[] = [];
  let port = 3150;
  let probe: string;

  beforeAll(async () => {
    const check = join(tool.checkout, "../../deploy/check");
    mkdirSync(join(check, "node_modules/postgres"), { recursive: true });
    probe = join(check, "blocked-search.mjs");
    copyFileSync(new URL("../../../../deploy/check/blocked-search.mjs", import.meta.url), probe);
    writeFileSync(
      join(check, "node_modules/postgres/index.js"),
      `const { writeFileSync } = require("node:fs");
module.exports = () => ({
  begin: async () => { writeFileSync(process.env.FAKE_PG + "/sql", ""); throw new Error("stop here"); },
  end: async () => {},
});`,
    );
    site = createServer((request, response) => {
      requests.push(request.url!);
      response.end();
    });
    for (let listening = false; !listening; port++) {
      expect(port).toBeLessThan(3200);
      listening = await new Promise((resolve) => {
        site.once("error", () => resolve(false));
        site.listen(port, "127.0.0.1", () => resolve(true));
      });
    }
    port--;
  });

  afterAll(async () => {
    site.closeAllConnections();
    await new Promise((resolve) => site.close(resolve));
  });

  // It drove whatever site answered, so a visit could be counted in the wrong place (#1054).
  it("sends nothing and opens no connection unless site, build and copy are all this run's", async () => {
    const url = `http://127.0.0.1:${port}`;
    const database = `postgresql:///lcb_verify_${tool.name}`;
    const env = { DATABASE_URL: database, PGHOST: "/srv/pg" };
    const pid = tool.hold(env);
    const elsewhere = tool.hold({ ...env, PGHOST: "/srv/other" });
    const withPort = tool.hold({ ...env, PGPORT: "5499" });
    put(".next/BUILD_ID", "our-build");
    put("src/page.ts", "1");
    // The hash of the files that go into the build, as a real build would save it.
    const hashed = launched();
    expect((await hashed.start(["web", "prod"], { ...env, PLAN: "serves" })).code).toBe(0);
    await hashed.start(["web", "stop"]);
    put(".next/BUILD_ID", "our-build");
    const good = {
      ...{ DB_ID: "7:8:9", MODE: "clone", WEB_MODE: "prod", WEB_SETTING_NAMES: "" },
      ...{ WEB_PORT: `${port}`, WEB_PID: `${pid}`, BUILD_ID: "our-build" },
      BUILD_INPUTS: field(hashed, "BUILD_INPUTS")!,
    };
    interface Case {
      state?: Partial<Record<keyof typeof good, string | undefined>>;
      env?: Record<string, string | undefined>;
      url?: string;
      copy?: string;
    }
    const wrong: Case[] = [
      ...["1:8:9", "7:1:9", "7:8:1", undefined].map((DB_ID) => ({ state: { DB_ID } })),
      ...["another", "development", undefined].map((BUILD_ID) => ({ state: { BUILD_ID } })),
      ...["dev", undefined].map((WEB_MODE) => ({ state: { WEB_MODE } })),
      ...["LCB_SEARCH_SOCKET", undefined].map((names) => ({ state: { WEB_SETTING_NAMES: names } })),
      ...[`${port + 1}`, ""].map((WEB_PORT) => ({ state: { WEB_PORT } })),
      ...[another, elsewhere, withPort, 2 ** 22 + 1].map((id) => ({
        state: { WEB_PID: `${id}` },
      })),
      { state: { BUILD_INPUTS: "0".repeat(64) } },
      { copy: "7:9:9" },
      ...[`${database}x`, `${database}?database=other`, ""].map((other) => ({
        env: { DATABASE_URL: other },
      })),
      ...[{ PGHOST: "/srv/other" }, { PGPORT: "5499" }, { PGHOST: "localhost" }].map((other) => ({
        env: other,
      })),
      ...[`${url}/x`, `http://localhost:${port}`, "http://127.0.0.1:3000", `${url}?q`].map(
        (other) => ({ url: other }),
      ),
    ];
    const drive = async (change: Case) => {
      const copy = tool.copy();
      copy.launched("", change.copy);
      const state = { ...good, ...change.state };
      const fields = Object.entries(state).flatMap(([name, value]) =>
        value === undefined ? [] : [`${name}=${value}\n`],
      );
      writeFileSync(copy.state, fields.join(""));
      copy.write(`port ${port}`, `${state.WEB_PID}\n`);
      const result = await copy.exec(process.execPath, [probe, change.url ?? url], {
        ...env,
        ...change.env,
      });
      expect(result.code).toBe(1);
      return { asked: copy.read("sql") !== undefined, stderr: result.stderr };
    };
    try {
      requests = [];
      const right = await drive({});
      expect(right.stderr).toContain("stop here");
      expect(right.asked).toBe(true);
      expect(requests).toEqual(["/_next/static/our-build/_buildManifest.js"]);

      requests = [];
      await each(wrong, async (change) => {
        const label = JSON.stringify(change);
        const { asked, stderr } = await drive(change);
        expect(asked, `${label}: ${stderr}`).toBe(false);
        expect(requests, `${label}: ${stderr}`).toEqual([]);
      });
    } finally {
      put(".next/BUILD_ID", undefined);
      put("src/page.ts", undefined);
    }
  });
});
