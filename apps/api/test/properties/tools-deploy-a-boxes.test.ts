import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitFixtureEnv } from "../git-fixture";
import { onLinux } from "../linux-only";
import { copyVerificationTools } from "../verify-checkout";
import { runs } from "./runs";
import { readRoot, ROOT } from "./tools-deploy-a-selector";
import { TURKISH_TR } from "./tools-verify-copy";

// What each checkout has of its own on a developer's machine: its rehearsal box and its
// copy of the database. No command may take another checkout's for them.

const linux = onLinux("properties/tools-deploy-a-boxes.test.ts", "box.sh and lcb-verify.sh");

let dir: string;
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "lcb-box-laws-")));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Runs a command without waiting in line, as each spends its time in other processes. */
const outcome = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(command, args, { cwd, env }, (error, out, err) =>
      resolve({ code: error ? Number(error.code) : 0, out: out + err }),
    );
  });

// Folder names that differ only in what a shorter name for a box or database would drop.
const folder = fc.oneof(
  fc.constantFrom("Same-name", "same-name", "same_name", "same name", "SAME.NAME", "sàme-name"),
  fc.constantFrom("-x", "'", "a:b", "$(id)", "日本", "日本語", "..."),
  fc.nat(20).map((n) => `${"Long-Checkout-Name".repeat(11)}-${n}`),
);
const checkoutPath = fc
  .tuple(fc.constantFrom("a", "b", "a/a b"), folder)
  .map((parts) => parts.join("/"));

/** The least that Git takes for a checkout. */
function gitFolder(path: string) {
  for (const inner of ["objects", "refs"])
    mkdirSync(join(path, ".git", inner), { recursive: true });
  writeFileSync(join(path, ".git/HEAD"), "ref: refs/heads/main\n");
  return path;
}

describe.runIf(linux)("the rehearsal box of each checkout", { timeout: 60_000 }, () => {
  let env: NodeJS.ProcessEnv;
  let fakePodman: string;
  beforeAll(() => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    fakePodman = join(bin, "podman");
    copyFileSync(join(ROOT, "apps/api/test/fixtures/fake-podman.sh"), fakePodman);
    chmodSync(fakePodman, 0o755);
    writeFileSync(join(bin, "tr"), TURKISH_TR, { mode: 0o755 });
    env = {
      ...gitFixtureEnv(),
      ...{ PATH: `${bin}:${process.env.PATH}`, LCB_BOX_HOME: join(dir, "evidence") },
    };
  });

  let cases = 0;
  /** A machine of its own, with a podman that holds nothing and a checkout at each path. */
  function machine(paths: string[]) {
    const root = join(dir, `machine-${++cases}`);
    const state = join(root, "podman");
    for (const inner of ["containers", "networks", "cgroup"])
      mkdirSync(join(state, inner), { recursive: true });
    const caps = { "memory.max": "8589934592", "memory.swap.max": 0, "cpu.max": "400000 100000" };
    for (const [file, value] of Object.entries(caps))
      writeFileSync(join(state, "cgroup", file), `${value}\n`);
    const checkouts = paths.map((path) => {
      const checkout = gitFolder(join(root, path));
      mkdirSync(join(checkout, "deploy/check"), { recursive: true });
      copyFileSync(join(ROOT, "deploy/check/box.sh"), join(checkout, "deploy/check/box.sh"));
      return checkout;
    });
    const own = { ...env, FAKE_PODMAN: state };
    const box = (checkout: string, args: string[], more: Record<string, string> = {}) =>
      outcome("bash", ["deploy/check/box.sh", ...args], checkout, { ...own, ...more });
    const held = (kind: "containers" | "networks") => readdirSync(join(state, kind)).sort();
    const remove = () => rmSync(root, { recursive: true, force: true });
    return { root, state, checkouts, box, held, remove };
  }

  it("has a name no other path gives, from any folder, link or locale (LCB-329, #997)", async () => {
    const places = fc.record({
      from: fc.constantFrom("checkout", "folder", "link", "elsewhere"),
      LC_ALL: fc.constantFrom("C", "C.UTF-8", "tr_TR.UTF-8", "en_US.UTF-8"),
    });
    const paths = fc.uniqueArray(checkoutPath, { minLength: 4, maxLength: 7 });
    await fc.assert(
      fc.asyncProperty(paths, places, async (some, { from, LC_ALL }) => {
        const { root, checkouts, remove } = machine(some);
        const helps = checkouts.flatMap((checkout, k) => {
          const link = join(root, `link-${k}`);
          symlinkSync(checkout, link);
          const [cwd, script] = {
            checkout: [checkout, "deploy/check/box.sh"],
            folder: [join(checkout, "deploy"), "check/box.sh"],
            link: [link, join(link, "deploy/check/box.sh")],
            elsewhere: ["/", join(checkout, "deploy/check/box.sh")],
          }[from] as [string, string];
          return [
            outcome("bash", ["deploy/check/box.sh", "help"], checkout, env),
            outcome("bash", [script, "help"], cwd, { ...env, LC_ALL }),
          ];
        });
        const named = (await Promise.all(helps)).map(({ out }) =>
          /^Box: (\S+)\. Evidence: (.+)\.$/m.exec(out)!,
        );
        remove();
        const texts = named.map(([text]) => text);
        checkouts.forEach((_, k) => expect(texts[2 * k + 1]).toBe(texts[2 * k]));
        for (const part of [1, 2])
          expect(new Set(named.map((each) => each[part])).size).toBe(checkouts.length);
        for (const [, box] of named) expect(box).toMatch(/^lcb-box-[a-z0-9_]{1,24}-[0-9a-f]{16}$/);
      }),
      {
        ...runs(6),
        examples: [
          [["a/SIDE", "b/SIDE"], { from: "link", LC_ALL: "tr_TR.UTF-8" }],
          [["a/SIDE", "b/SIDE"], { from: "folder", LC_ALL: "C" }],
          [["a/SIDE", "b/SIDE"], { from: "elsewhere", LC_ALL: "C" }],
        ],
      },
    );
  });

  // Each command, and whether it needs a box. "stays" leaves a helper running, as a stopped probe does.
  const command = fc.tuple(fc.nat(1), fc.constantFrom("up", "mark", "stays", "down"));
  type Command = typeof command extends fc.Arbitrary<infer T> ? T : never;

  it("is the only one a checkout's commands use or remove (LCB-329, #997)", async () => {
    const histories = fc.array(fc.array(command, { minLength: 2, maxLength: 5 }), {
      ...{ minLength: 3, maxLength: 3 },
    });
    async function follow(history: Command[]) {
      const paths = ["a/Same-name", "b/Same-name"];
      const { checkouts, box, held, state, remove } = machine(paths);
      // A box from when the folder alone named it may be any checkout's, so it's nobody's now.
      const older = join(state, "containers/lcb-box-same_name");
      const olderNet = join(state, "networks/lcb-box-same_name-net");
      mkdirSync(join(older, "root"), { recursive: true });
      mkdirSync(olderNet);
      for (const each of [older, olderNet])
        writeFileSync(join(each, "labels"), "lcb.box=lcb-box-same_name\n");
      // What each checkout must have: its box, the marks made in it and helpers left beside it.
      const boxes = paths.map(() => ({ up: false, marks: "", helpers: 0 }));
      for (const [who, what] of history) {
        const mine = boxes[who]!;
        const args = {
          ...{ up: ["up"], down: ["down"], stays: ["outside", "true"] },
          mark: ["exec", `printf ${who} >>marks; cat marks`],
        }[what];
        const { code, out } = await box(checkouts[who]!, args, { FAKE_PODMAN_HELPER_STAYS: "1" });
        const works = what === "down" || mine.up === (what !== "up");
        expect(code === 0, out).toBe(works);
        if (!works) continue;
        if (what === "up") mine.up = true;
        if (what === "stays") mine.helpers++;
        if (what === "mark") expect(out).toBe((mine.marks += who));
        if (what === "down") Object.assign(mine, { up: false, marks: "", helpers: 0 });
      }
      const count = boxes.reduce((sum, { up, helpers }) => sum + (up ? 1 : 0) + helpers, 1);
      expect(held("containers")).toHaveLength(count);
      expect(held("containers")).toContain("lcb-box-same_name");
      expect(held("networks")).toHaveLength(boxes.filter(({ up }) => up).length + 1);
      expect(held("networks")).toContain("lcb-box-same_name-net");
      remove();
    }
    const both: Command[] = [
      [0, "mark"],
      ...([0, 1].map((who) => [who, "up"]) as Command[]),
      ...([0, 1].map((who) => [who, "mark"]) as Command[]),
      [1, "down"],
    ];
    await fc.assert(
      fc.asyncProperty(histories, async (some) => {
        await Promise.all(some.map(follow));
      }),
      { ...runs(2), examples: [[[both]]] },
    );
  });

  it("starts from its own build, however the starts of several overlap (LCB-329, #997)", async () => {
    // Each start appears twice: once for its build and then for its run.
    const order = fc.integer({ min: 2, max: 4 }).chain((count) =>
      fc.shuffledSubarray(
        Array.from({ length: 2 * count }, (_, k) => k % count),
        { minLength: 2 * count, maxLength: 2 * count },
      ),
    );
    // A build moves the tag, as podman does. Each step waits for its turn at a pipe.
    const inTurn = `#!/usr/bin/env bash
case $1 in
build) turn=$BUILD_TURN ;;
run) turn=$RUN_TURN ;;
*) exec ${JSON.stringify(fakePodman)} "$@" ;;
esac
cd "$FAKE_PODMAN"
read -r <"turn-$turn"
if [ "$1" = build ]; then
  tag=$4
  echo "build-$BUILD_TURN" | tee "tags/\${tag//\\//_}"
else
  image=\${!#}
  tagged=tags/\${image//\\//_}
  if [ -e "$tagged" ]; then cat "$tagged"; else echo "$image"; fi >"started-$BUILD_TURN"
fi
{ echo >"turn-$((turn + 1))"; } >/dev/null 2>&1 &
# The rest of a start is about systemd and the caps.
[ "$1" = build ]
`;
    const bin = join(dir, "bin-in-turn");
    mkdirSync(bin);
    writeFileSync(join(bin, "podman"), inTurn, { mode: 0o755 });

    await fc.assert(
      fc.asyncProperty(order, async (turns) => {
        const count = turns.length / 2;
        const paths = Array.from({ length: count }, (_, k) => `${k}/Same-name`);
        const { state, checkouts, box, remove } = machine(paths);
        mkdirSync(join(state, "tags"));
        const pipes = Array.from({ length: turns.length + 1 }, (_, k) => join(state, `turn-${k}`));
        execFileSync("bash", ["-c", 'mkfifo "$@"', "bash", ...pipes]);
        // Read and write, so that the last step can write to a pipe nobody reads.
        const first = spawn("bash", ["-c", 'echo >"$0"; read -r <"$1"', pipes[0]!, pipes.at(-1)!]);
        await Promise.all(
          checkouts.map((checkout, k) =>
            box(checkout, ["up"], {
              PATH: `${bin}:${process.env.PATH}`,
              BUILD_TURN: String(turns.indexOf(k)),
              RUN_TURN: String(turns.lastIndexOf(k)),
            }),
          ),
        );
        first.kill();
        const started = checkouts.map((_, k) => {
          const turn = turns.indexOf(k);
          return [`build-${turn}`, readFileSync(join(state, `started-${turn}`), "utf8").trim()];
        });
        remove();
        for (const [built, ran] of started) expect(ran).toBe(built);
      }),
      { ...runs(6), examples: [[[0, 1, 0, 1]]] },
    );
  });
});

describe.runIf(linux)("the blocked-search probe", { timeout: 60_000 }, () => {
  let server: Server;
  let site: string;
  let env: NodeJS.ProcessEnv;
  const asked: string[] = [];
  const sites: ChildProcess[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      asked.push(request.url!);
      response.writeHead(404).end();
    });
    // The launcher serves a run's site on one of these ports.
    for (let port = 3199; !server.listening; port--) {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve).once("error", () => (port > 3100 ? resolve() : reject()));
        server.listen(port, "127.0.0.1");
      });
      site = `http://127.0.0.1:${port}`;
    }
    const bin = join(dir, "bin-probe");
    mkdirSync(bin);
    const stubs = {
      psql: '#!/bin/sh\ncase "$*" in *pg_control_system*) echo 1:2:3 ;; *) echo 1 ;; esac\n',
      ss: '#!/bin/sh\necho "pid=$SITE_PID"\n',
    };
    for (const [name, body] of Object.entries(stubs))
      writeFileSync(join(bin, name), body, { mode: 0o755 });
    const { PGPORT: _, PGHOSTADDR: __, PGSERVICE: ___, ...given } = gitFixtureEnv();
    env = {
      ...given,
      ...{ PATH: `${bin}:${process.env.PATH}`, PGHOST: "/pg", LCB_VERIFY_HOME: join(dir, "runs") },
    };
  });
  afterAll(() => {
    for (const each of sites) each.kill();
    server.close();
  });

  let cases = 0;
  /** A checkout that serves its production site, and the database URL its launcher gives. */
  async function launched(path: string) {
    const checkout = gitFolder(join(dir, `probe-${++cases}`, path));
    const api = join(checkout, "apps/api");
    const launcher = copyVerificationTools(api);
    for (const file of ["package.json", "bun.lock"]) writeFileSync(join(checkout, file), "{}");
    mkdirSync(join(api, ".next"));
    writeFileSync(join(api, ".next/BUILD_ID"), "our-build");
    const check = join(checkout, "deploy/check");
    mkdirSync(join(check, "node_modules/postgres"), { recursive: true });
    writeFileSync(
      join(check, "node_modules/postgres/index.js"),
      'module.exports = () => { throw new Error("connected"); };',
    );
    writeFileSync(join(check, "blocked-search.mjs"), readRoot("deploy/check/blocked-search.mjs"));

    const ask = '. "$0" env; echo "RUN=$RUN_DIR"; echo "INPUTS=$(build_inputs)"';
    const { out } = await outcome("bash", ["-c", ask, launcher], api, env);
    const said = (name: string) => new RegExp(`^(?:export )?${name}=(.+)$`, "m").exec(out)![1]!;
    const url = said("DATABASE_URL");
    const running = spawn("sleep", ["1000"], {
      ...{ cwd: api, env: { ...env, DATABASE_URL: url }, detached: true, stdio: "ignore" },
    });
    sites.push(running);
    mkdirSync(said("RUN"), { recursive: true });
    const state = {
      ...{ DB_ID: "1:2:3", MODE: "clone", BUILD_ID: "our-build", BUILD_INPUTS: said("INPUTS") },
      ...{ WEB_MODE: "prod", WEB_SETTING_NAMES: "", WEB_PORT: site.slice(-4) },
      WEB_PID: running.pid,
    };
    const lines = Object.entries(state).map(([name, value]) => `${name}=${value}\n`);
    writeFileSync(join(said("RUN"), "state"), lines.join(""));

    const probe = (DATABASE_URL: string) =>
      outcome(process.execPath, [join(check, "blocked-search.mjs"), site], api, {
        ...{ ...env, DATABASE_URL, SITE_PID: String(running.pid) },
      });
    return { url, probe };
  }

  // Each makes another URL from a run's own. Some would still reach the same database.
  const change = fc.oneof(
    fc.constantFrom<(url: string) => string>(
      () => "postgresql:///localcardboard",
      () => "",
      (url) => url.slice(0, -1),
      (url) => `${url}0`,
      (url) => `${url} `,
      (url) => url.toUpperCase(),
      (url) => url.replaceAll("-", "_"),
      (url) => url.replace(/-\w+$/, ""),
      (url) => url.replace("postgresql:", "postgres:"),
      (url) => url.replace(":///", "://localhost/"),
      (url) => url.replace(":///", "://:5433/"),
      (url) => `${url}?database=localcardboard`,
      (url) => `${url}?host=/tmp`,
    ),
    fc.nat(15).map((k) => (url: string) => {
      const at = url.length - 1 - k;
      return `${url.slice(0, at)}${url[at] === "f" ? "0" : "f"}${url.slice(at + 1)}`;
    }),
  );

  it("takes the database URL its checkout's launcher gives, and no other (#1054)", async () => {
    const paths = fc.uniqueArray(checkoutPath, { minLength: 2, maxLength: 2 });
    const changes = fc.uniqueArray(change, { minLength: 2, maxLength: 2 });
    await fc.assert(
      fc.asyncProperty(paths, changes, async (some, changed) => {
        const [mine, other] = await Promise.all(some.map(launched));
        asked.length = 0;
        const refused = [other!.url, ...changed.map((make) => make(mine!.url))];
        for (const { code, out } of await Promise.all(refused.map(mine!.probe))) {
          expect(code, out).not.toBe(0);
        }
        expect(asked).toEqual([]);
        // Past the check it asks the site for its build, which isn't there, so nothing is locked.
        const { out } = await mine!.probe(mine!.url);
        expect(out).toContain("Site doesn't serve this run's build");
        expect(asked).toEqual(["/_next/static/our-build/_buildManifest.js"]);
      }),
      { ...runs(2), examples: [[["a/Same-name", "b/Same-name"], [(url: string) => `${url}?`]]] },
    );
  });
});
