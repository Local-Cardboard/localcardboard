// Laws the card route and the developer tools should keep and don't yet. Each test states the
// right behaviour, so it turns red when someone fixes it. Then drop its `.fails`.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { placeLines } from "@/tools/place-file";
import { checkNames } from "@/tools/suggest-eval";
import type { CardFound } from "@localcardboard/contracts";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { gitFixtureEnv } from "../git-fixture";
import { syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings } from "../search-fixtures";

describe("with a card database", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
  });
  beforeEach(() => resetScryfall(database));
  afterAll(async () => {
    await resetScryfall(database);
    await database.close();
  });

  // The website takes the picture of the printing it opened from its details, and the others'
  // from the list. The list looks at the first face alone.
  it.fails("shows the same picture for a printing in its details and in the list", async () => {
    const BOLT = "4457ed35-7c10-48c8-9776-456485fdf070";
    const { image_uris, ...rest } = JSON.parse(syntheticPrinting(1)) as { image_uris: unknown };
    const face = { object: "card_face", mana_cost: "", type_line: "Instant", oracle_text: "" };
    const card_faces = [
      { ...face, name: "Front" },
      { ...face, name: "Back", image_uris },
    ];
    await loadPrintings(database, [
      JSON.stringify({ ...rest, layout: "transform", name: "Front // Back", card_faces }),
    ]);
    const request = new Request(`http://localhost/api/cards/${BOLT}`);
    const { response } = await answerCard(database.db, request, { cardKey: BOLT });
    const { printing, printings } = (await response.json()) as CardFound;
    expect(printings[0]!.thumbnail).toBe(printing.images[0]?.urls.thumb ?? null);
  });

  // Search syntax has no escape, so a name with " in it needs ' around it.
  it.fails("finds a card by any name a suggestion list can hold", async () => {
    const name = 'Henzie "Toolbox" Torre';
    await loadPrintings(database, [syntheticPrinting(1, { name })]);
    const answer = { text: "henzie", group: "exact", mode: "name", name, confident: true } as const;
    expect(await checkNames(database.db, [answer])).toEqual([]);
  });
});

// Census places are never compared with each other, only with GeoNames' towns.
it.fails("offers one place for a name in a county, also when only the Census lists it", async () => {
  const place = (id: string, name: string, lat: string) =>
    Array.from(
      { length: 12 },
      (_, i) => ({ 0: "OK", 1: id, 3: name, 10: lat, 11: "-96" })[i] ?? "",
    );
  const { towns } = await placeLines({
    points: [],
    zips: [],
    states: [["US.OK", "Oklahoma"]],
    counties: [],
    censusPlaces: [
      place("4000001", "Oakhurst city", "36"),
      place("4000002", "Oakhurst CDP", "36.2"),
    ],
    censusZips: [],
    censusCounties: [
      ["OK", "40", "", "Tulsa County", "00001"],
      ["OK", "40", "", "Tulsa County", "00002"],
    ],
  });
  expect(towns).toBe(1);
});

// A test that ran out of time would pass as an expected failure.
describe("a check before code is released", { timeout: 60_000 }, () => {
  // The daemon is built and compared with SQL search only when a file on this list changes.
  it.fails("runs the search daemon's tests when a file that can change their result changes", () => {
    const workflow = readFileSync("../../.github/workflows/ci.yml", "utf8");
    const paths = /check_paths rust \\\n((?:.*\\\n)*.*)\n/.exec(workflow)![1]!;
    const listed = execFileSync("bash", ["-c", `printf '%s\\n' ${paths}`], { encoding: "utf8" })
      .trim()
      .split("\n");
    const loaded = new Set<string>();
    const load = (file: string) => {
      if (loaded.has(file)) return;
      loaded.add(file);
      const code = readFileSync(file, "utf8");
      const imports = /^(?:(?:import|export) (?!type\b)[^;"]*?from |import )"(@|\.\.?)\/([^"]+)"/gm;
      for (const [, base, path] of code.matchAll(imports)) {
        const from = join(base === "@" ? "src" : join(dirname(file), base!), path!);
        const found = [from, `${from}.ts`, join(from, "index.ts")].find(
          (one) => /\.\w+$/.test(one) && existsSync(one),
        );
        if (found?.endsWith(".ts")) load(found);
      }
    };
    for (const name of ["coverage", "daemon", "publication"]) load(`test/search-${name}.test.ts`);
    // These send requests, word problems, read shops' hours or start the tests, so they can't
    // change what an import keeps or what a search finds.
    const harmless =
      /\/(crawler|error-message|schedule|version|http-client\/.+|mtgjson\/files|git-fixture|test-database)\.ts$/;
    const missed = [...loaded]
      .map((file) => `apps/api/${file}`)
      .filter((file) => !harmless.test(file))
      .filter(
        (file) => !listed.some((one) => (one.endsWith("/") ? file.startsWith(one) : file === one)),
      );
    expect(missed).toEqual([]);
  });

  /** A committed checkout of these files, and ways to change it. */
  function repository(files: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "lcb-web-tools-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const checkout = join(dir, "checkout");
    const write = (path: string, text: string, mode = 0o644) => {
      mkdirSync(dirname(join(checkout, path)), { recursive: true });
      writeFileSync(join(checkout, path), text, { mode });
    };
    for (const [path, text] of Object.entries(files)) write(path, text);
    write(".gitignore", ".next/\nnode_modules/\n");
    const env: NodeJS.ProcessEnv = { ...gitFixtureEnv(), LCB_SEARCH_SOCKET: "" };
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: checkout, env, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main", "--template=");
    git("add", "-A");
    git("commit", "-qm", "start");
    git("remote", "add", "origin", checkout);
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    return { checkout, env, git, write };
  }

  // Next builds any route file it finds. The list of a build's files comes from Git, which leaves
  // out the ones nobody has added.
  describe.runIf(hasRealPostgres)("on a computer with a database", () => {
    it.fails("calls a build old when a new route in it has changed", () => {
      const { checkout, env, git, write } = repository({
        "src/tools/lcb-verify.sh": "",
        "src/app/page.tsx": "",
        "bun.lock": JSON.stringify({ workspaces: { "": {} } }),
        "package.json": JSON.stringify({
          scripts: { build: "mkdir -p .next && echo $$ > .next/BUILD_ID" },
        }),
      });
      cpSync("drizzle", join(checkout, "drizzle"), { recursive: true });
      git("add", "-A");
      git("commit", "-qm", "Add the migrations");
      const drift = (option: string) => {
        const args = ["--import", "tsx", "src/tools/dev-drift.ts", "--checkout", checkout, option];
        return spawnSync(process.execPath, args, { encoding: "utf8", env }).stdout;
      };
      write("src/app/api/new/route.ts", "export const GET = () => new Response('first');\n");
      drift("--fix");
      write("src/app/api/new/route.ts", "export const GET = () => new Response('second');\n");
      expect(drift("--no-fetch")).toContain(
        "Build: STALE. The build ID, commit or source changed.",
      );
    });
  });

  // Lint reads the design tokens in DESIGN.md (apps/web/scripts/ds-system.ts). With the regenerated
  // theme.css committed and DESIGN.md not, it passes here and fails in CI. The tools here are
  // stand-ins that always pass.
  it.fails("stops a push while the design tokens that lint reads are uncommitted", () => {
    const { checkout, env, git, write } = repository({
      "apps/web/DESIGN.md": "colors\n",
      "apps/web/app/theme.css": "",
      "apps/web/button.tsx": "",
      "apps/api/package.json": "{}",
    });
    mkdirSync(join(checkout, "apps/api/src/tools"), { recursive: true });
    copyFileSync("src/tools/pre-push.ts", join(checkout, "apps/api/src/tools/pre-push.ts"));
    for (const name of ["oxfmt", "oxlint", "bun", "knip", "next"])
      write(`node_modules/.bin/${name}`, "#!/bin/sh\n", 0o755);
    write("apps/web/button.tsx", 'export const color = "bg-new-role";\n');
    write("apps/web/app/theme.css", "--color-new-role: #fff;\n");
    git("add", "-A");
    git("commit", "-qm", "Use a new role");
    write("apps/web/DESIGN.md", "colors\nnew-role\n");
    const head = git("rev-parse", "HEAD");
    const { status, stderr } = spawnSync(
      process.execPath,
      ["apps/api/src/tools/pre-push.ts", "origin"],
      {
        cwd: checkout,
        env: { ...env, PATH: `${join(checkout, "node_modules/.bin")}:${process.env.PATH}` },
        encoding: "utf8",
        input: `refs/heads/main ${head} refs/heads/main ${"0".repeat(40)}\n`,
      },
    );
    const named = stderr.includes("apps/web/DESIGN.md");
    expect({ status, named }).toEqual({ status: 1, named: true });
  });
});
