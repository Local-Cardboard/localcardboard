import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { worktreeRoot } from "./git-fixture";
import { type Finding, lintSeeds, ON_TRIAL, resolvedConfig, type Rules, type Seed } from "./lint";
import { CANDIDATE_FIXTURES, FIXTURES, IMPORT_BANS } from "./lint-fixtures";

type Planned = Seed & { what: string; expected: string[]; quotes?: string[] };
type Ban = { name?: string; importNames?: string[]; object?: string; property?: string };
type Boundary = {
  allowed?: string[];
  under?: string[];
  symbols?: string[];
  properties?: { object: string; property: string }[];
  message: string;
};

const root = worktreeRoot(join(import.meta.dirname, ".."));
const config = resolvedConfig(root);
const ruleSets: Rules[] = [
  config.rules,
  ...config.overrides.map((override) => override.rules ?? {}),
];

// The rules a config turns on anywhere.
function rulesOn(sets: Rules[]): string[] {
  const on = sets.flatMap((rules) =>
    Object.entries(rules)
      .filter(([, setting]) => !["off", "allow"].includes([setting].flat()[0] as string))
      .map(([rule]) => rule),
  );
  return [...new Set(on)];
}

// A rule's options wherever the config turns it on.
function optionsOf<Option>(rule: string): Option[] {
  return ruleSets.flatMap((rules) => {
    const setting = rules[rule];
    return Array.isArray(setting) ? (setting.slice(1) as Option[]) : [];
  });
}

function plan(): Planned[] {
  const planned: Planned[] = [];
  for (const { rule, path, bad, reports, clean, allowedAt = [] } of FIXTURES) {
    planned.push({ path, code: bad, what: `${rule} in ${path}`, expected: reports ?? [rule] });
    if (clean !== undefined) {
      planned.push({
        path,
        code: clean,
        what: `the clean form for ${rule} in ${path}`,
        expected: [],
      });
    }
    for (const allowed of allowedAt) {
      planned.push({
        path: allowed,
        code: bad,
        what: `${rule} left alone in ${allowed}`,
        expected: [],
      });
    }
  }
  for (const { path, banned, allowed = [] } of IMPORT_BANS) {
    const lines = Object.values(banned).map((line, index) => line.replaceAll("$", `seed${index}`));
    if (lines.length > 0) {
      const kept = lines.map((_, index) => `seed${index}`).join(", ");
      planned.push({
        path,
        code: `${lines.join("\n")}\nexport const kept = [${kept}];\n`,
        what: `no-restricted-imports in ${path}`,
        expected: lines.map(() => "no-restricted-imports"),
        quotes: lines.map((line) => `'${/from "(.+)"/.exec(line)?.[1] ?? ""}'`),
      });
    }
    for (const code of allowed) {
      planned.push({ path, code: `${code}\n`, what: `an allowed import in ${path}`, expected: [] });
    }
  }
  return planned;
}

// A seed named for no real file gets a name of its own, so the seeds are linted together.
const ownName = (seed: Seed, index: number) =>
  seed.path.replace(/(^|\/)seed(?=[./-])/, `$1seed${index}`);
const planned = plan().map((seed, index) => ({ ...seed, path: ownName(seed, index) }));
const candidates = CANDIDATE_FIXTURES.flatMap(({ rule, path, bad, clean }) => [
  { rule, path, code: bad, expected: [rule] },
  ...(clean === undefined ? [] : [{ rule, path, code: clean, expected: [] }]),
]).map((seed, index) => ({ ...seed, path: ownName(seed, index) }));
let findings: Finding[][] = [];
let onTrial: Finding[][] = [];
let unasked: Finding[][] = [];

beforeAll(async () => {
  [findings, onTrial, unasked] = await Promise.all([
    lintSeeds(root, planned),
    lintSeeds(root, candidates, ON_TRIAL),
    lintSeeds(root, candidates),
  ]);
});

describe("oxlint.config.ts", () => {
  it("reports each seeded violation, and nothing for a clean form or an excepted file", () => {
    const wrong = planned.flatMap(({ what, expected, quotes = [] }, index) => {
      const found = findings[index] ?? [];
      const rules = found.map((finding) => finding.rule).sort();
      const unquoted = quotes.filter(
        (quote) => !found.some(({ message }) => message.includes(quote)),
      );
      if (rules.join() === [...expected].sort().join() && unquoted.length === 0) return [];
      return [
        {
          what,
          expected,
          found: found.map(({ rule, message }) => `${rule}: ${message}`),
          unquoted,
        },
      ];
    });
    expect(wrong).toEqual([]);
  });

  it("has a seed for every rule it turns on", () => {
    const seeded = new Set([...FIXTURES.map((fixture) => fixture.rule), "no-restricted-imports"]);
    expect(rulesOn(ruleSets).filter((rule) => !seeded.has(rule))).toEqual([]);
  });

  it("reports each rule on trial only when asked, and has a seed for each", () => {
    const found = (runs: Finding[][]) =>
      candidates.map(({ rule }, index) => [
        rule,
        (runs[index] ?? []).map((finding) => finding.rule),
      ]);
    expect(found(onTrial)).toEqual(candidates.map(({ rule, expected }) => [rule, expected]));
    expect(found(unasked)).toEqual(candidates.map(({ rule }) => [rule, []]));

    const trial = resolvedConfig(root, ON_TRIAL);
    const blocking = new Set(rulesOn(ruleSets));
    const tried = rulesOn([
      trial.rules,
      ...trial.overrides.map((override) => override.rules ?? {}),
    ]);
    expect(tried.filter((rule) => !blocking.has(rule)).sort()).toEqual(
      [...new Set(candidates.map(({ rule }) => rule))].sort(),
    );
  });

  it("has a seed for every import, global, property, table and column it bans", () => {
    const importBans = optionsOf<{ paths: Ban[]; patterns: { group: string[] }[] }>(
      "no-restricted-imports",
    ).flatMap(({ paths, patterns }) => [
      ...paths.flatMap(({ name = "", importNames }) =>
        importNames ? importNames.map((part) => `${name}#${part}`) : [name],
      ),
      ...patterns.flatMap(({ group }) => group),
    ]);
    const seededImports = new Set(IMPORT_BANS.flatMap(({ banned }) => Object.keys(banned)));
    expect([...new Set(importBans)].filter((ban) => !seededImports.has(ban))).toEqual([]);

    const boundaries = optionsOf<Boundary>("local/db-boundaries");
    const bans = [
      ...optionsOf<Ban>("local/restricted-globals").map(({ name }) => name),
      ...optionsOf<Ban>("no-restricted-properties").map((ban) => `${ban.object}.${ban.property}`),
      ...boundaries.flatMap(({ symbols = [], properties = [] }) => [
        ...symbols,
        ...properties.map(({ object, property }) => `${object}.${property}`),
      ]),
    ];
    const seeded = new Set(FIXTURES.map((fixture) => fixture.ban));
    expect([...new Set(bans)].filter((ban) => !seeded.has(ban))).toEqual([]);

    // A selector and a boundary's SQL pattern have no name to seed by: each one's message
    // is reported for some seed.
    const messages = [
      ...boundaries.map(({ message }) => message),
      ...optionsOf<{ message: string }>("local/restricted-syntax").map(({ message }) => message),
    ];
    const reported = new Set(findings.flat().map(({ message }) => message));
    expect([...new Set(messages)].filter((message) => !reported.has(message))).toEqual([]);
  });

  it("names only files and folders the repository has", () => {
    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
      .split("\0")
      .filter(Boolean);
    const globs = config.overrides.flatMap(({ files, excludeFiles = [] }) => [
      ...files,
      ...excludeFiles,
    ]);
    const unmatched = [...new Set(globs)].filter(
      (glob) => !tracked.some((file) => matchesGlob(file, glob)),
    );
    expect(unmatched).toEqual([]);

    const boundaries = optionsOf<Boundary>("local/db-boundaries");
    const folders = boundaries.flatMap(({ under = [] }) => under);
    expect(folders.filter((folder) => !tracked.some((file) => file.startsWith(folder)))).toEqual(
      [],
    );

    // A message sends its reader to a file: the config's messages and the local rules' own.
    const text = [
      JSON.stringify(config.rules),
      JSON.stringify(config.overrides),
      readFileSync(join(root, "tools/lint/oxlint-local-rules.mjs"), "utf8"),
    ].join("\n");
    const named = [
      ...boundaries.flatMap(({ allowed = [] }) => allowed),
      ...(text.match(/\b(?:apps|tools|docs|packages)\/[\w./-]+\.[a-z]+\b/g) ?? []),
    ];
    expect([...new Set(named)].filter((path) => !existsSync(join(root, path)))).toEqual([]);
  });
});
