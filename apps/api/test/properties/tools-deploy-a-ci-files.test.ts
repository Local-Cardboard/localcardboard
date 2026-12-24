import { execFileSync } from "node:child_process";
import { dirname, join, normalize } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runs } from "./runs";
import { readRoot, selector, trackedFiles } from "./tools-deploy-a-selector";

// Which files CI checks with the search daemon, and which it takes for documents alone.

const tracked = trackedFiles();
let ci: ReturnType<typeof selector>;
beforeAll(() => {
  ci = selector();
});
afterAll(() => ci.remove());

describe("the files the search daemon's tests load", { timeout: 60_000 }, () => {
  /** The repository's own file an import names, if it names one. */
  function imported(from: string, name: string) {
    if (!/^(@|\.\.?)\//.test(name)) return undefined;
    const path = name.startsWith("@/")
      ? `apps/api/src/${name.slice(2)}`
      : normalize(join(dirname(from), name));
    return ["", ".ts", ".tsx", "/index.ts"].map((end) => path + end).find(isTracked);
  }
  const isTracked = (path: string) => tracked.includes(path);
  const FIXTURES = "apps/api/test/fixtures/";

  /** Every file that running these ones loads, with the commands they start. Types load nothing. */
  function loadedBy(files: string[]) {
    const loaded = new Set(files);
    for (const file of loaded) {
      if (!file.endsWith(".ts")) continue;
      const text = readRoot(file);
      const names = [
        ...text.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^;"]*?\bfrom\s+)?"([^"]+)"/gm),
        ...text.matchAll(/\bimport\(\s*"([^"]+)"\s*\)/g),
      ];
      for (const [, name] of names) {
        const found = imported(file, name!);
        if (found) loaded.add(found);
      }
      for (const [, command] of text.matchAll(/"(?:apps\/api\/)?(src\/[^"]+\.ts)"/g)) {
        if (isTracked(`apps/api/${command}`)) loaded.add(`apps/api/${command}`);
      }
    }
    return [...loaded];
  }

  /** The fixture files behind what these files take from a module of fixtures. */
  function fixturesFrom(module: string, files: string[]) {
    const text = readRoot(module)
      .replace(/ from "[^"]+"/g, "")
      .replaceAll("${dir}", "test/fixtures/scryfall");
    const start = /^(?:export )?(?:const|let|(?:async )?function) (\w+)/;
    const parts = text.split(/^(?=(?:export )?(?:const|let|(?:async )?function) \w)/m);
    const named = new Map(parts.map((part) => [start.exec(part)?.[1] ?? "", part]));
    const from = module.replace(/^.*\/(.+)\.ts$/, '"./$1"');
    const taken = files
      .flatMap((file) => [...readRoot(file).matchAll(/^import \{([^}]*)\} from ("[^"]+");/gm)])
      .filter(([, , name]) => name === from)
      .flatMap(([, names]) => names!.match(/\w+/g) ?? []);
    const used = new Set(taken);
    for (const name of used) {
      for (const word of named.get(name)?.match(/\w+/g) ?? []) if (named.has(word)) used.add(word);
    }
    const paths = [...used].flatMap((name) =>
      [...(named.get(name) ?? "").matchAll(/["`](test\/fixtures\/[^"`]+)["`]/g)].map(
        ([, path]) => `apps/api/${path!.replace(/\$\{.*$/, "")}`,
      ),
    );
    // Every set file is read too, but only for its sets' IDs.
    const folders = paths.filter((path) => path.endsWith("/") && path !== FIXTURES);
    return tracked.filter(
      (file) => paths.includes(file) || folders.some((folder) => file.startsWith(folder)),
    );
  }

  // These hold no search code, and a change to one alone skips the daemon's checks today.
  // The nightly run still makes them.
  const LEFT_OUT = [
    ...["apps/api/package.json", "apps/api/src/lib/crawler.ts", "apps/api/src/lib/schedule.ts"],
    ...["error-message", "gzip-lines", "odd-records", "safety-brake", "version"].map(
      (name) => `apps/api/src/lib/${name}.ts`,
    ),
    ...["index", "scryfall-pace", "scryfall-refusal", "scryfall-transport"].map(
      (name) => `apps/api/src/lib/http-client/${name}.ts`,
    ),
    ...["apps/api/src/lib/mtgjson/csv.ts", "apps/api/src/lib/mtgjson/files.ts"],
    ...["fixtures", "mtgjson-fixtures", "tag-fixtures", "test-database"].map(
      (name) => `apps/api/test/${name}.ts`,
    ),
    // The daemon's tests replace these lists with their own.
    ...["sets", "symbology"].map((name) => `${FIXTURES}scryfall/${name}.json`),
  ];

  it("each start the daemon's checks when they alone change (LCB-319, LCB-335, #998, #1149)", () => {
    const loaded = loadedBy(
      ["coverage", "daemon", "publication"].map((name) => `apps/api/test/search-${name}.test.ts`),
    );
    const tests = loaded.filter((file) => /^apps\/api\/test\/[^/]+$/.test(file));
    const modelled = readRoot(".agents/skills/verify-search-fallback/code-facts.tsv")
      .split("\n")
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => line.split("\t")[1]!);
    const files = new Set([
      ...[...loaded, ...modelled],
      ...fixturesFrom("apps/api/test/search-fixtures.ts", tests),
      ...fixturesFrom("apps/api/test/scryfall-fixtures.ts", tests),
    ]);
    // Files that each fix added, so that a walk that stops short can't pass.
    const fixed = [
      ...["apps/api/src/app/api/daemon-failure.ts", "apps/api/data/land-lists.json"],
      ...["apps/api/src/lib/parse.ts", "apps/api/src/lib/scryfall/api.ts"],
      ...["apps/api/src/db/import-run.ts", "apps/api/src/imports/command.ts"],
      ...["cards", "sets"].map((name) => `${FIXTURES}suggest-${name}.jsonl`),
      `${FIXTURES}scryfall/catalogs/land-types.json`,
    ];
    expect(fixed.filter((file) => !files.has(file))).toEqual([]);
    const checked = [...files].filter((file) => !LEFT_OUT.includes(file));
    const chosen = ci.selectNew(checked);
    expect(checked.filter((_, k) => !chosen[k]!.checks.includes("rust"))).toEqual([]);
  });
});

describe("the documents CI skips", { timeout: 60_000 }, () => {
  // The updater's own function, with the list it hashes printed instead.
  const inputs = /^backend_inputs\(\) \{\n[\s\S]*?^\}$/m.exec(readRoot("deploy/dev/sync.sh"))![0];
  const script = `set -euo pipefail
    git() { if [[ $1 == hash-object ]]; then cat; else command git "$@"; fi; }
    ${inputs}
    backend_inputs . "$1"`;

  /** Whether the dev updater deploys a change to each of a commit's files. */
  function deployed(branch: string, paths: string[]) {
    const listed = execFileSync("bash", ["-c", script, "inputs", branch], {
      ...{ cwd: ci.cwd, env: ci.env, encoding: "utf8", stdio: "pipe" },
    });
    const kept = new Set(listed.split("\0").map((entry) => entry.slice(entry.indexOf("\t") + 1)));
    return paths.map((path) => kept.has(path));
  }
  // The updater skips the website's files too, which CI checks.
  const outsideWeb = (path: string) => !path.startsWith("apps/web/");

  it("are the ones the dev updater skips, of all tracked files (#470, #1166)", () => {
    const paths = tracked.filter(outsideWeb);
    ci.save({ tracked: Object.fromEntries(paths.map((path) => [path, ""])) });
    const deploys = deployed("tracked", paths);
    const documents = ci.documents(paths);
    expect(paths.filter((_, k) => documents[k] === deploys[k])).toEqual([]);
    expect(paths.filter((_, k) => documents[k])).toEqual(
      expect.arrayContaining([
        ...["AGENTS.md", "docs/architecture.md", "docs/agents/git.md"],
        ...["linear/SKILL.md", "linear/agents/openai.yaml"].map((file) => `.agents/skills/${file}`),
      ]),
    );
  });

  it("are the ones the dev updater skips, whatever a file is called (#1166)", () => {
    const stem = fc.oneof(
      { arbitrary: fc.stringMatching(/^[a-z0-9-]{1,6}$/), weight: 3 },
      fc.stringMatching(/^[A-Za-z0-9_-]{1,6}$/),
      fc.constantFrom("a b", "a\nb", "é", "a.b", "a+b", ".a", "A", "ﬁ"),
    );
    const pattern = fc.constantFrom(
      ...["README.md", "AGENTS.md", "deploy/dev/README.md", "docs/architecture.md"],
      ...["docs/agents/*.md", "docs/research/*.md", "docs/api/*.md", "docs/*.md"],
      ...[".agents/skills/*/SKILL.md", ".agents/skills/*/agents/openai.yaml"],
      ".agents/skills/verify-localcardboard/features/*.md",
      ".agents/skills/verify-search-fallback/*.md",
    );
    const change = fc.constantFrom<(path: string) => string>(
      ...Array.from({ length: 6 }, () => (path: string) => path),
      ...[
        (path: string) => path.toUpperCase(),
        (path: string) => path.replace(/\w+$/, "ts"),
        (path: string) => `${path}\n`,
        (path: string) => `${path}\nx.ts`,
        (path: string) => `x.ts\n${path}`,
        (path: string) => `${path}x`,
        (path: string) => `more/${path}`,
        (path: string) => path.replace(/([^/]+)$/, "deeper/$1"),
      ],
    );
    const file = fc.record({
      path: fc
        .tuple(pattern, stem, change)
        .map(([pattern, name, change]) => change(pattern.replace("*", name))),
      mode: fc.constantFrom("100644", "100644", "100644", "100755", "120000"),
    });
    const files = fc
      .uniqueArray(file, { minLength: 10, maxLength: 25, selector: ({ path }) => path })
      // One path can't be a file and a folder.
      .map((all) => all.filter(({ path }) => !all.some((one) => one.path.startsWith(`${path}/`))));
    fc.assert(
      fc.property(files, (files) => {
        const paths = files.map(({ path }) => path);
        ci.save({
          named: Object.fromEntries(files.map(({ path, mode }) => [path, { mode, text: "x" }])),
        });
        const chosen = ci.selectNew(paths);
        // CI sees no modes. A link or a script is never a document to the updater.
        expect(deployed("named", paths)).toEqual(
          files.map(({ mode }, k) => mode !== "100644" || !chosen[k]!.checks.includes("docs_only")),
        );
      }),
      runs(8),
    );
  });

  it("are none that a test opens (#470)", () => {
    const opened = tracked
      .filter((file) => /^apps\/(?:api|web)\/test\/[^/]+\.tsx?$/.test(file))
      .flatMap((file) =>
        [...readRoot(file).matchAll(/"((?:\.\.\/)+[^"\n]+)"/g)].flatMap(([, path]) => [
          // From the app's folder, where the tests run, and from the test's own.
          normalize(join(file.split("/test/")[0]!, path!)),
          normalize(join(dirname(file), path!)),
        ]),
      )
      .filter((path, k, all) => tracked.includes(path) && all.indexOf(path) === k);
    expect(opened).toContain("docs/api/README.md");
    const documents = ci.documents(opened);
    expect(opened.filter((_, k) => documents[k])).toEqual([]);
  });
});
