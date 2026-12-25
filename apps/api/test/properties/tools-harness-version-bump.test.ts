// The check that a change to how we ask Scryfall or MTGJSON raises the API's version.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitFixtureEnv } from "../git-fixture";
import { checkRepoVersionBump, checkVersionBump } from "../version-bump";
import { runs } from "./runs";

const PHRASE = "no version bump: nothing Scryfall or MTGJSON can see changed";
const TOOLS_PHRASE = "no version bump: tools only";

const TOOLS_ONLY = ["src/lib/scryfall/search.ts", "src/lib/scryfall/saved-answers.ts"];
const WATCHED = [
  "src/lib/version.ts",
  "src/lib/scryfall/api.ts",
  "src/lib/mtgjson/files.ts",
  "src/lib/http-client/index.ts",
  "src/lib/http-client/scryfall-transport.ts",
  "src/imports/set-symbols.ts",
  "src/db/set-symbols.ts",
  "src/tools/scryfall-get.ts",
];
const UNWATCHED = [
  "src/lib/search/reader.ts",
  "src/lib/http-client/moxfield.ts",
  "src/lib/scryfall.ts",
  "test/lib/scryfall/search.ts",
  "docs/src/lib/version.ts",
];

const version = fc
  .tuple(fc.constantFrom(0, 1), fc.constantFrom(5, 9, 10), fc.constantFrom(2, 9, 10, 11))
  .map((parts) => parts.join("."));
const higher = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true }) > 0;

// A phrase in any capitals and broken over lines, or with a word left out.
const phrase = fc
  .record({
    text: fc.constantFrom(PHRASE, TOOLS_PHRASE),
    capitals: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
    gap: fc.constantFrom(" ", "\n", "  \n"),
    // Null half the time, so PHRASE is often whole; fc.option's default leaves it whole only 1 time in 6.
    dropped: fc.option(fc.nat(9), { freq: 2 }),
  })
  .map(({ text, capitals, gap, dropped }) => {
    const words = text.split(" ");
    const whole = dropped === null || dropped >= words.length;
    const written = words.filter((_, i) => whole || i !== dropped).join(gap);
    return {
      written: [...written].map((c, i) => (capitals[i % 5] ? c.toUpperCase() : c)).join(""),
      says: whole ? text : undefined,
    };
  });

describe("a change's version check", () => {
  // It refused "tools only" for files only agent tools run (LOC-164).
  it("asks for a higher version when a watched file changes, unless a phrase that fits every one says why not", () => {
    const kinds = new Map<string, number>();
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...TOOLS_ONLY, ...TOOLS_ONLY, ...WATCHED, ...UNWATCHED), {
          maxLength: 4,
        }),
        fc.tuple(version, version),
        fc.array(phrase, { maxLength: 2 }),
        (changedFiles, [baseVersion, headVersion], phrases) => {
          const exemptionText = phrases.map(({ written }) => written).join("\n\n");
          const check = (files: string[]) =>
            checkVersionBump({ changedFiles: files, baseVersion, headVersion, exemptionText });
          const files = changedFiles.filter((file) => !UNWATCHED.includes(file));
          const says = phrases.map((one) => one.says);
          const fits = files.every((file) => TOOLS_ONLY.includes(file))
            ? [PHRASE, TOOLS_PHRASE]
            : [PHRASE];
          const result = check(changedFiles);
          if (files.length === 0) expect(result).toEqual({ kind: "not-triggered" });
          else if (higher(headVersion, baseVersion)) {
            expect(result).toEqual({ kind: "bumped", from: baseVersion, to: headVersion });
          } else if (says.some((one) => one && fits.includes(one))) {
            expect(result.kind).toBe("exempt");
          } else {
            expect(result).toEqual({
              kind: "missing-bump",
              files,
              version: headVersion,
              exemptions: fits,
            });
            // Changing one more file never excuses the change.
            for (const more of [...WATCHED, ...UNWATCHED]) {
              expect(check([...changedFiles, more]).kind, more).toBe("missing-bump");
            }
          }
          kinds.set(result.kind, (kinds.get(result.kind) ?? 0) + 1);
        },
      ),
      {
        ...runs(300),
        examples: [
          [[TOOLS_ONLY[0]!], ["0.5.2", "0.5.2"], [{ written: TOOLS_PHRASE, says: TOOLS_PHRASE }]],
          [[WATCHED[1]!], ["0.9.10", "0.10.2"], []],
        ],
      },
    );
    for (const kind of ["not-triggered", "bumped", "exempt", "missing-bump"]) {
      expect(kinds.get(kind), kind).toBeGreaterThan(5);
    }
  });

  // A change to the pace, a refusal, the transport or a Scryfall tool passed unseen (#1075).
  it("watches every file that uses the shared client or holds an address of theirs", () => {
    const code = (path: string) =>
      readFileSync(path, "utf8")
        .replace(/^\s*(\/\/|\/?\*).*$/gm, "")
        .replace(/ \/\/ .*$/gm, "");
    const asks = readdirSync("src", { recursive: true, encoding: "utf8" })
      .map((path) => `src/${path}`)
      .filter((path) => /\.(ts|tsx|mjs|txt)$/.test(path))
      .filter(
        (path) =>
          /from "(@\/lib\/http-client|\.\/http-client|@\/lib\/http-client\/scryfall-)/.test(
            code(path),
          ) || /(scryfall\[?\.\]?(com|io)|mtgjson\.com)/.test(code(path)),
      );
    // Files that ask someone else, or only read an address they were given.
    const elsewhere = new Set([
      "src/lib/deck/command.ts",
      "src/lib/deck/deck-endpoint.ts",
      "src/lib/moxfield/deck.ts",
      "src/lib/moxfield/gate.ts",
      "src/lib/http-client/moxfield.ts",
      "src/tools/places-index.ts",
      "src/tools/suggest-bench.ts",
      "src/db/shown-printings.ts",
      "src/db/search/printing-nicknames.ts",
    ]);
    const watched = asks.filter((path) => !elsewhere.has(path));
    expect(watched).toEqual(
      expect.arrayContaining(["src/lib/http-client/scryfall-pace.ts", "src/lib/scryfall/api.ts"]),
    );
    const unseen = watched.filter(
      (path) =>
        checkVersionBump({
          changedFiles: [path],
          baseVersion: "0.5.2",
          headVersion: "0.5.2",
          exemptionText: "",
        }).kind !== "missing-bump",
    );
    expect(unseen).toEqual([]);
  });
});

describe("a branch's version check", () => {
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "lcb-version-law-"));
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const env = gitFixtureEnv();
  let repos = 0;

  const side = fc.record({
    nested: fc.boolean(),
    api: version,
    // The root's own package.json, which holds another version once the API has moved.
    root: version,
  });

  // It read the root's package.json for uncommitted changes after the API moved into
  // apps/api (#1109).
  it("compares the API's own version on both sides, wherever each side keeps the API and however far the change got", () => {
    // Git writes the second name in quotes unless it is asked not to.
    const watched = fc.constantFrom("src/lib/http-client/index.ts", 'src/lib/scryfall/é "x"\n.ts');
    fc.assert(
      fc.property(
        side,
        side,
        watched,
        fc.boolean(),
        fc.constantFrom("committed", "staged", "unstaged"),
        (base, head, file, edited, state) => {
          const cwd = join(folder, String(repos++));
          mkdirSync(cwd);
          const git = (...args: string[]) => execFileSync("git", args, { cwd, env });
          const write = ({ nested, api, root }: typeof base, text: string) => {
            for (const path of ["apps", "src", "package.json"]) {
              rmSync(join(cwd, path), { recursive: true, force: true });
            }
            const files: [string, string][] = [
              ...(nested ? [["package.json", root] as [string, string]] : []),
              [nested ? "apps/api/package.json" : "package.json", api],
            ];
            for (const [path, value] of files) {
              mkdirSync(dirname(join(cwd, path)), { recursive: true });
              writeFileSync(join(cwd, path), JSON.stringify({ version: value }));
            }
            const source = join(cwd, nested ? "apps/api" : "", file);
            mkdirSync(dirname(source), { recursive: true });
            writeFileSync(source, text);
          };
          git("init", "-q", "--template=");
          write(base, "asks");
          git("add", "-A");
          git("commit", "-qm", "Base");
          write(head, edited ? "asks twice" : "asks");
          if (state !== "unstaged") git("add", "-A");
          if (state === "committed") git("commit", "-q", "--allow-empty", "-m", "Head");
          const comparison =
            state === "committed" ? { base: "HEAD^", head: "HEAD" } : { base: "HEAD" };
          const result = checkRepoVersionBump({ ...comparison, cwd, env });
          const raised = higher(head.api, base.api);
          // A moved file counts as changed.
          if (!edited && base.nested === head.nested) {
            expect(result).toEqual({ kind: "not-triggered" });
          } else if (raised) {
            expect(result).toEqual({ kind: "bumped", from: base.api, to: head.api });
          } else {
            expect(result).toMatchObject({ kind: "missing-bump", version: head.api });
          }
        },
      ),
      {
        ...runs(8),
        examples: [
          [
            { nested: true, api: "0.5.2", root: "1.9.9" },
            { nested: true, api: "0.5.9", root: "0.5.2" },
            "src/lib/http-client/index.ts",
            true,
            "unstaged",
          ],
        ],
      },
    );
  }, 120_000);
});
