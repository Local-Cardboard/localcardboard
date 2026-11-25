import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  appendFile,
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import {
  clearDisplayOption,
  displayOptionsOf,
  setDisplayOption,
  type DisplayOptions,
} from "@/lib/search/display-options";
import { readAnyLength, readSyntax, unclosedOf } from "@/lib/search/reader";
import { writeSearch } from "@/lib/search/writer";
import {
  CHECKED_DISPLAY_OPTION_KEYS,
  CLEARS,
  optionsBesides,
  outline,
  PIECES,
  sameOptionsBesides,
  samePart,
  sameWithout,
  SETS,
  unitCountFor,
  visitUnit,
  without,
} from "@/tools/prove-search-text.js";

const proveIn = (checkout: string, ...args: string[]) => {
  const tool = join(checkout, "src/tools/prove-search-text.mjs");
  const ran = spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
  return { code: ran.status, out: ran.stdout, err: ran.stderr };
};
const prove = (...args: string[]) => proveIn(".", ...args);

async function inTemporaryDirectory(body: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "lcb-search-record-"));
  try {
    await body(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

it.each([
  [["--text", " -a"], " -a"],
  [["--text= -a"], " -a"],
  [["--text", "--"], "--"],
  [["--text", "--a"], "--a"],
  [["--text", "-(-or)"], "-(-or)"],
  [["--text=-a"], "-a"],
])("checks exactly the text given by %j", (args, text) => {
  const ran = prove(...args);

  expect(ran.err).toBe("");
  expect(ran.code).toBe(0);
  const [first, ...properties] = ran.out.trimEnd().split("\n");
  expect(first).toContain(`1 texts checked (the text ${JSON.stringify(text)}) in `);
  expect(properties).toEqual(Array(8).fill(expect.stringMatching(/^holds {3}/)));
});

it("refuses a misspelled option and --text with no value", () => {
  expect(prove("--txet", "a")).toMatchObject({
    code: 1,
    err: expect.stringContaining("Unknown option '--txet'"),
  });
  expect(prove("--text")).toMatchObject({
    code: 1,
    err: expect.stringContaining("Option '--text <value>' argument missing"),
  });
});

it("takes a worker count, and refuses one that isn't a whole number from 1", () => {
  expect(prove("--workers", "2", "--text", "a")).toMatchObject({ code: 0, err: "" });
  for (const count of ["0", "2.5", "x"]) {
    expect(prove(`--workers=${count}`, "--text", "a")).toMatchObject({
      code: 1,
      err: expect.stringContaining(`--workers takes a whole number from 1, not ${count}`),
    });
  }
});

it.skipIf(process.platform === "win32")(
  "removes the temporary bundle when the proof is interrupted",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "lcb-interrupt-proof-"));
    const proof = spawn(process.execPath, ["src/tools/prove-search-text.mjs", "--deep"], {
      env: { ...process.env, TMPDIR: directory },
      stdio: "ignore",
    });
    const exited = once(proof, "exit");
    try {
      await expect
        .poll(() => readdir(directory, { recursive: true }), { timeout: 5_000 })
        .toContainEqual(expect.stringMatching(/\.mjs$/));
      proof.kill("SIGINT");
      await expect.poll(() => proof.signalCode, { timeout: 5_000 }).toBe("SIGINT");
      expect(await readdir(directory)).toEqual([]);
    } finally {
      proof.kill("SIGKILL");
      await exited;
      await rm(directory, { recursive: true, force: true });
    }
  },
  15_000,
);

it("hashes the files the proof runs: the same in another checkout, and changed by an edit", async () => {
  const here = prove("--inputs-hash");
  expect(here).toMatchObject({ code: 0, err: "", out: expect.stringMatching(/^[0-9a-f]{64}\n$/) });

  await inTemporaryDirectory(async (checkout) => {
    const loaded = [
      "src/lib/search",
      "src/lib/scryfall/languages.ts",
      "src/tools/prove-search-text.mjs",
      "src/tools/prove-search-text.ts",
      "tsconfig.json",
    ];
    for (const path of loaded) await cp(path, join(checkout, path), { recursive: true });
    await symlink(resolve("node_modules"), join(checkout, "node_modules"));
    expect(proveIn(checkout, "--inputs-hash")).toEqual(here);

    await appendFile(join(checkout, "src/lib/search/writer.ts"), "// a comment\n");
    const edited = proveIn(checkout, "--inputs-hash");
    expect(edited).toMatchObject({ code: 0, out: expect.stringMatching(/^[0-9a-f]{64}\n$/) });
    expect(edited.out).not.toBe(here.out);
  });
});

it("refuses --write-record with --text, and writes no record", async () => {
  await inTemporaryDirectory(async (directory) => {
    const file = join(directory, "coverage.json");
    expect(prove("--write-record", "--record-file", file, "--text", "a")).toMatchObject({
      code: 1,
      err: expect.stringContaining("--write-record records a whole scope, so it takes no --text"),
    });
    expect(await readdir(directory)).toEqual([]);
  });
});

it.each([
  { scope: "usual", other: "deep", flags: [] },
  { scope: "deep", other: "usual", flags: ["--deep"] },
])(
  "passes --check-record only on a $scope entry for the files as they are",
  async ({ scope, other, flags }) => {
    const inputsSha256 = prove("--inputs-hash").out.trim();
    const entry = (hash: string) => ({
      date: "2026-11-24",
      inputsSha256: hash,
      pieces: 37,
      maxPieces: 4,
      texts: 1_926_221,
      properties: 8,
      knownBreaks: 0,
    });

    await inTemporaryDirectory(async (directory) => {
      const file = join(directory, "coverage.json");
      const check = () => prove("--check-record", ...flags, "--record-file", file);
      const missing = { code: 1, out: expect.stringContaining(`${file} has no ${scope} entry.`) };
      expect(check()).toMatchObject(missing);
      await writeFile(file, JSON.stringify({ [other]: entry(inputsSha256) }));
      expect(check()).toMatchObject(missing);
      await writeFile(file, JSON.stringify({ [scope]: entry("0".repeat(64)) }));
      expect(check()).toMatchObject({ code: 1, out: expect.stringContaining("for other files") });
      await writeFile(file, JSON.stringify({ [scope]: entry(inputsSha256) }));
      expect(check()).toMatchObject({ code: 0, out: expect.stringContaining("for these files") });
    });
  },
);

it("has a usual entry in the coverage record for the files as they are", () => {
  expect(prove("--check-record")).toMatchObject({
    code: 0,
    err: "",
    out: expect.stringContaining("for these files"),
  });
});

it("visits the exact same multiset of texts as a nested piece enumeration", () => {
  const reference = (most: number): string[] => {
    const out: string[] = [];
    const walk = (prefix: string, depth: number) => {
      out.push(prefix);
      if (depth === most) return;
      for (const piece of PIECES) walk(prefix + piece, depth + 1);
    };
    walk("", 0);
    return out;
  };

  for (const most of [0, 1, 2, 3]) {
    const actual: string[] = [];
    let checked = 0;
    const units = unitCountFor(most);
    for (let unit = 0; unit < units; unit += 1) {
      checked += visitUnit(unit, most, (text) => {
        actual.push(text);
        return 1;
      });
    }
    const expected = reference(most);
    expect(checked).toBe(expected.length);
    expect(actual.length).toBe(expected.length);
    actual.sort();
    expected.sort();
    for (let i = 0; i < expected.length; i += 1) {
      if (actual[i] !== expected[i]) {
        throw new Error(`enumeration mismatch at most=${most}, index=${i}`);
      }
    }
  }
});

it("matches reference outline, without, and optionsBesides on matching and differing inputs", () => {
  const emptyOptions = displayOptionsOf(readAnyLength(""));
  expect(Object.keys(emptyOptions).sort()).toEqual(Object.keys(CHECKED_DISPLAY_OPTION_KEYS).sort());

  const texts: string[] = [];
  const units = unitCountFor(2);
  for (let unit = 0; unit < units; unit += 1) {
    visitUnit(unit, 2, (text) => {
      texts.push(text);
      return 1;
    });
  }
  const readings = texts.map((text) => readAnyLength(text));
  const options = readings.map((reading) => displayOptionsOf(reading));

  for (let i = 0; i < readings.length; i += 1) {
    const reading = readings[i]!;
    const reread = readAnyLength(writeSearch(reading.root));
    expect(samePart(reading.root, reread.root)).toBe(
      outline(reading.root) === outline(reread.root),
    );

    const partner = readings[(i + 7) % readings.length]!;
    expect(samePart(reading.root, partner.root)).toBe(
      outline(reading.root) === outline(partner.root),
    );
  }

  for (let i = 0; i < readings.length; i += 3) {
    const reading = readings[i]!;
    const beforeOptions = options[i]!;
    const partner = readings[(i + 13) % readings.length]!;
    const partnerOptions = options[(i + 13) % readings.length]!;

    for (const entry of SETS) {
      const after = readAnyLength(setDisplayOption(reading.text, entry.word, entry.value));
      const afterOptions = displayOptionsOf(after);
      expect(sameWithout(reading.root, after.root, entry.word, entry.value, entry.isSwitch)).toBe(
        without(reading.root, entry.word, entry.value, entry.isSwitch) ===
          without(after.root, entry.word, entry.value, entry.isSwitch),
      );
      expect(
        sameOptionsBesides(beforeOptions, afterOptions, entry.word, entry.value, entry.isSwitch),
      ).toBe(
        optionsBesides(beforeOptions, entry.word, entry.value, entry.isSwitch) ===
          optionsBesides(afterOptions, entry.word, entry.value, entry.isSwitch),
      );
      expect(sameWithout(reading.root, partner.root, entry.word, entry.value, entry.isSwitch)).toBe(
        without(reading.root, entry.word, entry.value, entry.isSwitch) ===
          without(partner.root, entry.word, entry.value, entry.isSwitch),
      );
      expect(
        sameOptionsBesides(beforeOptions, partnerOptions, entry.word, entry.value, entry.isSwitch),
      ).toBe(
        optionsBesides(beforeOptions, entry.word, entry.value, entry.isSwitch) ===
          optionsBesides(partnerOptions, entry.word, entry.value, entry.isSwitch),
      );
    }

    for (const entry of CLEARS) {
      const after = readAnyLength(clearDisplayOption(reading.text, entry.word, entry.value));
      const afterOptions = displayOptionsOf(after);
      expect(sameWithout(reading.root, after.root, entry.word, entry.value, entry.isSwitch)).toBe(
        without(reading.root, entry.word, entry.value, entry.isSwitch) ===
          without(after.root, entry.word, entry.value, entry.isSwitch),
      );
      expect(
        sameOptionsBesides(beforeOptions, afterOptions, entry.word, entry.value, entry.isSwitch),
      ).toBe(
        optionsBesides(beforeOptions, entry.word, entry.value, entry.isSwitch) ===
          optionsBesides(afterOptions, entry.word, entry.value, entry.isSwitch),
      );
    }
  }

  // Mutate every single DisplayOptions field individually to verify sameOptionsBesides rejects it.
  const base = displayOptionsOf(
    readAnyLength("order:cmc direction:desc prefer:oldest unique:prints include:unstocked a"),
  );
  const sampleTerm = readAnyLength("order:cmc").terms[0]!;
  const fieldMutations: Partial<DisplayOptions>[] = [
    { order: "usd" },
    { direction: "asc" },
    { prefer: "newest" },
    { unique: "art" },
    { unstockedShown: false },
    { extrasShown: true },
    { replaced: [sampleTerm] },
    { bracketed: [sampleTerm] },
  ];
  for (const patch of fieldMutations) {
    const mutated: DisplayOptions = { ...base, ...patch };
    for (const entry of [...SETS, ...CLEARS]) {
      expect(sameOptionsBesides(base, mutated, entry.word, entry.value, entry.isSwitch)).toBe(
        optionsBesides(base, entry.word, entry.value, entry.isSwitch) ===
          optionsBesides(mutated, entry.word, entry.value, entry.isSwitch),
      );
    }
  }
});

it("keeps unclosedOf and readSyntax equivalent to readAnyLength across edge cases", () => {
  const samples = [
    "",
    " ",
    '("a',
    "((a",
    "o:/a\\/b/(c",
    'c:/"x',
    "a\u2011b (order:cmc",
    '“hello" (a',
    "‘hello' (a",
    "sort=usd direction:desc ++ include:unstocked include:extras",
    "a \u212A order:usd",
    "-(order:cmc a)",
  ];
  for (const text of samples) {
    const full = readAnyLength(text);
    const syntax = readSyntax(text);
    expect(unclosedOf(text)).toBe(full.unclosed);
    expect(syntax.unclosed).toBe(full.unclosed);
    expect(syntax.brackets).toEqual(full.brackets);
    expect(syntax.skipped).toEqual(full.skipped);
    expect(syntax.terms.length).toBe(full.terms.length);
    for (let i = 0; i < full.terms.length; i += 1) {
      const { treatment: _ignored, ...expected } = full.terms[i]!;
      expect(syntax.terms[i]).toMatchObject(expected);
    }
    for (let end = 0; end <= text.length; end += 1) {
      expect(unclosedOf(text, end)).toBe(readAnyLength(text.slice(0, end)).unclosed);
    }
  }
});

it("reports BROKEN on every property when search-text code is broken", async () => {
  await inTemporaryDirectory(async (checkout) => {
    const loaded = [
      "src/lib/search",
      "src/lib/scryfall/languages.ts",
      "src/tools/prove-search-text.mjs",
      "src/tools/prove-search-text.ts",
      "tsconfig.json",
    ];
    for (const path of loaded) await cp(path, join(checkout, path), { recursive: true });
    await symlink(resolve("node_modules"), join(checkout, "node_modules"));

    const mutants: Array<{
      file: string;
      find: string;
      replace: string;
      text: string;
      property: string;
    }> = [
      {
        file: "src/lib/search/reader.ts",
        find: "span: { start, end },",
        replace: "span: { start, end: start },",
        text: "a",
        property: "reads-any-text",
      },
      {
        file: "src/lib/search/writer.ts",
        find: 'return root ? writePart(root, undefined) : "";',
        replace: 'return root ? "a" : "";',
        text: "t:b",
        property: "writes-back-the-same",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "const termText = plainTerm ?? `${word}:${canonical}`;",
        replace: "return text; const termText = plainTerm ?? `${word}:${canonical}`;",
        text: "a",
        property: "set-takes-effect",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "return text.length === 0 ? termText : appendText(text, unclosedOf(text), termText);",
        replace: "return termText;",
        text: "a",
        property: "set-keeps-the-search",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "return text.length === 0 ? termText : appendText(text, unclosedOf(text), termText);",
        replace: 'return text.replace("include:extras", "") + " " + termText;',
        text: "a include:extras",
        property: "set-keeps-the-search",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "  if (\n    plainTerm !== undefined &&\n    text.length >= entry.plainTermLen &&\n    text.charCodeAt(text.length - 1) === entry.plainTermLastCode &&\n    alreadyAtEnd(text, info, switchMention, plainTerm)\n  ) {\n    return text;\n  }",
        replace:
          '  if (\n    plainTerm !== undefined &&\n    text.length >= entry.plainTermLen &&\n    text.charCodeAt(text.length - 1) === entry.plainTermLastCode &&\n    alreadyAtEnd(text, info, switchMention, plainTerm)\n  ) {\n    return text + " ";\n  }',
        text: "a",
        property: "set-twice-is-once",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "if (!doomed) return text;\n  return edit(text, deletions(reading, doomed));",
        replace: "if (!doomed) return text;\n  return text;",
        text: "a order:cmc",
        property: "clear-removes",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "if (!doomed) return text;\n  return edit(text, deletions(reading, doomed));",
        replace: 'if (!doomed) return text;\n  return "";',
        text: "a order:cmc",
        property: "clear-keeps-the-search",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "if (info && !mightMentionInfo(text, info, switchMention)) return text;",
        replace: 'if (info && !mightMentionInfo(text, info, switchMention)) return text + " ";',
        text: "a order:cmc",
        property: "clear-twice-is-once",
      },
    ];

    for (const mutant of mutants) {
      const targetPath = join(checkout, mutant.file);
      const original = await readFile(targetPath, "utf8");
      expect(original).toContain(mutant.find);
      const broken = original.replace(mutant.find, mutant.replace);
      await writeFile(targetPath, broken);
      try {
        const ran = proveIn(checkout, "--text", mutant.text);
        expect(ran.code, `mutant for ${mutant.property} should fail`).toBe(1);
        expect(ran.out).toContain(`BROKEN  ${mutant.property}:`);
      } finally {
        await writeFile(targetPath, original);
      }
    }
  });
}, 30_000);
