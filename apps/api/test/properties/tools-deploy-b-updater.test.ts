// The dev machine's updater, run whole in the sandbox its own test script builds.
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { onLinux } from "../linux-only";
import { runs } from "./runs";
import { bash, cut, repoFile, REPO } from "./tools-deploy-b-scripts";

const linux = onLinux("properties/tools-deploy-b-updater.test.ts", "the dev machine's updater");
const TEST_SCRIPT = "deploy/dev/test-sync.sh";

// Like the real tool, it keeps a run's state in LCB_VERIFY_HOME under the checkout's path, drops
// only a copy it has state for, and leaves the evidence.
const VERIFY = `#!/bin/bash
set -eu
checkout=$(git rev-parse --show-toplevel)
home=\${LCB_VERIFY_HOME:-$HOME/lcb-verify}
run=$home/api-$(printf %s "$checkout" | cksum | cut -d' ' -f1)
case $1 in
  launch) mkdir -p "$run/evidence" && touch "$run/state" "$HOME/copies/\${run##*/}" ;;
  run)
    [[ -f $run/state ]]
    if [[ $2 == places ]]; then "$4" "$5"; exit; fi
    [[ ! -f $HOME/fail-build ]] || { echo 'build failed'; exit 1; }
    mkdir .next
    echo built >.next/BUILD_ID
    echo "built $(git rev-parse HEAD) hash" >.next/lcb-dev-build ;;
  cleanup) if [[ -f $run/state ]]; then rm "$HOME/copies/\${run##*/}" "$run/state"; fi ;;
esac
`;

// Bash reads this before the updater. It lists the updater's commands as they start, and stops
// the run before one of them or makes that one fail.
const INTERRUPT = `
if [[ $0 == */sync.sh ]]; then
  set -T
  before() {
    local seen=0
    printf '%s\\n' "\${1@Q}" >>"$HOME/commands"
    [[ \${1@Q} == "\${STOP_BEFORE:-}" ]] || return 0
    read -r seen 2>/dev/null <"$HOME/seen" || true
    echo $((seen + 1)) >"$HOME/seen"
    ((seen == STOP_AFTER)) || return 0
    case $STOP_HOW in
      killed) kill -KILL -- -$$ ;;
      stopped) kill -TERM -- -$$ ;;
      # A file, as a command in a pipe runs in a shell of its own.
      *) eval "\${1%% *}() {
           if [[ -e $HOME/fail-once ]]; then command \${1%% *} \\"\\$@\\"; return; fi
           : >'$HOME/fail-once'
           return $STOP_HOW
         }" ;;
    esac
  }
  trap 'before "$BASH_COMMAND"' DEBUG
fi
`;

const CONTRACT = "contract-checked";
const MIGRATION = "migration-checked";

async function buildSandbox() {
  const setup = `${cut(repoFile(TEST_SCRIPT), "#!", "if runs recovery; then")}
    trap - EXIT
    printf %s "$VERIFY" >api/src/tools/lcb-verify.sh
    mkdir copies
    commit tools
    bin/sync.sh
    served=$(realpath "$root/current")
    cp -a "\${served%/api}" dev-storage/release.fallback
    ln -sfnT "$HOME/dev-storage/release.fallback/api" "$root/previous"
    git -C api tag served
    echo new | tee api/docs/api/contract.ts >api/drizzle/schema
    commit change
    git -C api tag change
    cp -a dev-storage saved
    cp running saved-running
    env -0 >env
    echo "$HOME"`;
  const { PATH, TMPDIR } = process.env;
  const built = await bash(setup, {
    env: { PATH, ...(TMPDIR && { TMPDIR }), VERIFY },
    cwd: REPO,
    name: join(REPO, TEST_SCRIPT),
  });
  if (built.status !== 0) throw new Error(`The updater's sandbox failed:\n${built.out}`);
  const home = built.out.trimEnd().split("\n").at(-1)!;
  const dev = join(home, "dev-storage");
  const variables = readFileSync(join(home, "env"), "utf8").split("\0").filter(Boolean);
  const env = Object.fromEntries(
    variables.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  writeFileSync(join(home, "interrupt.sh"), INTERRUPT);

  const run = (script: string, more: Record<string, string> = {}, input = "") =>
    bash(script, { env: { ...env, ...more }, cwd: home, input });
  const read = (name: string) =>
    existsSync(join(dev, name)) ? readFileSync(join(dev, name), "utf8") : undefined;
  const release = (path: string) => basename(cut(`${path}\n`, dev, "/api").slice(dev.length));
  return {
    home,
    dev,
    run,
    async ok(script: string) {
      const { status, out } = await run(`set -e\n${script}`);
      if (status !== 0) throw new Error(`${script} failed:\n${out}`);
      return out.trim();
    },
    /** One release is served, another is behind it, and main is at a tag. */
    async reset(main: string) {
      await this.ok(`rm -rf dev-storage copies/* lcb-verify fail-* applied commands seen
        cp -a saved dev-storage
        cp saved-running running
        git -C api reset -q --hard ${main}
        git -C api clean -fdqx`);
    },
    write: (name: string, content: string) => writeFileSync(join(home, name), content),
    state() {
      const names = readdirSync(dev);
      const of = (link: string) => release(realpathSync(join(dev, link)));
      return {
        current: of("current"),
        previous: of("previous"),
        running: release(readFileSync(join(home, "running"), "utf8")),
        releases: names.filter((name) => name.startsWith("release.")).toSorted(),
        unfinished: names.filter((name) => name === "pending" || name === "staged"),
        failed: read("failed"),
        verified: read("verified"),
        records: { contract: read(CONTRACT), migration: read(MIGRATION) },
        copies: readdirSync(join(home, "copies")),
      };
    },
  };
}
type Sandbox = Awaited<ReturnType<typeof buildSandbox>>;

let sandboxes: Sandbox[] = [];
beforeAll(async () => {
  if (linux) sandboxes = await Promise.all([buildSandbox(), buildSandbox(), buildSandbox()]);
});
afterAll(() => {
  for (const { home } of sandboxes) rmSync(home, { recursive: true, force: true });
});

// Each sandbox takes one case at a time. All of them end before a failure is reported, and a
// smaller case would cost a few runs more, so the first one is.
function inSandboxes<T>(
  each: fc.Arbitrary<T>,
  { times, examples = [] }: { times: number; examples?: T[] },
  law: (sandbox: Sandbox, given: T) => Promise<void>,
) {
  const batches = fc.tuple(each, each, each);
  const [first] = fc.sample(batches, 1);
  const known = [];
  for (let i = 0; i < examples.length; i += 3) {
    known.push([first!.map((other, n) => examples[i + n] ?? other)] as [[T, T, T]]);
  }
  return fc.assert(
    fc.asyncProperty(batches, async (batch) => {
      const results = await Promise.allSettled(batch.map((one, i) => law(sandboxes[i]!, one)));
      for (const result of results) if (result.status === "rejected") throw result.reason;
    }),
    { ...runs(times), examples: known, endOnFailure: true },
  );
}

// `after` counts the same command's earlier starts in the run.
interface Point {
  before: string;
  after: number;
}

async function commandsOf(sandbox: Sandbox): Promise<Point[]> {
  await approved(sandbox);
  const { status, out } = await sandbox.run("exec bin/sync.sh", {
    BASH_ENV: join(sandbox.home, "interrupt.sh"),
  });
  if (status !== 0) throw new Error(`The update failed:\n${out}`);
  const seen = new Map<string, number>();
  const commands = readFileSync(join(sandbox.home, "commands"), "utf8").trimEnd().split("\n");
  return commands.map((before) => {
    const after = seen.get(before) ?? 0;
    seen.set(before, after + 1);
    return { before, after };
  });
}

// Main changes the contract and the database, the migrations are applied, and both records name
// this change. A verification run of someone else's is under way.
async function approved(sandbox: Sandbox) {
  await sandbox.reset("change");
  const records = await sandbox.ok(`
    git -C api rev-parse change:drizzle >applied
    mkdir -p lcb-verify/api-other/evidence copies
    touch lcb-verify/api-other/state copies/api-other
    for path in docs/api/contract.ts drizzle; do
      echo "$(git -C api rev-parse served:$path) $(git -C api rev-parse change:$path)"
    done`);
  const [contract, migration] = records.split("\n").map((line) => `${line}\n`);
  writeFileSync(join(sandbox.dev, CONTRACT), contract!);
  writeFileSync(join(sandbox.dev, MIGRATION), migration!);
  return { contract, migration };
}

const INTERRUPTIONS = ["killed", "stopped", "1", "75"] as const;
// Files that make a step of the update fail: the switch keeps the old build healthy.
const FAULTS = {
  "fail-build": "",
  "fail-candidate": "",
  "fail-assets": "",
  "fail-live": "old build",
  "fail-restart": "",
  applied: "0".repeat(40),
};
type Outcome =
  | { how: (typeof INTERRUPTIONS)[number]; at: Point; olderUpdater?: boolean; webNext?: boolean }
  | { how: "dry run" }
  | { how: "fault"; fault: keyof typeof FAULTS };

const USED_UP = `'rm -rf -- ${CONTRACT} ${MIGRATION}'`;
const TRAPPED = String.raw`'trap '\''exit 1'\'' TERM INT'`;
const VERIFYING = `'touch "$release/verifying"'`;
const VERIFIED = `'rm "$1/verifying"'`;
// The exit handler's own commands are listed under the exit that started it.
const EXITS = "'exit 0'";
const RECEIPT = "'mv -Tf verified.next verified'";
const CLEARED = "'rm -f failed'";
const CHECKED_CANDIDATE = `'"$verify" run places -- "$here/check.sh" --candidate'`;

describe.runIf(linux)("the dev updater", () => {
  let points: Point[] = [];
  const index = (before: string) => points.findIndex((point) => point.before === before);
  beforeAll(async () => {
    points = await commandsOf(sandboxes[0]!);
  });

  // A stopped run once left the expired release on disk (#1097) and could clean up another run's
  // verification copy (#1109). A changed contract (#1039) and a changed database (LCB-474) each
  // need their record until a switch has passed its live check, and a build command's own status
  // 75 is no wait (#1106).
  it("leaves one whole release running, its fallback and nothing else, wherever an update stops", async () => {
    // Only a plain command can be made to fail. The lock's own status for a wait is 75, and
    // readlink fails only when there is no link.
    const fails = (at: Point) =>
      /^'(?:git|gh|jq|cut|bun|mktemp|mkdir|touch|cat|ln|mv|rm|env|curl|cmp|printf|systemctl|realpath) /.test(
        at.before,
      );
    const during = (from: string, to: string) => points.slice(index(from), index(to) + 1);
    const at = fc.oneof(
      fc.constantFrom(...points),
      fc.constantFrom(...during(VERIFYING, VERIFIED)),
      fc.constantFrom(...points.slice(index(USED_UP) - 1)),
    );
    const interrupted = fc
      .record({
        how: fc.constantFrom(...INTERRUPTIONS),
        at,
        olderUpdater: fc.boolean(),
        // Main can gain a web page before the next run. That alone never lifts a hold.
        webNext: fc.boolean(),
      })
      .filter((one) => one.how === "killed" || one.how === "stopped" || fails(one.at));
    const outcome: fc.Arbitrary<Outcome> = fc.oneof(
      { arbitrary: interrupted, weight: 8 },
      { arbitrary: fc.constant({ how: "dry run" } as const), weight: 1 },
      {
        arbitrary: fc.record({
          how: fc.constant("fault" as const),
          fault: fc.constantFrom(...(Object.keys(FAULTS) as (keyof typeof FAULTS)[])),
        }),
        weight: 2,
      },
    );
    const point = (before: string) => points[index(before)]!;

    await inSandboxes(
      outcome,
      {
        times: 3,
        examples: [
          // The first three once left the replaced rollback release on disk, and two of them the
          // hold on the running release too.
          { how: "stopped", at: points[index(EXITS) + 20]! },
          { how: "killed", at: point(CLEARED), webNext: true },
          { how: "killed", at: point(RECEIPT), webNext: true },
          { how: "1", at: point(RECEIPT) },
          { how: "killed", at: point(CHECKED_CANDIDATE) },
          { how: "75", at: point("'bun install --frozen-lockfile'") },
        ],
      },
      async (sandbox, given) => {
        const records = await approved(sandbox);
        const before = sandbox.state();
        const others = () => sandbox.ok("find lcb-verify copies | sort");
        const untouched = await others();
        if (given.how === "fault") {
          const content = given.fault === "fail-live" ? "$old" : FAULTS[given.fault];
          await sandbox.ok(
            `old=$(realpath dev-storage/current); echo "${content}" >${given.fault}`,
          );
        }
        const interruption = "at" in given && {
          BASH_ENV: join(sandbox.home, "interrupt.sh"),
          STOP_HOW: given.how,
          STOP_BEFORE: given.at.before,
          STOP_AFTER: String(given.at.after),
        };
        const first = await sandbox.run(
          `exec bin/sync.sh ${given.how === "dry run" ? "--check" : ""}`,
          interruption || {},
        );
        expect(first.status, first.out).not.toBe(75);
        const stopped = sandbox.state();
        if (given.how === "dry run") {
          expect(first.status, first.out).toBe(0);
          expect(stopped).toEqual(before);
        }
        const finished =
          stopped.current !== before.current && !stopped.unfinished.includes("pending");
        // Only a run that reached the end of its live check uses the records up.
        const reached = "at" in given ? points.indexOf(given.at) : 0;
        const usedUp = finished || reached > index(USED_UP);
        const none = { contract: undefined, migration: undefined };
        expect(stopped.records).toEqual(usedUp ? none : records);
        // A stop during the exit handler ends it, and the next run starts it again.
        const handled = given.how !== "killed" && !(reached > 0 && reached <= index(TRAPPED));
        if (handled && !(given.how === "stopped" && reached > index(EXITS))) {
          expect(stopped.unfinished, first.out).toEqual([]);
          expect(stopped.running).toBe(stopped.current);
        }
        // An updater from before each release had its own folder used the shared one.
        const older =
          "at" in given && given.olderUpdater && existsSync(join(sandbox.dev, "staged/verify"));
        if (older) {
          await sandbox.ok(`cp -a dev-storage/staged/verify/. lcb-verify
            rm -r dev-storage/staged/verify`);
        }

        await sandbox.ok(`rm -f fail-*; git -C api rev-parse change:drizzle >applied`);
        const webNext = "at" in given && given.webNext === true;
        if (webNext) {
          await sandbox.ok(`cd api; mkdir -p apps/web/app; echo page >apps/web/app/page.tsx
            git add .; git commit -qm web`);
        }
        const next = await sandbox.run("exec bin/sync.sh");
        const after = sandbox.state();
        expect(after.unfinished, next.out).toEqual([]);
        expect(after.running).toBe(after.current);
        expect(after.releases).toEqual([after.current, after.previous].toSorted());
        for (const name of after.releases) {
          expect(existsSync(join(sandbox.dev, name, "api/.next/lcb-dev-build")), name).toBe(true);
        }
        const switched = after.current !== before.current;
        // A release with no receipt yet is no base for skipping, so the web page is released over it.
        const again = webNext && finished && stopped.verified === before.verified;
        if (finished) expect(after.current !== stopped.current, next.out).toBe(again);
        const replaced = again ? stopped.current : before.current;
        expect(after.previous).toBe(switched ? replaced : before.previous);
        expect(after.records).toEqual(switched || usedUp ? none : records);
        // Without a hold, nothing keeps the change from going out.
        expect(switched, next.out).toBe(finished || stopped.failed === undefined);
        // Nor does a hold outlive the run that put the release live.
        if (switched) expect(after.failed, next.out).toBeUndefined();
        expect(next.status, next.out).toBe(switched ? 0 : 1);
        if (older) await sandbox.ok("rm -rf lcb-verify/api-[0-9]*");
        expect(await others()).toBe(untouched);
      },
    );
  }, 300_000);

  // Any web commit once released a held API again, and the updater deployed the bad build (#1083).
  it("holds a failed release until its backend inputs change or an empty commit follows it", async () => {
    // What the API is built from, and what the web app and the guides alone use.
    const backend = [
      "src/endpoint.ts",
      "package.json",
      "docs/api/README.md",
      "apps/web/package.json",
      "docs/agents/run.sh",
    ];
    const prose = [
      "README.md",
      "docs/agents/shops.md",
      ".agents/skills/linear/SKILL.md",
      "apps/web/app/style.css",
      "apps/web/public/logo.png",
    ];
    type Step =
      | { kind: "edit"; path: string; text: string }
      | { kind: "remove"; path: string }
      | { kind: "executable"; path: string }
      | { kind: "restore"; what: "all" | "prose" | "backend" }
      | { kind: "empty" };
    const step: fc.Arbitrary<Step> = fc.oneof(
      {
        weight: 5,
        arbitrary: fc.record({
          kind: fc.constant("edit" as const),
          path: fc.oneof(
            { weight: 3, arbitrary: fc.constantFrom(...prose) },
            { weight: 1, arbitrary: fc.constantFrom(...backend) },
          ),
          text: fc.constantFrom("one", "two"),
        }),
      },
      {
        weight: 1,
        arbitrary: fc
          .tuple(
            fc.constantFrom("remove" as const, "executable" as const),
            fc.constantFrom(...prose, ...backend),
          )
          .map(([kind, path]): Step => ({ kind, path })),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("restore" as const),
          what: fc.constantFrom("all" as const, "prose" as const, "backend" as const),
        }),
      },
      { weight: 1, arbitrary: fc.constant({ kind: "empty" as const }) },
    );
    const chain = fc.record({
      steps: fc.array(step, { maxLength: 6, size: "max" }),
      // An older updater's hold names a second commit too.
      hold: fc.constantFrom("", ` ${"a".repeat(40)}`),
    });
    type Files = Map<string, string>;
    // The files a step leaves, worked out without Git, and the command that makes the same change.
    function apply(files: Files, failed: Files, change: Step): [Files, string] {
      const next = new Map(files);
      if (change.kind === "edit") {
        const mode = files.get(change.path)?.split(" ")[0] ?? "644";
        next.set(change.path, `${mode} ${change.text}`);
        return [next, `mkdir -p "$(dirname ${change.path})"; echo ${change.text} >${change.path}`];
      }
      if (change.kind === "remove") {
        next.delete(change.path);
        return [next, `rm -f ${change.path}`];
      }
      if (change.kind === "executable") {
        const text = files.get(change.path)?.split(" ")[1];
        if (text === undefined) return [next, ":"];
        next.set(change.path, `755 ${text}`);
        return [next, `chmod +x ${change.path}`];
      }
      if (change.kind === "empty") return [next, ":"];
      const { what } = change;
      const paths = what === "all" ? [...prose, ...backend] : what === "prose" ? prose : backend;
      for (const path of paths) next.delete(path);
      for (const path of paths) if (failed.has(path)) next.set(path, failed.get(path)!);
      const commands = paths.map((path) =>
        failed.has(path) ? `git checkout -q failed -- ${path}` : `rm -f ${path}`,
      );
      return [next, commands.join("\n")];
    }
    const listed = (files: Files) => JSON.stringify([...files].sort());
    // Only an ordinary file is prose. One that can run counts as a backend input.
    const inputs = (files: Files) =>
      listed(
        new Map([...files].filter(([path, file]) => backend.includes(path) || /^755/.test(file))),
      );
    const edit = (path: string) => ({ kind: "edit" as const, path, text: "two" });
    const all = { kind: "restore" as const, what: "all" as const };
    const seen = { held: 0, released: 0 };

    await inSandboxes(
      chain,
      {
        times: 4,
        examples: [
          { steps: [edit("apps/web/app/style.css")], hold: "" },
          { steps: [edit("README.md"), edit("docs/agents/shops.md"), all], hold: "" },
          { steps: [{ kind: "empty" }], hold: "" },
        ],
      },
      async (sandbox, { steps, hold }) => {
        await sandbox.reset("served");
        const failed: Files = new Map([
          ["src/endpoint.ts", "644 broken"],
          ["README.md", "644 one"],
          ["apps/web/app/style.css", "644 one"],
        ]);
        let files = failed;
        const commands = [...failed].map(
          ([path, file]) =>
            `mkdir -p "$(dirname ${path})"; echo ${file.split(" ")[1]} >${path}; git add ${path}`,
        );
        commands.push("git commit -qm failed; git tag -f failed");
        for (const each of steps) {
          const [next, command] = apply(files, failed, each);
          files = next;
          commands.push(command, "git add -A; git commit -q --allow-empty -m next");
        }
        await sandbox.ok(`cd api\n${commands.join("\n")}
          cd ..; echo "$(git -C api rev-parse failed)${hold}" >dev-storage/failed; touch fail-build`);
        const before = sandbox.state();

        const { status, out } = await sandbox.run("exec bin/sync.sh");

        const retry = steps.length === 1 && listed(files) === listed(failed);
        const released = retry || inputs(files) !== inputs(failed);
        expect(status, out).toBe(1);
        // A released change is built, and this build fails.
        expect(out).toContain(released ? "build failed" : "holding a failed release");
        expect(sandbox.state()).toEqual(before);
        seen[released ? "released" : "held"]++;
      },
    );
    expect(Math.min(seen.held, seen.released)).toBeGreaterThan(0);
  }, 300_000);

  // The refusal once named no trees and no steps, and nothing let the release go out (LCB-474).
  it("names the two trees that, entered into the guide's record step, release the change", async () => {
    const guide = repoFile("docs/agents/local-dev.md");
    const section = cut(guide, "**Record and release.**", "\n## ");
    const recordStep = cut(section, "```bash\n", "\n```").slice("```bash\n".length);
    const change = fc.record({
      moved: fc.boolean(),
      schema: fc.stringMatching(/^[a-z]{1,8}$/),
      record: fc.constantFrom("missing", "swapped", "older"),
    });

    await inSandboxes(
      change,
      { times: 1, examples: [{ moved: false, schema: "table", record: "missing" }] },
      async (sandbox, { moved, schema, record }) => {
        await sandbox.reset("served");
        const drizzle = moved ? "apps/api/drizzle" : "drizzle";
        await sandbox.ok(`cd api
          ${moved ? "mkdir -p apps/api; git mv src drizzle apps/api/" : ""}
          echo ${schema} >${drizzle}/table; git add .; git commit -qm migration
          git rev-parse HEAD:${drizzle} >../applied
          cat >../bin/systemctl.new <<'SH'
#!/bin/bash
if [[ $* == '--user start lcb-dev-sync.service' ]]; then exec "$HOME/bin/sync.sh"; fi
exec "$HOME/bin/systemctl.real" "$@"
SH
          cd ../bin; chmod +x systemctl.new
          [[ -f systemctl.real ]] || cp systemctl systemctl.real
          mv systemctl.new systemctl`);
        const before = sandbox.state();
        const proposed = await sandbox.ok("cat applied");
        const older = `${"1".repeat(40)} ${proposed}\n`;
        const wrong = { missing: undefined, swapped: `${proposed} ${proposed}\n`, older }[record];
        if (wrong) writeFileSync(join(sandbox.dev, MIGRATION), wrong);

        const held = await sandbox.run("exec bin/sync.sh");
        expect(held.status, held.out).toBe(1);
        expect(sandbox.state().current).toBe(before.current);
        const message = held.out.split("\n").find((line) => line.startsWith("Dev update stopped:"));
        const ids = message?.match(/[0-9a-f]{40}/g);
        expect(ids, message).toHaveLength(2);
        expect(message).toMatch(/docs\/agents\/local-dev\.md#release-a-database-change/);

        const released = await sandbox.run(recordStep, {}, ids!.map((id) => `${id}\n`).join(""));
        expect(released.status, released.out).toBe(0);
        expect(sandbox.state().previous, released.out).toBe(before.current);
      },
    );
  }, 300_000);

  // Git's maintenance once held a lock file that vanished while a test copied the repository
  // (#1125). It starts after these commands, in the background, unless the setting is off.
  it("tests itself in repositories where no Git command starts work in the background", async () => {
    const commands = {
      commit: "git commit -q --allow-empty -m next",
      fetch: "git fetch -q origin",
      pull: "git pull -q --no-rebase origin main",
      merge: "git merge -q --no-ff -m merge 'HEAD^{commit}'",
      clone: "rm -rf ../copy; git clone -q . ../copy",
    };
    const names = Object.keys(commands) as (keyof typeof commands)[];
    await sandboxes[0]!.ok("rm -rf scratch; git clone -q api scratch");
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...names), { minLength: 1, maxLength: 5 }),
        async (used) => {
          const sandbox = sandboxes[0]!;
          const script = used.map((name) => commands[name]).join("\n");
          await sandbox.ok(`cd scratch; rm -f ../trace; export GIT_TRACE=$HOME/trace\n${script}`);
          const trace = readFileSync(join(sandbox.home, "trace"), "utf8");
          expect(trace).toContain("built-in: git");
          expect(trace.split("\n").filter((line) => line.includes("maintenance run"))).toEqual([]);
        },
      ),
      { ...runs(8), examples: [[["commit"]]], endOnFailure: true },
    );
  }, 300_000);
});
