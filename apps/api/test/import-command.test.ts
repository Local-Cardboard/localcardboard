import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasRealPostgres, openTestDatabase } from "./db";

const connectForImport = vi.hoisted(() => vi.fn(() => ({})));
vi.mock("@/db/import-client", () => ({ connectForImport }));
const publishImports = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock("@/db/publish-search", () => ({ publishImports }));

const { NIGHTLY_FLAGS, FORCE_FLAG, runImportCommand } = await import("@/imports/command");

let printed: string[];
let exitCode: number | undefined;
const argv = process.argv;

beforeEach(() => {
  printed = [];
  exitCode = undefined;
  connectForImport.mockClear();
  publishImports.mockReset();
  vi.spyOn(console, "log").mockImplementation((line: string) => void printed.push(line));
  vi.spyOn(console, "warn").mockImplementation((line: string) => void printed.push(`warn ${line}`));
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    printed.push(`error ${line}`);
  });
  vi.spyOn(process, "exit").mockImplementation((code) => {
    exitCode = Number(code);
    return undefined as never;
  });
});

afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
});

// Runs the command as `npm run <script> -- <args>` would.
function withArgs(...args: string[]) {
  process.argv = [argv[0]!, "import.ts", ...args];
}

const share = { what: "function tags", wouldGo: 2, outOf: 25 };
const succeeded = (counts = {}) => ({
  status: "succeeded" as const,
  counts: { peakMemoryMb: 1, ...counts },
});
const failed = (error: string) => ({ status: "failed" as const, error, counts: {} });
const peakMemory = expect.stringMatching(/^ {2}peak memory \d+ MB$/);

describe("a file loaded by hand (the shop file)", () => {
  const fileSteps = (paths: string[]) => ({
    defaultFile: "data/shops.json",
    run: async (_db: unknown, path: string) => {
      paths.push(path);
      return succeeded();
    },
    print: () => console.log("loaded"),
  });

  it("loads the file given, or its default file without one", async () => {
    const paths: string[] = [];
    withArgs();
    await runImportCommand("import:shops", fileSteps(paths));
    withArgs("test/shops.json");
    await runImportCommand("import:shops", fileSteps(paths));
    expect(paths).toEqual(["data/shops.json", "test/shops.json"]);
    expect(connectForImport).toHaveBeenCalledTimes(2);
    expect(publishImports).toHaveBeenCalledTimes(2);
    expect(exitCode).toBeUndefined();
  });

  it.each(["--force", "--allow-missing", "--check"])(
    "refuses %s, which it doesn't take, in one line, before connecting",
    async (flag) => {
      const paths: string[] = [];
      withArgs(flag);
      await runImportCommand("import:shops", fileSteps(paths));
      expect(printed).toEqual([
        expect.stringMatching(`^error import:shops: Unknown option '${flag}'`),
      ]);
      expect(exitCode).toBe(1);
      expect(paths).toEqual([]);
      expect(connectForImport).not.toHaveBeenCalled();
    },
  );
});

describe("a shop's file loaded by hand (a stock arrival)", () => {
  const shopFileSteps = (files: unknown[]) => ({
    runForShop: async (_db: unknown, file: unknown) => {
      files.push(file);
      return succeeded();
    },
    print: () => console.log("loaded"),
  });

  it("hands its run the slug, the file and whether --force was given", async () => {
    const files: unknown[] = [];
    withArgs("test-downtown", "stock.json");
    await runImportCommand("import:stock", shopFileSteps(files));
    withArgs("test-downtown", "stock.json", "--force");
    await runImportCommand("import:stock", shopFileSteps(files));
    expect(files).toEqual([
      { shop: "test-downtown", path: "stock.json", force: false },
      { shop: "test-downtown", path: "stock.json", force: true },
    ]);
    expect(connectForImport).toHaveBeenCalledTimes(2);
    expect(publishImports).toHaveBeenCalledTimes(2);
    expect(exitCode).toBeUndefined();
  });

  it.each([
    ["no slug and no file", [], "takes a shop's slug and one file, not: nothing"],
    [
      "a slug and no file",
      ["test-downtown"],
      "takes a shop's slug and one file, not: test-downtown",
    ],
    [
      "two files",
      ["test-downtown", "a.json", "b.json"],
      "takes a shop's slug and one file, not: test-downtown a.json b.json",
    ],
    [
      "--allow-missing",
      ["test-downtown", "a.json", "--allow-missing"],
      "Unknown option '--allow-missing'",
    ],
    ["--check", ["test-downtown", "a.json", "--check"], "Unknown option '--check'"],
  ])("refuses %s in one line, before connecting", async (_, args, error) => {
    const files: unknown[] = [];
    withArgs(...args);
    await runImportCommand("import:stock", shopFileSteps(files));
    expect(printed).toEqual([expect.stringMatching(`^error import:stock: ${error}`)]);
    expect(exitCode).toBe(1);
    expect(files).toEqual([]);
    expect(connectForImport).not.toHaveBeenCalled();
  });
});

describe("an import that finds what to read in the database (the set symbols)", () => {
  const storedSteps = (runs: unknown[]) => ({
    runFromStored: async (_db: unknown, flags: unknown) => {
      runs.push(flags);
      return succeeded();
    },
    print: () => console.log("loaded"),
  });

  it("hands its run --force, and refuses --check before connecting", async () => {
    const runs: unknown[] = [];
    withArgs("--force");
    await runImportCommand("import:set-symbols", storedSteps(runs));
    expect(runs).toEqual([{ force: true }]);
    connectForImport.mockClear();
    withArgs("--check");
    await runImportCommand("import:set-symbols", storedSteps(runs));
    expect(printed.at(-1)).toMatch(/^error import:set-symbols: Unknown option '--check'/);
    expect(exitCode).toBe(1);
    expect(runs).toHaveLength(1);
    expect(connectForImport).not.toHaveBeenCalled();
  });
});

describe("a nightly import's outcome", () => {
  const nightly = (
    runs: unknown,
    print = (outcome: unknown, name?: string) => {
      console.log(`${name ?? "run"} ${(outcome as { status: string }).status}`);
    },
  ) => ({
    check: async () => console.log("checked"),
    run: async () => runs as ReturnType<typeof succeeded>,
    print,
  });

  it("prints a run, then each share its brake let through, then the job's peak memory", async () => {
    withArgs("--allow-missing");
    await runImportCommand("import:tags", nightly(succeeded({ brakeOverridden: [share] })));
    expect(printed).toEqual([
      "run succeeded",
      "warn   warning: --allow-missing let 2 of 25 function tags (8.0%) go",
      peakMemory,
    ]);
    expect(exitCode).toBeUndefined();
  });

  it("prints a run that failed as the command's one line, and exits 1", async () => {
    withArgs();
    await runImportCommand("import:prices", nightly(failed("the price file is late")));
    expect(printed).toEqual(["error import:prices: the price file is late"]);
    expect(publishImports).not.toHaveBeenCalled();
    expect(exitCode).toBe(1);
    expect(connectForImport).toHaveBeenCalledOnce();
  });

  it("of several runs, prints each, a failed one by name, then peak memory, then exits 1 naming the failed", async () => {
    withArgs();
    await runImportCommand(
      "import:tags",
      nightly([
        { name: "function tags", outcome: failed("more than 10 odd records") },
        { name: "art tags", outcome: succeeded({ brakeOverridden: [share] }) },
      ]),
    );
    expect(publishImports).toHaveBeenCalledOnce();
    expect(printed).toEqual([
      "error import:tags: function tags failed: more than 10 odd records",
      "art tags succeeded",
      "warn   warning: --allow-missing let 2 of 25 function tags (8.0%) go",
      peakMemory,
      "error import:tags: function tags failed; see above",
    ]);
    expect(exitCode).toBe(1);
  });

  it.each(["scryfall", "tags", "prices"])(
    "reports publication after a %s replay",
    async (source) => {
      withArgs();
      publishImports.mockResolvedValue({ status: "published", revision: "2" });
      await runImportCommand(`import:${source}`, nightly({ ...succeeded(), status: "unchanged" }));
      expect(printed).toEqual([
        "run unchanged",
        peakMemory,
        'searchd:publish: {"status":"published","revision":"2"}',
      ]);
      expect(exitCode).toBeUndefined();
    },
  );

  it("keeps the database result when publication fails", async () => {
    withArgs();
    const previous = process.exitCode;
    try {
      publishImports.mockRejectedValue(new Error("reload refused"));
      await runImportCommand("import:prices", nightly(succeeded()));
      expect(printed).toEqual([
        "run succeeded",
        peakMemory,
        "error import:prices: database changes committed. Search publication failed: reload refused",
      ]);
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = previous;
    }
  });

  it("with --check, runs the check alone, connecting to no database", async () => {
    withArgs("--check");
    await runImportCommand("import:prices", nightly(succeeded()));
    expect(printed).toEqual(["checked"]);
    expect(publishImports).not.toHaveBeenCalled();
    expect(connectForImport).not.toHaveBeenCalled();
  });
});

// Each src/imports/<name>.ts opens with a comment saying what it loads, when it runs, and
// each flag with when a person uses it.
describe("each import's usage comment", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  const flagsOf = (options: object) => Object.keys(options).map((flag) => `--${flag}`);
  const flags = flagsOf(NIGHTLY_FLAGS);
  // The shop file has no date, so import:shops takes no flags. A shop's stock file has one.
  const takes: Record<string, string[]> = {
    "import:shops": [],
    "import:set-symbols": flagsOf(FORCE_FLAG),
    "import:stock": flagsOf(FORCE_FLAG),
  };
  const imports = Object.keys(scripts).filter((script) => script.startsWith("import:"));

  it.each(imports)("%s opens with one that names its script and the flags it takes", (script) => {
    const path = `src/imports/${script.slice("import:".length)}.ts`;
    expect(scripts[script]).toContain(path);
    const lines = readFileSync(path, "utf8").split("\n");
    const usage = lines
      .slice(
        0,
        lines.findIndex((line) => !line.startsWith("//")),
      )
      .join("\n");
    expect(usage, `${path} opens with a usage comment`).toContain(`npm run ${script}`);
    // A nightly import takes every flag. Its comment names each flag it takes, and no other.
    const taken = takes[script] ?? flags;
    for (const flag of flags) {
      if (taken.includes(flag)) {
        expect(usage, `${path} names ${flag}`).toMatch(new RegExp(`${script} -- .*${flag}`));
      } else {
        expect(usage, `${path} names ${flag}, which it doesn't take`).not.toContain(flag);
      }
    }
  });
});

// On Postgres every file in a worker shares one loaded test/db.ts. Were it
// first loaded under this file's mock of @/db/client, each later file's database would
// have no withSession (LCB-299). PGlite loads it afresh for each file.
it.runIf(hasRealPostgres)(
  "leaves the worker's test database helper on the real client",
  async () => {
    const database = await openTestDatabase();
    try {
      expect(database.db.withSession).toBeTypeOf("function");
    } finally {
      await database.close();
    }
  },
);
