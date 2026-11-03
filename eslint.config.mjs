import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,
  {
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          // CODING_STANDARDS.md, Layout: a call nested inside a call inside a sql`…`
          // template, as sql.join(values.map(…)), is a piece to name first.
          selector:
            "TaggedTemplateExpression[tag.name='sql'] > TemplateLiteral > CallExpression CallExpression",
          message:
            "Name a piece before putting it inside a query: build the value list or condition as a const first (CODING_STANDARDS.md, Layout).",
        },
      ],
    },
  },
  globalIgnores([
    ".claude/worktrees/**",
    ".next/**",
    "out/**",
    "build/**",
    "coverage/**",
    "drizzle/**",
    "next-env.d.ts",
  ]),
]);
