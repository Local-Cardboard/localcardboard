import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

// The local ban-ts-comment in oxlint-local-rules.mjs: typescript-eslint's rule with its
// default options, in JavaScript files as well as TypeScript ones (decision 92).
const pluginPath = "../oxlint-local-rules.mjs";
const { default: local } = (await import(pluginPath)) as {
  default: { rules: Record<string, Parameters<RuleTester["run"]>[1]> };
};

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const IGNORE =
  'Use "@ts-expect-error" instead of "@ts-ignore", as "@ts-ignore" will do nothing if the following line is error-free.';
const NOCHECK = 'Do not use "@ts-nocheck" because it alters compilation errors.';
const DESCRIPTION =
  'Include a description after the "@ts-expect-error" directive to explain why the @ts-expect-error is necessary. The description must be 3 characters or longer.';
const replaced = (output: string) => [
  { desc: 'Replace "@ts-ignore" with "@ts-expect-error".', output },
];

new RuleTester().run("ban-ts-comment", local.rules["ban-ts-comment"]!, {
  valid: [
    "// @ts-expect-error: the row is checked above\nconst a = 1;",
    "// @ts-check\nconst a = 1;",
    // TypeScript reads @ts-nocheck only above the first statement.
    "const a = 1;\n// @ts-nocheck\nconst b = 2;",
    "// a @ts-ignore in the middle of a sentence\nconst a = 1;",
    // TypeScript reads a block comment's last line only.
    "/**\n * @ts-ignore\n */\nconst a = 1;",
  ],
  invalid: [
    {
      code: "// @ts-ignore\nconst a = 1;",
      errors: [{ message: IGNORE, suggestions: replaced("// @ts-expect-error\nconst a = 1;") }],
    },
    {
      code: "/* text\n @ts-ignore */\nconst a = 1;",
      errors: [
        { message: IGNORE, suggestions: replaced("/* text\n @ts-expect-error */\nconst a = 1;") },
      ],
    },
    { code: "// @ts-nocheck\nconst a = 1;", errors: [{ message: NOCHECK }] },
    { code: "// @ts-expect-error\nconst a = 1;", errors: [{ message: DESCRIPTION }] },
    // Two characters, though four UTF-16 code units.
    { code: "// @ts-expect-error 🎉🎉\nconst a = 1;", errors: [{ message: DESCRIPTION }] },
  ],
});
