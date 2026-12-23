import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { changeOf } from "../pr-change";
import { runs } from "./runs";
import { selector, stepsOf } from "./tools-deploy-a-selector";

// CI's own step picks the checks here, in a throwaway repository with the real Git.

const ALL = ["backend", "dependencies", "rust", "rust_dependencies", "web"];

// Every kind of path the step tells apart, and the checks that each needs.
const AREAS: { needs: string[]; paths: string[] }[] = [
  {
    needs: [],
    paths: [
      ...["README.md", "AGENTS.md", "docs/architecture.md", "docs/agents/git.md"],
      ...["docs/research/note.md", ".agents/skills/linear/SKILL.md"],
      ".agents/skills/verify-localcardboard/features/deck.md",
    ],
  },
  { needs: ["web"], paths: ["apps/web/app/page.tsx", "apps/web/package.json"] },
  {
    needs: ["backend"],
    paths: [
      ...["apps/api/src/lib/deck/command.ts", "apps/api/package.json", "apps/api/test/a.test.ts"],
      ...["docs/api/README.md", "docs/api/card-trip.ts", "deploy/dev/sync.sh"],
    ],
  },
  {
    needs: ["backend", "web"],
    paths: ["package.json", "knip.jsonc", "tsconfig.json", "packages/contracts/index.ts"],
  },
  { needs: ["backend", "web", "dependencies"], paths: ["bun.lock", "bunfig.toml"] },
  {
    needs: ["backend", "rust"],
    paths: [
      ...["apps/api/src/db/schema.ts", "apps/api/src/imports/new.ts", "apps/api/drizzle/1/x.sql"],
      "apps/api/test/fixtures/suggest-cards.jsonl",
    ],
  },
  {
    needs: ["backend", "rust", "rust_dependencies"],
    paths: ["apps/api/searchd/Cargo.toml", "apps/api/searchd/Cargo.lock"],
  },
  { needs: ALL, paths: [".github/workflows/ci.yml", "tools/new.ts", "docs/new.md", "LICENSE"] },
];

// Where a file can be. The star is the part of its name that a test picks.
const DOCUMENTS = ["docs/agents/*.md", "docs/research/*.md"];
const FOLDERS = [
  ...["apps/api/src/lib/*.ts", "apps/api/src/db/search/*.ts", "apps/api/src/lib/search/*.ts"],
  ...["apps/api/drizzle/*.sql", "apps/api/searchd/src/*.rs", "apps/web/app/*.tsx"],
  ...["packages/contracts/*.ts", "deploy/check/*.mjs", "docs/*.ts", "tools/*.ts"],
];

type Kind = "added" | "edited" | "deleted";
type PathChange = { path: string; needs: string[]; kind: Kind };

/** The files on one side of a change, with one more that never changes. */
const side = (changes: PathChange[], absent: Kind, text: string) => ({
  ".kept": "",
  ...Object.fromEntries(
    changes.filter(({ kind }) => kind !== absent).map(({ path }) => [path, text]),
  ),
});
const alone = (path: string) => ({ before: {}, after: { [path]: "new\n" } });

function together(needs: string[][]) {
  const union = [...new Set(needs.flat())].filter((check) => check !== "docs_only").sort();
  return union.length > 0 ? union : ["docs_only"];
}

/** Whether a step with this `if` runs. Knows the comparisons the audit steps are written in. */
function stepRuns(text: string, event: string, checks: string[]) {
  const condition = /^ {8}if: (.+)$/m.exec(text)?.[1]?.replace(/^"(.*)"$/, "$1");
  if (!condition) return true;
  const comparisons = condition.replace(/^!cancelled\(\) && \((.*)\)$/, "$1").split(" || ");
  return comparisons.some((comparison) => {
    const [, name, sign, wanted] = /^([\w.]+) (==|!=) '([^']*)'$/.exec(comparison) ?? [];
    const output = /^steps\.changes\.outputs\.(\w+)$/.exec(name ?? "")?.[1];
    if (!output && name !== "github.event_name") throw new Error(`Can't read: ${condition}`);
    const value = output ? String(checks.includes(output)) : event;
    return (value === wanted) === (sign === "==");
  });
}

describe("CI's choice of checks", { timeout: 60_000 }, () => {
  let ci: ReturnType<typeof selector>;
  beforeAll(() => {
    ci = selector();
  });
  afterAll(() => ci.remove());

  it("is every check, and never an error, when it can't read a whole diff (#470, #1045)", () => {
    ci.save({
      older: { "README.md": "old\n", "docs/agents/a.md": "old\n" },
      newer: { "README.md": "new\n", "docs/agents/a.md": "old\n" },
    });
    const blob = ci.git(["rev-parse", "newer:README.md"]);
    // Git has this commit but not its files, as in a clone cut short.
    const person = "F <f@example.com> 1 +0000";
    const cut = ci.git(
      ["hash-object", "-t", "commit", "-w", "--literally", "--stdin"],
      `tree ${"1".repeat(40)}\nauthor ${person}\ncommitter ${person}\n\ncut\n`,
    );
    const unreadable = ["", "0".repeat(40), "2".repeat(40), "no-such-branch", blob, cut];
    const commits = ["older", "newer", ...unreadable];
    const cases = ["pull_request", "push", "schedule", "workflow_dispatch"].flatMap((event) =>
      commits.flatMap((base) => commits.map((head) => ({ event, base, head }))),
    );
    const chosen = ci.compare(cases);
    expect(cases.map((each, k) => ({ ...each, ...chosen[k] }))).toEqual(
      cases.map((each) => {
        const readable = [each.base, each.head].every((commit) => !unreadable.includes(commit));
        const compares = each.event === "pull_request" || each.event === "push";
        const docs = compares && readable && each.base !== each.head;
        return { ...each, status: 0, checks: docs ? ["docs_only"] : ALL };
      }),
    );
  });

  it("is what each changed path needs, with an audit on a pull request only for new dependencies (#470, #884)", () => {
    const steps = stepsOf("ci.yml");
    const audits = ["Audit dependencies", "Rust advisories (warning)"].map(
      (name) => steps.find((step) => step.name === name)!.text,
    );
    function check(changes: PathChange[][]) {
      const chosen = ci.select(
        changes.map((paths) => ({
          before: side(paths, "added", "old\n"),
          after: side(paths, "deleted", "new\n"),
        })),
      );
      const wanted = changes.map((paths) => together(paths.map(({ needs }) => needs)));
      expect(chosen).toEqual(wanted.map((checks) => ({ status: 0, checks })));
      const audited = (event: string) =>
        chosen.map(({ checks }) => audits.map((text) => stepRuns(text, event, checks)));
      expect(audited("pull_request")).toEqual(
        wanted.map((checks) => [
          checks.includes("dependencies"),
          checks.includes("rust_dependencies"),
        ]),
      );
      for (const event of ["push", "schedule"]) {
        expect(audited(event).flat()).not.toContain(false);
      }
    }
    check(
      AREAS.flatMap(({ needs, paths }) => paths.map((path) => [{ path, needs, kind: "edited" }])),
    );

    // Draws an area first, so that the ones with few paths turn up as often as the others.
    const pathChange = fc.constantFrom(...AREAS).chain(({ needs, paths }) =>
      fc.record({
        path: fc.constantFrom(...paths),
        needs: fc.constant(needs),
        kind: fc.constantFrom<Kind>("added", "edited", "deleted"),
      }),
    );
    const change = fc.uniqueArray(pathChange, {
      ...{ minLength: 2, maxLength: 5 },
      selector: ({ path }) => path,
    });
    fc.assert(fc.property(fc.array(change, { minLength: 1, maxLength: 8 }), check), runs(6));
  });

  it("covers both places of a moved file, however Git shows moves (#472)", () => {
    const place = fc.tuple(
      fc.constantFrom(...DOCUMENTS, ...FOLDERS),
      fc.constantFrom("plain", "plain", "with space", "é", 'a"quote', "new\nline", "back\\slash"),
    );
    const move = fc.record({
      ...{ from: place, to: place, edited: fc.boolean() },
      text: fc.constantFrom("", "same\n", "a longer text that a move can edit\n".repeat(20)),
    });
    const settings = fc.constantFrom("false", "true", "copies");
    // Code that becomes a document, by Git's own default settings.
    const documented = {
      from: ["apps/api/src/lib/*.ts", "plain"] as [string, string],
      to: ["docs/agents/*.md", "plain"] as [string, string],
      ...{ text: "same\n", edited: false },
    };
    fc.assert(
      fc.property(settings, fc.array(move, { minLength: 1, maxLength: 4 }), (setting, moves) => {
        ci.git(["config", "diff.renames", setting]);
        // Numbers keep the moves apart.
        const moved = moves.map(({ from, to, text, edited }, k) => ({
          old: from[0].replace("*", () => `${from[1]}${k}old`),
          new: to[0].replace("*", () => `${to[1]}${k}new`),
          ...{ text, newText: text + (edited ? "more\n" : "") },
        }));
        const paths = moved.flatMap((each) => [each.old, each.new]);
        const [all, ...each] = ci.select([
          {
            before: Object.fromEntries(moved.map((one) => [one.old, one.text])),
            after: Object.fromEntries(moved.map((one) => [one.new, one.newText])),
          },
          ...paths.map(alone),
        ]);
        expect(all).toEqual({ status: 0, checks: together(each.map(({ checks }) => checks)) });

        // The version check reads the same change (pr-change.ts).
        const comparison = { base: "before-0", head: "after-0", cwd: ci.cwd, env: ci.env };
        expect(changeOf(comparison).changedFiles).toEqual(
          expect.arrayContaining(
            // Git quotes the other names there, so they are left out.
            paths
              .filter((path) => /^[\w/. -]+$/.test(path))
              .map((path) => path.replace(/^apps\/api\//, "")),
          ),
        );
      }),
      { ...runs(8), examples: [["true", [documented]]] },
    );
  });

  it("is the same whatever letters a file's name holds (#982)", () => {
    const letters = ["é", "日", '"', "\\", "\n", "\t", " ", "'", "$", "*", "-", "|", "x"];
    const name = fc
      .array(fc.constantFrom(...letters), { minLength: 1, maxLength: 4 })
      .map((some) => some.join(""));
    const file = fc.tuple(fc.constantFrom(...FOLDERS), name);
    fc.assert(
      fc.property(fc.array(file, { minLength: 1, maxLength: 12 }), (files) => {
        const named = (pick: (name: string) => string) =>
          ci.select(files.map(([place, name]) => alone(place.replace("*", () => pick(name)))));
        expect(named((name) => name)).toEqual(named(() => "plain"));
      }),
      { ...runs(7), examples: [[[["apps/api/src/db/search/*.ts", "é"]]]] },
    );
  });
});
