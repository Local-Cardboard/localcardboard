import fc, { type Arbitrary } from "fast-check";

// `lcb-verify.sh run` refuses a command that starts the tests, as they would empty the
// copy's tables (#667). Every law here builds a command line from parts whose meaning it
// knows, so the expected answer never comes from the reader under test.
const tools = (file: string) => import(new URL(`../../src/tools/${file}`, import.meta.url).href);
export const { commandWords, unwrap } = (await tools("call.mjs")) as {
  commandWords: (line: string) => string[][];
  unwrap: (words: string[]) => { words: string[]; line?: string };
};
export const { isTestArgv, isTestCommand } = (await tools("card-database-tests.mjs")) as {
  isTestArgv: (argv: string[]) => boolean;
  isTestCommand: (line: string) => boolean;
};

export interface Command {
  argv: string[];
  tests: boolean;
}
export interface Line {
  text: string;
  tests: boolean;
}

export const words = (line: string) => line.split(" ");
export const PLAIN: Command[] = [
  ...["npm test", "npm run test", "npm t", "npx vitest", "node ./node_modules/vitest/vitest.mjs"],
  ...["pwd", "echo x", "npm run search", "echo npm test", "npx --package vitest -- node x"],
].map((line, i) => ({ argv: words(line), tests: i < 5 }));
export const COMMANDS: Command[] = [
  ...PLAIN,
  { argv: ["npm", "--prefix", "/tmp/Local Cardboard", "test"], tests: true },
  { argv: ["npm", "run", ""], tests: false },
  { argv: ["echo", "$(npm test)", "; npm test"], tests: false },
];
export const plainCommand = fc.constantFrom(...PLAIN);
export const command = fc.constantFrom(...COMMANDS);

export const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

export const some = <T>(...values: T[]) => fc.constantFrom(...values);
export const flat = <T>(lists: Arbitrary<T[]>, maxLength: number) =>
  fc.array(lists, { maxLength }).map((all) => all.flat());

// How to write one character inside each kind of quotes.
const ESCAPES: Record<string, string> = {
  ...{ "\n": "n", "\t": "t", "\r": "r", "\x07": "a", "\b": "b", "\x1b": "e", "\f": "f" },
  ...{ "\v": "v", "\\": "\\", "'": "'", '"': '"' },
};
const hex = (char: string, digits: number) =>
  char.codePointAt(0)!.toString(16).padStart(digits, "0");
function ansi(char: string, pick: number) {
  const code = char.codePointAt(0)!;
  const ways = [`\\U${hex(char, 8)}`];
  if (code <= 0xffff) ways.push(`\\u${hex(char, 4)}`);
  if (code < 0x80) ways.push(`\\x${hex(char, 2)}`, `\\${code.toString(8).padStart(3, "0")}`);
  if (ESCAPES[char]) ways.push(`\\${ESCAPES[char]}`, `\\${ESCAPES[char]}`);
  if (!"'\\".includes(char)) ways.push(char, char, char);
  return ways[pick % ways.length]!;
}
const STYLES = {
  bare: { open: "", close: "", holds: (c: string) => c !== "\n", joins: true },
  double: { open: '"', close: '"', holds: () => true, joins: true },
  locale: { open: '$"', close: '"', holds: () => true, joins: true },
  single: { open: "'", close: "'", holds: (c: string) => c !== "'", joins: false },
  ansi: { open: "$'", close: "'", holds: () => true, joins: false },
};
type Style = keyof typeof STYLES;
function write(char: string, style: Style, pick: number) {
  if (style === "ansi") return ansi(char, pick);
  if (style === "single") return char;
  if (style === "bare") return /[\w./:@%+=é🃏-]/u.test(char) ? char : `\\${char}`;
  return '$`"\\'.includes(char) ? `\\${char}` : char;
}

export interface Mark {
  style: Style;
  pick: number;
  split: boolean;
  continued: boolean;
}
const mark: Arbitrary<Mark> = fc.record({
  style: some<Style>("bare", "double", "locale", "single", "ansi"),
  pick: fc.nat(99),
  split: fc.boolean(),
  continued: fc.boolean(),
});
/** Writes a word piece by piece, each in its own quotes. With `joins`, some lines end mid-word. */
export function spell(word: string, marks: Mark[], joins = false) {
  let text = "";
  let style: Style | undefined;
  for (const [i, char] of [...word, undefined].entries()) {
    const { split, continued, pick, ...next } = marks[i % marks.length]!;
    if (char === undefined || !style || split || !STYLES[style].holds(char)) {
      if (style) text += STYLES[style].close;
      if (char === undefined) break;
      style = STYLES[next.style].holds(char) ? next.style : "double";
      text += STYLES[style].open;
    }
    if (joins && continued && STYLES[style].joins) text += "\\\n";
    text += write(char, style, pick);
  }
  return text || `${STYLES[marks[0]!.style].open || '"'}${STYLES[marks[0]!.style].close || '"'}`;
}
export const marks = fc.array(mark, { minLength: 1, maxLength: 8 });
export const BARE: Mark = { style: "bare", pick: 0, split: false, continued: false };

const spelled = fc
  .tuple(command, fc.array(marks, { minLength: 4, maxLength: 4 }))
  .map(([{ argv, tests }, with_]) => ({
    text: argv.map((word, i) => spell(word, with_[i % 4]!)).join(" "),
    tests,
  }));
const block = (a: Line, b: Line, text: string) => ({ text, tests: a.tests || b.tests });
export const { line } = fc.letrec<{ line: Line; two: [Line, Line] }>((tie) => ({
  two: fc.tuple(tie("line"), tie("line")),
  line: fc.oneof(
    { maxDepth: 3, depthIdentifier: "line" },
    spelled,
    fc
      .tuple(tie("two"), some(" ; ", " && ", " || ", " | ", " |& ", " & ", "\n", ";", "&&"))
      .map(([[a, b], sep]) => block(a, b, a.text + sep + b.text)),
    tie("two").chain(([a, b]) =>
      some(
        `if ${a.text}\nthen ${b.text}\nfi`,
        `if pwd; then ${a.text}\nelif ${b.text}\nthen pwd; fi`,
        `while ${a.text}\ndo ${b.text}\ndone`,
        `f() { ${a.text}\n}\n${b.text}`,
        `function f { ${a.text}\n}\nfunction g () { ${b.text}\n}`,
        `echo "$(${a.text}\n) $(${b.text}\n)"`,
        `cat <(${a.text}\n) <(${b.text}\n)`,
      ).map((text) => block(a, b, text)),
    ),
    tie("line").chain(({ text, tests }) =>
      some(
        { text: `( ${text}\n)`, tests },
        { text: `{ ${text}\n}`, tests },
        { text: `! ${text}`, tests },
        { text: `time ${text}`, tests },
        { text: `time -p ${text}`, tests },
        { text: `coproc { ${text}\n}`, tests },
        { text: `coproc NAME { ${text}\n}`, tests },
        { text: `eval ${quote(text)}`, tests },
        { text: `echo ${quote(text)} | bash`, tests },
        { text: `pwd #${text.replaceAll("\n", " ")}\npwd`, tests: false },
        { text: `echo ${quote(text)}`, tests: false },
        { text: `echo ${spell(text, [{ ...BARE, style: "double" }])}`, tests: false },
        { text: `bash -c ${quote(text)}`, tests },
        { text: `timeout -s KILL 5 /bin/sh -ec ${quote(text)}`, tests },
        { text: `A=1 env -i nohup dash -c ${quote(text)} x`, tests },
        { text: `flock -n lock -c ${quote(text)}`, tests },
      ),
    ),
  ),
}));
