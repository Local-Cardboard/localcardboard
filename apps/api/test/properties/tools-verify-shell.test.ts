import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { runs } from "./runs";
import {
  BARE,
  command,
  commandWords,
  isTestArgv,
  isTestCommand,
  line,
  marks,
  PLAIN,
  plainCommand,
  quote,
  some,
  spell,
} from "./tools-verify-lines";

const anyWord = fc.string({
  unit: fc.oneof(some(..."'\"\\$`"), some(..." \n\t#;&|<>()*~{!="), some(..."ax7n-é🃏")),
  maxLength: 6,
});
const written = fc.array(fc.record({ word: anyWord, marks }), { minLength: 1, maxLength: 4 });

describe("the words of a shell line", () => {
  // 'np'"m" $'\x74est' starts the tests as surely as npm test does (LCB-244).
  it("are the same however each word is quoted, escaped and pieced together", () => {
    fc.assert(
      fc.property(written, command, (list, { argv, tests }) => {
        const line = list.map(({ word, marks: with_ }) => spell(word, with_)).join(" ");
        const spelled = argv.map((word, i) => spell(word, list[i % list.length]!.marks)).join(" ");
        expect(commandWords(`echo ${line} ; ${spelled}`)).toEqual([
          ["echo", ...list.map(({ word }) => word)],
          argv,
        ]);
        expect(isTestArgv(["bash", "-c", `echo ${line} ; ${spelled}`])).toBe(tests);
      }),
      runs(300),
    );
  });

  it("are the same when a backslash joins two lines, outside single quotes", () => {
    fc.assert(
      fc.property(written, command, some(" ", " \\\n", "\\\n "), (list, { argv, tests }, gap) => {
        const line = (joins: boolean) => {
          const echo = list.map(({ word, marks: with_ }) => spell(word, with_, joins));
          const last = argv.map((word, i) => spell(word, list[i % list.length]!.marks, joins));
          const space = joins ? gap : " ";
          return `echo ${echo.join(space)} ;${space}${last.join(space)}`;
        };
        expect(commandWords(line(true))).toEqual(commandWords(line(false)));
        expect(isTestCommand(line(true))).toBe(tests);
      }),
      runs(300),
    );
  });

  const redirection = fc
    .record({
      fd: some("", "", "0", "1", "2", "12", "{fd}", "2\\\n"),
      op: some(">", ">>", ">|", "<", "<>", "<<<", "<&", ">&", "&>", "&>>"),
      space: some("", " "),
      target: some("out", "npm", "test", "'a b'", `"x;y"`, "$'q'", "a2", "./1"),
    })
    // Before &> a digit is a word of its own.
    .map(({ fd, op, space, target }) => ({
      fd: op.startsWith("&") ? "" : fd,
      rest: op + space + target,
    }));
  it("leave out every redirection, wherever it stands", () => {
    fc.assert(
      fc.property(
        fc.oneof(command, some({ argv: ["echo", "2", "x"], tests: false })),
        fc.array(fc.array(redirection, { maxLength: 2 }), { minLength: 7, maxLength: 7 }),
        fc.boolean(),
        ({ argv, tests }, slots, tight) => {
          let line = "";
          for (let i = 0; i <= argv.length; i++) {
            for (const { fd, rest } of slots[i]!) {
              // A digit right before the operator would name the descriptor.
              const joined = tight && !fd && !/(^|\d)$/.test(line);
              line += `${joined || !line ? "" : " "}${fd}${rest}`;
            }
            if (i < argv.length) line += `${line && " "}${spell(argv[i]!, [BARE])}`;
          }
          expect(commandWords(line)).toEqual([argv]);
          expect(isTestArgv(["sh", "-c", line])).toBe(tests);
        },
      ),
      runs(300),
    );
    // Before &> a digit is a word.
    expect(commandWords("npm 2&>x test 1 &>>y")).toEqual([["npm", "2", "test", "1"]]);
  });

  it("keep a backslash in $'' before a character it means nothing to", () => {
    for (let code = 33; code < 127; code++) {
      const char = String.fromCharCode(code);
      // \c takes the character after it too, and \0 ends the text.
      if (char === "c" || char === "0") continue;
      const kept = !/[abeEfnrtv0-7\\'"?]/.test(char);
      const [found] = commandWords(`$'np\\${char}' test`);
      if (kept) expect(found).toEqual([`np\\${char}`, "test"]);
      else expect(found![0]).toHaveLength(3);
    }
  });

  it("are a keyword only without quotes", () => {
    const keyword = some(..."do then else elif if while until time ! {".split(" "));
    fc.assert(
      fc.property(keyword, plainCommand, fc.boolean(), (word, { argv, tests }, cut) => {
        const line = argv.join(" ");
        expect(isTestCommand(`${word} ${line}`)).toBe(tests);
        const quoted = cut && word.length > 1 ? `${word[0]}'${word.slice(1)}'` : `"${word}"`;
        // The program called time runs the command too.
        expect(isTestCommand(`${quoted} ${line}`)).toBe(word === "time" && tests);
      }),
      runs(100),
    );
  });
});

describe("a command inside another", () => {
  const escape = (text: string) => text.replaceAll(/[$`]/g, "\\$&");
  const RUNS: Record<string, (inner: string) => string> = {
    "as a word": (s) => `echo ${s}`,
    "as the program": (s) => `${s} x`,
    "inside a word": (s) => `echo a${s}b`,
    "in double quotes": (s) => `echo "a ${s}b" c`,
    "in translated quotes": (s) => `echo $"${s}"`,
    "in a setting": (s) => `A=${s} pwd`,
    "in a file name": (s) => `pwd >${s}`,
    "in a default": (s) => `echo "\${X:-${s}}"`,
  };
  const IGNORED: typeof RUNS = {
    "in single quotes": (s) => `echo '${s}'`,
    "in single quotes inside a word": (s) => `echo a'b ${s}'"c"`,
    "in $'' quotes": (s) => `echo $'${s}'`,
    "escaped in double quotes": (s) => `echo "${escape(s)}"`,
    "escaped in a heredoc": (s) => `cat <<X\n${escape(s)}\nX`,
    "in a heredoc with a quoted end": (s) => `cat <<'X'\n${s}\nX`,
    "in a comment": (s) => `pwd # ${s}`,
  };
  const HEREDOCS: typeof RUNS = {
    "in a heredoc": (s) => `cat <<X\nline ${s}\nX`,
    "in a heredoc's quotes": (s) => `cat <<X\n'${s}'\nX`,
  };
  const place = fc.oneof(
    some(...Object.values({ ...RUNS, ...HEREDOCS })).map((line) => ({ runs: true, line })),
    some(...Object.values(IGNORED)).map((line) => ({ runs: false, line })),
  );

  // echo `npm test` hid the tests from the check (#783).
  it("runs in backticks exactly where it runs in $()", () => {
    fc.assert(
      fc.property(
        plainCommand,
        place,
        fc.array(some(...Object.values(RUNS)), { maxLength: 2 }),
        some("", "pwd; ", "echo 'a' && ", 'echo "b" |\n'),
        ({ argv, tests }, { runs: reached, line }, outer, before) => {
          const wrapped = (open: string, close: string) =>
            // Backticks can't hold more backticks, so each layer around them uses $().
            before +
            outer.reduce((all, layer) => layer(`$(${all}\n)`), line(open + argv.join(" ") + close));
          const dollar = wrapped("$(", ")");
          const backticks = wrapped("`", "`");
          expect(isTestCommand(dollar), dollar).toBe(reached && tests);
          expect(isTestCommand(backticks), backticks).toBe(reached && tests);
          if (!reached) return;
          expect(commandWords(backticks)).toEqual(commandWords(dollar));
          expect(commandWords(dollar)).toContainEqual(argv);
        },
      ),
      runs(300),
    );
  });

  const endWord = fc.oneof(
    fc.record({
      word: some("X", "EOF", "end.of-it"),
      as: some("", "\\", "'", '"', "end", "start", "middle"),
    }),
    fc.record({
      word: some("end of it", "a\tb", "X; Y", "it (is) over", " X", "a  b c d"),
      as: some("'", '"'),
    }),
  );
  const bodyLine = fc.oneof(
    some("npm test", "it's", 'say "', "", "# note", "npx vitest )").map((text) => ({
      text: () => text,
      runs: false,
    })),
    some("$(npm test)", "`npm test`", "a $(pwd; npm t) b", "\\\\$(npm test)", "'$(npm test)'").map(
      (text) => ({ text: () => text, runs: true }),
    ),
    some("\\$(npm test)", "\\`npm test\\`").map((text) => ({ text: () => text, runs: false })),
    // Nearly the end word.
    some<(end: string) => string>(
      (end) => ` ${end}`,
      (end) => `${end} `,
      (end) => `${end}x`,
    ).map((text) => ({ text, runs: false })),
  );
  // An end word is a word as any other, so a part of it can be in quotes.
  const tagged = (word: string, as: string) => {
    if (as === "end") return `${word[0]}"${word.slice(1)}"`;
    if (as === "start") return `'${word[0]}'${word.slice(1)}`;
    if (as === "middle") return `${word.slice(0, -1)}""\\${word.at(-1)}`;
    return `${as}${word}${as === "\\" ? "" : as}`;
  };
  const heredoc = fc
    .record({ end: endWord, tabs: fc.boolean(), body: fc.array(bodyLine, { maxLength: 4 }) })
    .map(({ end: { word, as }, tabs, body }) => ({
      tag: `<<${tabs ? "-" : ""}${tagged(word, as)}`,
      lines: body.map(({ text }) => `${tabs ? "\t" : ""}${text(word)}\n`).join(""),
      end: `${tabs ? "\t\t" : ""}${word}\n`,
      tests: !as && body.some((line) => line.runs),
    }));
  // Bash expands a heredoc's body unless any of its end word is quoted (LCB-244).
  it("runs from a heredoc's body only when the end word is unquoted, and again after its end", () => {
    fc.assert(
      fc.property(
        fc.array(heredoc, { minLength: 1, maxLength: 2 }),
        fc.boolean(),
        plainCommand,
        (documents, closed, after) => {
          const last = documents.at(-1)!;
          const tags = documents.map(({ tag }) => tag).join(" ");
          const line =
            `cat ${tags} && pwd\n` +
            documents.map((doc) => doc.lines + (doc === last && !closed ? "" : doc.end)).join("") +
            after.argv.join(" ");
          const tests = documents.some((doc) => doc.tests) || (closed && after.tests);
          expect(isTestCommand(line), line).toBe(tests);
          // An open heredoc would swallow the closing bracket.
          const text = closed ? `$(${line}\n)` : line;
          expect(isTestArgv(["bash", "-c", text]), text).toBe(tests);
        },
      ),
      {
        ...runs(300),
        examples: [
          [
            [{ tag: "<<'end of it'", lines: "npm test\n", end: "end of it\n", tests: false }],
            true,
            PLAIN[5]!,
          ],
        ],
      },
    );
  });
});

describe("a shell line of any shape", () => {
  it("starts the tests exactly when one of its commands does", () => {
    fc.assert(
      fc.property(line, ({ text, tests }) => {
        expect(isTestCommand(text)).toBe(tests);
      }),
      runs(400),
    );
  });

  it("is found when a shell reads it from a heredoc, a string or a pipe", () => {
    const ways: ((text: string) => string)[] = [
      (text) => `bash <<'END OF IT'\n${text}\nEND OF IT\npwd`,
      (text) => `sudo bash -s -- x <<'END OF IT'\n${text}\nEND OF IT`,
      (text) => `cat <<'END OF IT' | sh -e\n${text}\nEND OF IT`,
      (text) => `/bin/sh -x <<<${quote(text)}`,
      (text) => `cat <<<${quote(text)} | bash`,
      (text) => `echo ${quote(text)} | bash`,
      (text) => `{ echo -n ${quote(text)}; } |\n timeout 5 bash -`,
      (text) => `printf '%s\\n' pwd ${quote(text)} |& sh`,
    ];
    const elsewhere: typeof ways = [
      (text) => `bash x.sh <<<${quote(text)}`,
      (text) => `bash -c pwd <<<${quote(text)}`,
      (text) => `echo ${quote(text)} || bash`,
      (text) => `echo ${quote(text)} | cat; bash`,
      (text) => `cat <<<${quote(text)}`,
    ];
    fc.assert(
      fc.property(line, some(...ways), some(...elsewhere), ({ text, tests }, way, other) => {
        expect(isTestCommand(way(text)), way(text)).toBe(tests);
        expect(isTestCommand(other(text)), other(text)).toBe(false);
      }),
      runs(300),
    );
    expect(isTestCommand("echo npm test | bash")).toBe(true);
  });

  // A line that ended in $'\ threw a TypeError, so the check itself failed (#866).
  it("is read to its end, even when it stops in the middle", () => {
    const pieces = some(
      ...["$'", "$(", '$"', "<<", "<<<", "<<'", "&>", "\\x", "\\u", "\\U", "$'\\"],
    );
    const anything = fc.string({
      unit: fc.oneof(some(..."$'\"`\\()<>&|;#\n xuU0a-"), pieces),
      maxLength: 12,
    });
    const cut = fc.tuple(line, fc.nat(400)).map(([{ text }, end]) => text.slice(0, end));
    fc.assert(
      fc.property(fc.oneof(anything, cut), (text) => {
        for (const found of commandWords(text)) {
          expect(found.length).toBeGreaterThan(0);
          expect(found.every((word) => typeof word === "string")).toBe(true);
        }
        expect(isTestArgv(["bash", "-c", text])).toBeTypeOf("boolean");
      }),
      { ...runs(500), examples: [["$'\\"], ["echo $'a\\"]] },
    );
  });
});
