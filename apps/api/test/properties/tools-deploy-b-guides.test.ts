// The guide check: which links and commands it sees however the text is wrapped.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkGuides } from "../../../../tools/check-guides";
import { runs } from "./runs";

const guide = "docs/example/shops.md";
const check = (text: string, file = guide) =>
  checkGuides(
    new Map([
      ["AGENTS.md", "Shared"],
      ["CLAUDE.md", "@AGENTS.md\n"],
      [guide, ""],
      [file, text],
    ]),
  ).toSorted();

// Words with the characters a label can hold, apart from an unescaped bracket.
const word = fc.constantFrom("shop", "Guide", "of", "the", "\\[old\\]", "town", "a-b", "x");
const label = fc.array(word, { minLength: 1, maxLength: 4 });
const PREFIXES = ["", "> ", "> > "];

describe("the guide check's links", () => {
  // A link or a reference whose label crossed a line end was never checked (#1150).
  it("are the same wherever a label wraps, and never join labels of two paragraphs", () => {
    const part = fc.record({
      kind: fc.constantFrom("link", "full", "collapsed", "words", "code", "escaped", "shown"),
      title: label,
      name: label,
    });
    const paragraph = fc.record({
      parts: fc.array(part, { minLength: 1, maxLength: 5 }),
      wraps: fc.infiniteStream(fc.boolean()),
      prefix: fc.constantFrom(...PREFIXES),
    });
    const seen = { wrapped: 0, runs: 0 };
    type Paragraph = typeof paragraph extends fc.Arbitrary<infer T> ? T : never;
    // Every space in a label is one place the text can wrap. So are its two ends.
    function write({ parts, prefix }: Paragraph, n: number, wrap: () => string) {
      const spaced = (words: string[]) =>
        `${wrap()}${words.join("~")}${wrap()}`.replaceAll("~", () => wrap() || " ");
      return parts
        .map(({ kind, title, name }, i) => {
          const file = `gone-${n}-${i}.md`;
          if (kind === "link") return `[${spaced(title)}](${file})`;
          if (kind === "full") return `[${spaced(title)}][${spaced(name)}]`;
          if (kind === "collapsed") return `[${spaced(title)}][]`;
          // An odd number of backslashes makes the bracket plain text, an even one leaves a link.
          if (kind === "escaped") return `\\[${spaced(title)}](${file}) \\[${spaced(title)}][x]`;
          if (kind === "shown") return `\\\\[${spaced(title)}](${file})`;
          if (kind === "code") return `\`[${title.join(" ")}](${file})\``;
          return title.join(" ");
        })
        .join(" and ")
        .replaceAll("\n", `\n${prefix}`)
        .replace(/^/, prefix);
    }
    // What a reader would follow: each link's file, and each label with no definition.
    const wanted = (paragraphs: Paragraph[]) =>
      paragraphs.flatMap(({ parts }, n) =>
        parts.flatMap(({ kind, title, name }, i) => {
          if (kind === "link" || kind === "shown") return [`links to gone-${n}-${i}.md`];
          if (kind === "full") return [`[${name.join(" ")}]`];
          return kind === "collapsed" ? [`[${title.join(" ")}]`] : [];
        }),
      );
    const found = (errors: string[]) =>
      errors.map(
        (error) => /links to \S+/.exec(error)?.[0] ?? /for (\[.*\])\. Add/.exec(error)![1]!,
      );
    fc.assert(
      fc.property(fc.array(paragraph, { minLength: 1, maxLength: 3 }), (paragraphs) => {
        const flat = paragraphs.map((each, n) => write(each, n, () => ""));
        const wrapped = paragraphs.map((each, n) => {
          const places = each.wraps[Symbol.iterator]();
          return write(each, n, () => (places.next().value ? "\n" : ""));
        });
        const expected = [...new Set(wanted(paragraphs))].toSorted();
        expect(found(check(flat.join("\n\n"))).toSorted()).toEqual(expected);
        expect(found(check(wrapped.join("\n\n"))).toSorted(), wrapped.join("\n\n")).toEqual(
          expected,
        );
        seen.runs++;
        if (wanted(paragraphs).length > 0 && wrapped.join() !== flat.join()) seen.wrapped++;
      }),
      runs(200),
    );
    expect(seen.wrapped).toBeGreaterThan(seen.runs / 4);

    // A blank line ends the paragraph, so the brackets around it belong to no link.
    fc.assert(
      fc.property(label, label, fc.constantFrom("", " ", "\t"), (first, second, blank) => {
        const [one, two] = [first.join(" "), second.join(" ")];
        expect(check(`[${one}\n${blank}\n${two}](gone.md)`)).toEqual([]);
        expect(check(`[${one}][${two}\n${blank}\n${one}]`)).toEqual([]);
      }),
      runs(50),
    );
  }, 300_000);
});

describe("the guide check's commands", () => {
  // Package managers can log their arguments, so a deck link given to one stays on disk (LCB-381).
  it("are refused exactly when one gives a package manager --link, however it is written", () => {
    const command = fc.record({
      runner: fc.constantFrom("npm", "npx", "bun", "bunx", "pnpm", "yarn", "tsx", "node"),
      words: fc.array(fc.constantFrom("run", "deck", "--", "command.ts", "-s"), {
        minLength: 1,
        maxLength: 4,
      }),
      flag: fc.constantFrom(
        "--link id",
        "--link=id",
        '"--link" id',
        "'--link' id",
        "--linker x",
        "--links",
        "id",
      ),
    });
    const RUNNERS = ["npm", "npx", "bun", "bunx", "pnpm", "yarn"];
    const FLAGS = ["--link id", "--link=id", '"--link" id', "'--link' id"];
    const passage = fc.record({
      commands: fc.array(command, { minLength: 1, maxLength: 3 }),
      // Whether the text says it in a fence, a code span or a plain line.
      as: fc.constantFrom("```", "~~~", "`", "``", "plain"),
      wrapAt: fc.option(fc.nat({ max: 4 })),
      prefix: fc.constantFrom(...PREFIXES),
      file: fc.constantFrom(guide, ".agents/skills/deck/SKILL.md"),
    });
    type Runner = Passage["commands"][number]["runner"];
    type Passage = typeof passage extends fc.Arbitrary<infer T> ? T : never;
    const example = (
      as: Passage["as"],
      wrapAt: number | null,
      runner: Runner = "npm",
    ): [Passage] => [
      {
        commands: [{ runner, words: ["run", "deck", "--"], flag: "--link id" }],
        as,
        wrapAt,
        prefix: "",
        file: guide,
      },
    ];
    const seen = { refused: 0, accepted: 0, wrapped: 0 };
    fc.assert(
      fc.property(passage, ({ commands, as, wrapAt, prefix, file }) => {
        const fenced = as === "```" || as === "~~~";
        // A code span can wrap at any space. In a shell or plain text a backslash goes first.
        const wrap = as === "`" || as === "``" ? "\n" : " \\\n  ";
        const lines = commands.map(({ runner, words, flag }) => {
          const all = [runner, ...words, ...flag.split(" ")];
          const at = wrapAt === null ? 0 : 1 + (wrapAt % (all.length - 1));
          const text = at
            ? all.slice(0, at).join(" ") + wrap + all.slice(at).join(" ")
            : all.join(" ");
          return fenced || as === "plain" ? text : `${as}${text}${as}`;
        });
        const body = fenced
          ? [`${as}sh`, ...lines, as].join("\n")
          : lines.map((line) => (as === "plain" ? line : `Run ${line}.`)).join("\n\n");
        const text = `${prefix}${body.replaceAll("\n", `\n${prefix}`)}`;
        const bad = commands.some(
          ({ runner, flag }) => RUNNERS.includes(runner) && FLAGS.includes(flag),
        );
        const refused = check(text, file).some((error) =>
          error.startsWith(`${file} names a package manager`),
        );
        expect({ text, refused }).toEqual({ text, refused: bad });
        seen[bad ? "refused" : "accepted"]++;
        if (bad && wrapAt !== null) seen.wrapped++;
      }),
      { ...runs(300), examples: [example("`", null), example("```", 2), example("`", 3, "bunx")] },
    );
    expect(Math.min(seen.refused, seen.accepted, seen.wrapped * 2)).toBeGreaterThan(50);
  }, 300_000);
});
