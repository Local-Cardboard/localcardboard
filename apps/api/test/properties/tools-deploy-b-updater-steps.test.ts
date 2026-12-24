// Single steps of the dev machine's updater, cut from its scripts and run on many inputs, and the
// alert that follows each run.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { onLinux } from "../linux-only";
import { runs } from "./runs";
import { bash, cut, eachCase, REPO, repoFile } from "./tools-deploy-b-scripts";

const linux = onLinux(
  "properties/tools-deploy-b-updater-steps.test.ts",
  "the dev machine's updater",
);
const UPDATER = repoFile("deploy/dev/sync.sh");
const HELPERS = `${cut(UPDATER, "stop() {", "\n")}\n${cut(UPDATER, "matches_record() {", "\n}\n")}\n}`;

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-updater-steps-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

type Kind = "none" | "file" | "link" | "dangling" | "directory" | "pipe";
function place(path: string, kind: Kind, content: string) {
  if (kind === "file") writeFileSync(path, content);
  if (kind === "directory") mkdirSync(path);
  if (kind === "pipe") execFileSync("sh", ["-c", 'mkfifo "$1"', "sh", path]);
  if (kind === "link") writeFileSync(`${path}.target`, content);
  if (kind === "link" || kind === "dangling") symlinkSync(`${path}.target`, path);
}

const often = <T>(right: T, ...wrong: T[]) =>
  fc.oneof(
    { weight: 5, arbitrary: fc.constant(right) },
    { weight: 2, arbitrary: fc.constantFrom(...wrong) },
  );
const kinds = (wrong: Kind[]) =>
  fc.oneof(
    { weight: 8, arbitrary: fc.constant<Kind>("file") },
    { weight: 2, arbitrary: fc.constantFrom(...wrong) },
  );

describe.runIf(linux)("the updater's check of a changed contract or database", () => {
  const GATE = `git() {
      case $* in
        *" $served:docs/api/contract.ts") echo "$contract_from" ;;
        *" $api:docs/api/contract.ts") echo "$contract_to" ;;
        *" $served:./drizzle") echo "$tree_from" ;;
        *" $api:./drizzle") echo "$tree_to" ;;
        *) exit 9 ;;
      esac
    }
    ${HELPERS}
    served=served api=api old=old old_checkout=old checkout=new candidate=new migrates=false
    ${cut(UPDATER, 'from=$(git -C "$old_checkout"', "  inputs=$(backend_inputs")}
    echo "goes on"`;
  const IDS = ["a", "b", "c"].map((digit) => digit.repeat(40));
  const id = fc.constantFrom(...IDS);
  // Each part of a record is right or wrong by itself.
  const record = fc.record({
    kind: kinds(["none", "link", "dangling", "directory", "pipe"]),
    first: often("from", "to", "other"),
    separator: often(" ", "  ", "\t", "\n", ""),
    second: often("to", "from", "other"),
    end: often("\n", "", "\r\n", "\n\n", " \n", " more\n", "\nmore\n"),
  });
  type Record = typeof record extends fc.Arbitrary<infer T> ? T : never;
  const right = { kind: "file", first: "from", separator: " ", second: "to", end: "\n" } as const;
  const change = fc.record({
    from: id,
    to: id,
    record: fc.oneof(record, fc.constant<Record>(right)),
  });
  type Change = typeof change extends fc.Arbitrary<infer T> ? T : never;
  const bytes = ({ first, separator, second, end }: Record, from: string, to: string) => {
    const ids: { [name: string]: string } = { from, to, other: "d".repeat(40) };
    return `${ids[first]}${separator}${ids[second]}${end}`;
  };

  // Nothing could release a changed contract (#1039) or a changed database (LCB-474), and the
  // refusal of the second named neither tree.
  it("lets one through only with a record of exactly that pair, and names the pair it stops", async () => {
    const seen = { released: 0, held: 0 };
    const example = (contract: Partial<Record>, migration: Partial<Record>): [Change, Change] => [
      { from: IDS[0]!, to: IDS[1]!, record: { ...right, ...contract } },
      { from: IDS[1]!, to: IDS[2]!, record: { ...right, ...migration } },
    ];
    const known = [
      example({}, {}),
      example({ kind: "link" }, {}),
      example({}, { kind: "none" }),
      example({}, { first: "to" }),
      example({}, { second: "from" }),
      example({}, { separator: "  " }),
    ];
    const pair = fc.tuple(change, change);
    await fc.assert(
      fc.asyncProperty(fc.array(pair, { minLength: 20, maxLength: 20 }), async (cases) => {
        const results = await eachCase(dir, cases, GATE, (folder, [contract, tree]) => {
          for (const [name, { from, to, record: made }] of [
            ["contract-checked", contract],
            ["migration-checked", tree],
          ] as const) {
            place(join(folder, name), made.kind, bytes(made, from, to));
          }
          return `contract_from=${contract.from} contract_to=${contract.to}
            tree_from=${tree.from} tree_to=${tree.to}`;
        });
        for (const { one, status, out, err } of results) {
          const stopped = one.find(
            ({ from, to, record: made }) =>
              from !== to && !(made.kind === "file" && bytes(made, from, to) === `${from} ${to}\n`),
          );
          expect({ status, one, err }).toMatchObject({ status: stopped ? 1 : 0 });
          expect(out).toBe(stopped ? "" : "goes on\n");
          if (stopped) expect(err).toContain(`from ${stopped.from} to ${stopped.to}`);
          if (one.some(({ from, to }) => from !== to)) seen[stopped ? "held" : "released"]++;
        }
      }),
      { ...runs(5), examples: [[known]] },
    );
    expect(seen.released).toBeGreaterThan((seen.held + seen.released) / 20);
  }, 300_000);

  // The updater's test once had no record that was wrong in the running tree alone (LCB-474), so
  // a check that never read that tree would have passed.
  it("is tested with a migration record wrong in each part alone", () => {
    const list = /for contents in (.+); do\n.*"\$root\/migration-checked"/.exec(
      repoFile("deploy/dev/test-sync.sh"),
    );
    const records = [...list![1]!.matchAll(/"([^"]*)"/g)].map(([, text]) => text!);
    const careless: { [part: string]: (text: string, from: string, to: string) => boolean } = {
      "the running tree": (text, _, to) => new RegExp(`^\\S+ ${to}$`).test(text),
      "the proposed tree": (text, from) => new RegExp(`^${from} \\S+$`).test(text),
      "the one space between": (text, from, to) => new RegExp(`^${from}\\s+${to}$`).test(text),
      "the end of the line": (text, from, to) => text.startsWith(`${from} ${to}`),
    };
    const parts = Object.keys(careless);
    fc.assert(
      fc.property(fc.uniqueArray(id, { minLength: 2, maxLength: 2 }), ([from, to]) => {
        const tried = records.map((text) => text.replaceAll("$from", from!).replaceAll("$to", to!));
        expect(tried).not.toContain(`${from} ${to}`);
        const missed = parts.filter(
          (part) => !tried.some((text) => careless[part]!(text, from!, to!)),
        );
        expect(missed).toEqual([]);
      }),
      runs(20),
    );
  }, 300_000);

  // The guide had no steps for a changed database (LCB-474).
  it("points only to steps that the guides have", () => {
    const links = [...UPDATER.matchAll(/(docs\/[\w./-]+\.md)#([\w-]+)/g)];
    expect(links.length).toBeGreaterThan(1);
    for (const [link, file, heading] of links) {
      const headings = [...repoFile(file!).matchAll(/^#+ (.+)$/gm)].map(([, text]) =>
        text!
          .toLowerCase()
          .replace(/[^\w -]/g, "")
          .replaceAll(" ", "-"),
      );
      expect(headings, link).toContain(heading);
    }
  });
});

describe.runIf(linux)("the updater's record of a failed release", () => {
  // An empty, linked or longer record once read as another release, and the held one went out
  // (#1083).
  it("counts only as one line of one or two commit IDs, and anything else stops the run", async () => {
    const commit = often(
      "a1b2".repeat(10),
      "a".repeat(39),
      "a".repeat(41),
      "A".repeat(40),
      "",
      "g".repeat(40),
    );
    const content = fc
      .record({
        first: commit,
        rest: fc.oneof(
          fc.constant(""),
          fc.tuple(often(" ", "  ", "\t", "\n"), commit).map((parts) => parts.join("")),
        ),
        more: often("", " ", ` ${"b".repeat(40)}`, "\0"),
        end: often("\n", "", "\r\n", "\n\n", "\nmore\n"),
      })
      .map(({ first, rest, more, end }) => `${first}${rest}${more}${end}`);
    const held = fc.record({
      kind: kinds(["none", "link", "dangling", "directory", "pipe"]),
      content,
    });
    const step = `${HELPERS}\n${cut(UPDATER, "failed_api=\n", "candidate=$old\n")}\necho "failed=$failed_api"`;
    const valid = `${"a1b2".repeat(10)}\n`;
    let read = 0;
    let tried = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(held, { minLength: 20, maxLength: 20 }), async (cases) => {
        const results = await eachCase(dir, cases, step, (folder, one) => {
          place(join(folder, "failed"), one.kind, one.content);
          return "";
        });
        for (const { one, folder, status, out, err } of results) {
          const { kind, content: text } = one;
          const holds = kind === "file" && /^[0-9a-f]{40}(?: [0-9a-f]{40})?\n$/.test(text);
          const goesOn = holds || kind === "none";
          expect({ ...one, status, err }).toMatchObject({ status: goesOn ? 0 : 1 });
          if (goesOn) expect(out).toBe(`failed=${holds ? text.slice(0, 40) : ""}\n`);
          else expect(err).toContain("invalid failed release record");
          // The operator can still look at a record that made no sense.
          if (kind === "file") expect(readFileSync(join(folder, "failed"), "utf8")).toBe(text);
          tried++;
          if (holds) read++;
        }
      }),
      {
        ...runs(5),
        examples: [
          [
            [
              { kind: "file", content: "" },
              { kind: "link", content: valid },
              { kind: "file", content: `${valid}extra\n` },
              { kind: "dangling", content: "" },
              { kind: "file", content: valid },
            ],
          ],
        ],
      },
    );
    expect(read).toBeGreaterThan(tried / 50);
  }, 300_000);
});

function stub(folder: string, name: string, body: string) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), `#!/bin/bash\n${body}`);
  chmodSync(join(folder, name), 0o755);
}

describe.runIf(linux)("an update that has to wait", () => {
  // Waiting for CI or a moved main once counted as a failure and sent an alert (#1106).
  it("ends with 75 exactly when only CI's run or a newer commit is in the way", async () => {
    const home = mkdtempSync(join(dir, "main-"));
    const bin = join(home, "bin");
    // The first question is which commit main offers, and the second whether it moved.
    stub(
      bin,
      "git",
      `head=$(cat offered 2>/dev/null) && rm offered || head=$(cat head)
       [[ $* == "ls-remote --exit-code "*" refs/heads/main" && -n $head ]] || exit 2
       printf '%s\\trefs/heads/main\\n' "$head"`,
    );
    stub(bin, "gh", 'cat reply; exit "$(cat gh-status)"');
    const API = "a".repeat(40);
    const WAITS = ["queued", "in_progress", "waiting", "pending", "requested"];
    const head = often(API, "b".repeat(40), "");
    const reply = fc.record({
      status: fc.oneof(fc.constant("completed"), fc.constantFrom(...WAITS, "stale")),
      conclusion: often("success", "failure", "cancelled", "timed_out", "skipped", "neutral"),
      runs: often("ours", "none", "another commit", "another branch", "a pull request", "no JSON"),
      ghStatus: often(0, 1, 75),
    });
    const given = fc.record({ offered: head, head, reply });
    type Given = typeof given extends fc.Arbitrary<infer T> ? T : never;
    const usual = {
      status: "completed",
      conclusion: "success",
      runs: "ours",
      ghStatus: 0,
    } as const;
    const wait = (more: Partial<Given["reply"]>): Given => ({
      offered: API,
      head: API,
      reply: { ...usual, ...more },
    });
    const script = join(REPO, "deploy/dev/sync.sh");
    const seen = { 0: 0, 1: 0, 75: 0 };
    await fc.assert(
      fc.asyncProperty(fc.array(given, { minLength: 10, maxLength: 10 }), async (cases) => {
        const results = await eachCase(
          dir,
          cases,
          `PATH="${bin}:$PATH"; "${script}" --check-main ${API}`,
          (folder, one) => {
            const { runs: listed, ghStatus, status, conclusion } = one.reply;
            const run = {
              head_sha: listed === "another commit" ? "b".repeat(40) : API,
              head_branch: listed === "another branch" ? "feature" : "main",
              event: listed === "a pull request" ? "pull_request" : "push",
              status,
              conclusion: status === "completed" ? conclusion : null,
            };
            const body = { workflow_runs: listed === "none" ? [] : [run] };
            writeFileSync(join(folder, "offered"), one.offered);
            writeFileSync(join(folder, "head"), one.head);
            writeFileSync(
              join(folder, "reply"),
              listed === "no JSON" ? "<html>" : JSON.stringify(body),
            );
            writeFileSync(join(folder, "gh-status"), String(ghStatus));
            return "";
          },
        );
        for (const { one, status, err } of results) {
          const { offered, head: later, reply: got } = one;
          const readable = got.ghStatus === 0 && (got.runs === "ours" || got.runs === "none");
          const waits = got.runs === "none" || WAITS.includes(got.status);
          const passes = got.status === "completed" && got.conclusion === "success";
          let expected: 0 | 1 | 75 = waits ? 75 : passes ? 0 : 1;
          if (later !== API) expected = later ? 75 : 1;
          if (!readable) expected = 1;
          if (offered !== API) expected = offered ? 75 : 1;
          // Git's own status can end a run too, and it is not a wait.
          expect({ status: status === 2 ? 1 : status, one, err }).toMatchObject({
            status: expected,
          });
          expect(err.includes("Dev update deferred:")).toBe(expected === 75);
          seen[expected]++;
        }
      }),
      {
        ...runs(4),
        examples: [
          [
            [
              wait({ status: "queued" }),
              wait({ runs: "none" }),
              { ...wait({}), head: "b".repeat(40) },
              { ...wait({}), offered: "b".repeat(40) },
              wait({ conclusion: "failure" }),
              wait({ ghStatus: 75 }),
              wait({}),
            ],
          ],
        ],
      },
    );
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  }, 300_000);

  it("neither starts, ends nor renews a streak of failures, which alerts once a day", async () => {
    const DAY = 86_400;
    const home = mkdtempSync(join(dir, "alerts-"));
    const root = join(home, ".local/share/localcardboard/dev");
    mkdirSync(join(root, "current/.next"), { recursive: true });
    stub(join(home, "bin"), "journalctl", "echo 'Dev update stopped: made up'");
    stub(join(home, "bin"), "git", "printf '%s\\trefs/heads/main\\n' made-up");
    stub(
      join(home, "bin"),
      "gh",
      `[[ ! -f $HOME/refused ]] || exit 1
       for word; do [[ $word != since=* ]] || echo "\${word#since=}" >>"$HOME/sent"; done`,
    );
    const step = fc.record({
      // systemd's SERVICE_RESULT and EXIT_STATUS.
      result: fc.oneof(
        { weight: 3, arbitrary: fc.constant("exit-code 1") },
        { weight: 3, arbitrary: fc.constant("exit-code 75") },
        { weight: 1, arbitrary: fc.constantFrom("success 0", "timeout TERM", "signal KILL") },
      ),
      // Seconds since the run before. The clock runs on during a test, so no gaps add up to
      // the limit of a day.
      gap: fc.constantFrom(300, 3_600, DAY / 2 - 60, DAY - 60, DAY + 60, 3 * DAY),
      accepted: fc.integer({ min: 0, max: 4 }).map((n) => n > 0),
    });
    const usual = { result: "exit-code 1", gap: 300, accepted: true };
    const wait = { ...usual, result: "exit-code 75" };
    const seen = { alerts: 0, quiet: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { minLength: 1, maxLength: 12, size: "max" }),
        async (steps) => {
          for (const name of ["failing", "told"]) rmSync(join(root, name), { force: true });
          for (const name of ["sent", "refused"]) rmSync(join(home, name), { force: true });
          const script = steps.map(({ result, gap, accepted }) => {
            const [service, status] = result.split(" ");
            // A gap makes the files that much older, as the clock itself can't be moved.
            return `for file in "${root}"/{failing,told}; do
              [[ ! -e $file ]] || touch -d "@$(($(stat -c %Y "$file") - ${gap}))" "$file"
            done
            ${accepted ? 'rm -f "$HOME/refused"' : 'touch "$HOME/refused"'}
            : >"$HOME/sent"
            SERVICE_RESULT=${service} EXIT_STATUS=${status} "${join(REPO, "deploy/dev/tell.sh")}" || true
            for file in "${root}"/{failing,told}; do
              if [[ -e $file ]]; then echo -n "$(($(date +%s) - $(stat -c %Y "$file"))) "; else echo -n '- '; fi
            done
            if [[ -s $HOME/sent ]]; then echo "$(($(date +%s) - $(date -d "$(cat "$HOME/sent")" +%s)))"; else echo -; fi`;
          });
          const { out } = await bash(script.join("\n"), {
            env: { PATH: `${join(home, "bin")}:${process.env.PATH}`, HOME: home },
            cwd: home,
          });
          let streak: number | undefined;
          let told: number | undefined;
          let now = 0;
          const expected = steps.map(({ result, gap, accepted }) => {
            now += gap;
            let sent = false;
            if (result === "success 0") streak = told = undefined;
            else if (result !== "exit-code 75") {
              streak ??= now;
              if (told === undefined || now - told > DAY) {
                sent = accepted;
                if (accepted) told = now;
              }
            }
            seen[sent ? "alerts" : "quiet"]++;
            return [streak, told, sent ? streak : undefined].map((at) =>
              at === undefined ? "-" : now - at,
            );
          });
          const lines = out
            .trimEnd()
            .split("\n")
            .map((line) => line.split(" "));
          expect(lines, out).toHaveLength(steps.length);
          for (const [i, line] of lines.entries()) {
            for (const [n, age] of expected[i]!.entries()) {
              const got = line[n]!;
              const about = age === "-" ? got === "-" : Math.abs(Number(got) - age) < 20;
              expect(
                about,
                `run ${i + 1} of ${JSON.stringify(steps)}: ${line} for ${expected[i]}`,
              ).toBe(true);
            }
          }
        },
      ),
      {
        ...runs(10),
        examples: [
          [[wait, usual, wait, { ...usual, gap: DAY / 2 }, { ...usual, gap: DAY / 2 }]],
          [[usual, { ...wait, gap: DAY + 60 }, usual]],
        ],
        endOnFailure: true,
      },
    );
    expect(Math.min(seen.alerts, seen.quiet)).toBeGreaterThan(0);
  }, 300_000);
});
