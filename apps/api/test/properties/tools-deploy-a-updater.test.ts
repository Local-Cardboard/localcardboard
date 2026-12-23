import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitFixtureEnv } from "../git-fixture";
import { onLinux } from "../linux-only";
import { runs } from "./runs";
import { ROOT } from "./tools-deploy-a-selector";

// The dev updater's guard, run in a home of its own with a systemd that a test controls.

const SCRIPTS = ["sync.sh", "tell.sh", "check.sh", "check.mjs"];
const UNITS = ["lcb-dev-sync.service", "lcb-dev-sync.timer"];
const FILES = [...SCRIPTS, ...UNITS];

// Read by every Bash the guard starts, before its first line. Time passes only here: a call
// that waits moves the script's own clock on by as much, and none sleeps for real.
const CLOCK = `
pass() { if [[ $BASH_SUBSHELL == 0 ]]; then SECONDS=$((SECONDS + $1)); fi; echo "$1" >>"$HOME/waited"; }
sleep() { pass "$1"; }
timeout() {
  local limit=$3 status=0
  LIMITED=1 "\${@:4}" || status=$?
  # The stand-in systemctl gives this status to a call that hangs.
  if [[ $status == 199 ]]; then pass "$limit"; return 124; fi
  return "$status"
}`;

// Each call to the service does what its file under calls/ says, and the guard hangs with one
// that nothing limits.
const SYSTEMCTL = `#!/bin/bash
hang() {
  if [[ -n \${LIMITED:-} ]]; then exit 199; fi
  echo "$1 hangs with no limit" >>"$HOME/hung"
  kill -KILL "$PPID"
  exit 1
}
case "$2 \${3#--}" in
  "is-active quiet") if [[ $4 == *.path ]]; then exit 0; fi; grep -qx active "$HOME/timer" ;;
  "daemon-reload ") ;;
  "restart lcb-dev-sync.timer") echo active >"$HOME/timer" ;;
  "show lcb-dev-sync.timer")
    case $5 in Triggers) echo lcb-dev-sync.service ;; ActiveState) cat "$HOME/timer" ;; *) cat "$HOME/enabled" ;; esac ;;
  "show lcb-dev-sync.service")
    polls=$(cat "$HOME/polls" 2>/dev/null || echo 0)
    if (( polls > 0 )); then echo $((polls - 1)) >"$HOME/polls"; echo activating; else echo inactive; fi ;;
  "start lcb-dev-sync.service")
    case $START in
      fail) exit 1 ;;
      hang) echo 1000 >"$HOME/polls"; hang start ;;
      silent) ;;
      half) touch "$PENDING/ready" ;;
      *) touch "$PENDING/ready" "$PENDING/post"; echo "$START" >"$HOME/polls" ;;
    esac ;;
  "stop lcb-dev-sync.service")
    case $STOP in
      fail) exit 1 ;;
      hang) hang stop ;;
      *) echo "$STOP" >"$HOME/polls" ;;
    esac ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac`;

describe.runIf(onLinux("properties/tools-deploy-a-updater.test.ts", "the updater's guard"))(
  "the dev updater's guard",
  { timeout: 60_000 },
  () => {
    let home: string;
    let root: string;
    let env: NodeJS.ProcessEnv;
    const checkout = () => join(home, "checkout");
    const installedAt = (file: string) =>
      UNITS.includes(file) ? join(home, ".config/systemd/user", file) : join(root, "bin", file);

    const run = (command: string, args: string[], cwd = root, more = {}) => {
      const options = { cwd, env: { ...env, ...more }, encoding: "utf8", timeout: 20_000 } as const;
      const { status, stdout, stderr } = spawnSync(command, args, options);
      return { status, said: stdout + stderr };
    };
    const git = (...args: string[]) => run("git", args, checkout()).said.trim();
    const guard = (...args: string[]) => run("bash", [join(ROOT, "deploy/dev/guard.sh"), ...args]);

    // Small files that pass the guard's checks. The replacement's own check of main succeeds.
    const version = (file: string, words: string) =>
      file.endsWith(".mjs") ? `// ${words}\n` : `#!/bin/bash\n# ${words}\n`;
    function put(path: string, text: string, mode = 0o644) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
      chmodSync(path, mode);
    }
    function install(words: string) {
      for (const file of FILES)
        put(installedAt(file), version(file, words), UNITS.includes(file) ? 0o600 : 0o700);
    }
    /** Commits these versions of the updater's files, and returns the commit. */
    function propose(words: Record<string, string>) {
      for (const [file, text] of Object.entries(words))
        put(
          join(checkout(), "deploy/dev", file),
          version(file, text),
          file.endsWith(".sh") ? 0o755 : 0o644,
        );
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", "update");
      return git("rev-parse", "HEAD");
    }
    const installed = () =>
      Object.fromEntries(FILES.map((file) => [file, readFileSync(installedAt(file), "utf8")]));

    beforeAll(() => {
      home = mkdtempSync(join(tmpdir(), "lcb-guard-laws-"));
      root = join(home, ".local/share/localcardboard/dev");
      mkdirSync(checkout());
      const bin = join(home, "stubs");
      put(join(bin, "systemctl"), SYSTEMCTL, 0o755);
      put(join(bin, "systemd-analyze"), "#!/bin/sh\n", 0o755);
      put(join(home, "clock.sh"), CLOCK);
      mkdirSync(root, { recursive: true });
      env = {
        ...gitFixtureEnv(),
        ...{ HOME: home, PATH: `${bin}:${process.env.PATH}`, BASH_ENV: join(home, "clock.sh") },
        PENDING: join(root, "updater-pending"),
      };
      git("init", "-q", "-b", "main", "--template=");
    });
    afterAll(() => rmSync(home, { recursive: true, force: true }));

    it("takes a new updater only past no record of a failed one, or a whole record of another (#1109)", () => {
      install("old");
      const revision = propose(Object.fromEntries(FILES.map((file) => [file, "offered"])));
      const listing = git("ls-tree", revision, "--", ...FILES.map((file) => `deploy/dev/${file}`));
      const hash = { cwd: checkout(), env, input: `${listing}\n`, encoding: "utf8" } as const;
      const key = spawnSync("git", ["hash-object", "--stdin"], hash).stdout.trim();
      const other = "0123456789abcdef0123456789abcdef01234567";
      const record = join(root, "updater-failed");

      // Every text a record can hold, by how it differs from a whole one.
      const texts = [key, other].flatMap((held) => [
        ...[`${held}\n`, held, `${held}\n\n`, `${held}\n${held}\n`, `${held}\nextra`, ` ${held}\n`],
        ...[`${held} \n`, `${held}\r\n`, `${held}0\n`, `${held.slice(1)}\n`, `\n${held}\n`],
        ...[`${held.toUpperCase()}\n`, `${held}\0\n`, `${held.slice(1)}g\n`],
      ]);
      const cases: { what: string; make: () => void; whole?: string }[] = [
        { what: "no record", make: () => {}, whole: "" },
        ...["", "\n", ...texts].map((text) => ({
          what: JSON.stringify(text),
          make: () => writeFileSync(record, text),
          whole: [key, other].find((held) => text === `${held}\n`),
        })),
        { what: "a folder", make: () => mkdirSync(record) },
        { what: "a link to nothing", make: () => symlinkSync("missing", record) },
        ...[key, other].map((held) => ({
          what: `a link to a whole record of ${held === key ? "this" : "another"}`,
          make: () => {
            writeFileSync(join(root, "elsewhere"), `${held}\n`);
            symlinkSync("elsewhere", record);
          },
        })),
      ];
      const look = () => {
        const kind = lstatSync(record, { throwIfNoEntry: false });
        if (!kind) return "none";
        if (kind.isDirectory()) return "folder";
        return kind.isSymbolicLink() ? `to ${readlinkSync(record)}` : readFileSync(record, "utf8");
      };
      for (const { what, make, whole } of cases) {
        for (const left of ["updater-failed", "updater-pending", "elsewhere"])
          rmSync(join(root, left), { recursive: true, force: true });
        make();
        const before = look();
        const { status, said } = guard("offer", checkout(), revision);
        const queued = whole !== undefined && whole !== key;
        expect({ what, status, queued: existsSync(env.PENDING!), record: look() }).toEqual({
          ...{ what, status: queued ? 75 : 1, queued, record: before },
        });
        if (queued) expect(said, what).toContain(`Queued updater ${key}`);
        else
          expect(said, what).toContain(whole === key ? "held at" : "invalid updater-failed record");
      }
    });

    it("ends with one whole updater, old or new, however the new one starts or stops (#1109)", () => {
      const change = fc.record({
        // Some files stay as they are, but at least one changes.
        changed: fc.subarray(FILES, { minLength: 1 }),
        start: fc.constantFrom("0", "3", "45", "65", "fail", "hang", "silent", "half"),
        stop: fc.constantFrom("0", "3", "hang", "fail"),
        timer: fc.constantFrom("active", "inactive"),
        enabled: fc.constantFrom("enabled", "disabled"),
      });
      type Change = typeof change extends fc.Arbitrary<infer Value> ? Value : never;
      const all = { changed: FILES, timer: "active", enabled: "enabled" } as const;
      const examples: [Change][] = [
        [{ ...all, start: "0", stop: "0" }],
        [{ ...all, start: "hang", stop: "0" }],
        [{ ...all, start: "silent", stop: "hang" }],
        [{ ...all, start: "65", stop: "3" }],
      ];
      let round = 0;
      fc.assert(
        fc.property(change, ({ changed, start, stop, timer, enabled }) => {
          const words = `round ${++round}`;
          for (const left of ["updater-failed", "updater-pending", "updater-next"])
            rmSync(join(root, left), { recursive: true, force: true });
          for (const left of ["polls", "waited", "hung"]) rmSync(join(home, left), { force: true });
          install(words);
          writeFileSync(join(home, "timer"), `${timer}\n`);
          writeFileSync(join(home, "enabled"), `${enabled}\n`);
          const before = installed();
          const revision = propose(
            Object.fromEntries(
              FILES.map((file) => [file, changed.includes(file) ? `${words}, new` : words]),
            ),
          );
          expect(guard("offer", checkout(), revision).status).toBe(75);

          const { status, said } = run("bash", [join(ROOT, "deploy/dev/guard.sh"), "apply"], root, {
            ...{ START: start, STOP: stop },
          });
          const hung = join(home, "hung");
          expect(existsSync(hung) ? readFileSync(hung, "utf8") : "", said).toBe("");
          // Two waits of a minute for the service, and what it takes to end each.
          const waited = existsSync(join(home, "waited"))
            ? readFileSync(join(home, "waited"), "utf8").split("\n").map(Number)
            : [0];
          expect(waited.reduce((sum, each) => sum + each)).toBeLessThanOrEqual(125);

          const works = ["0", "3", "45"].includes(start);
          const next = Object.fromEntries(
            FILES.map((file) => [
              file,
              version(file, changed.includes(file) ? `${words}, new` : words),
            ]),
          );
          expect({ status, installed: installed() }, said).toEqual({
            ...{ status: works ? 0 : 1, installed: works ? next : before },
          });
          expect(existsSync(join(root, "updater-failed")), said).toBe(!works);
          expect(readFileSync(join(home, "timer"), "utf8")).toBe(`${timer}\n`);
        }),
        { ...runs(3), examples },
      );
    });
  },
);
