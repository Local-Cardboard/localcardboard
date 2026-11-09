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
  {
    // The motion inspector's bar, copied from ~/agentation-motion where 140
    // browser checks cover it (src/dev/motion-inspector/README.md). Its effects
    // keep React state in step with the inspector's engine; rewriting them for
    // these two rules would change tested code we can't re-run those checks on.
    files: ["src/dev/motion-inspector/**"],
    rules: {
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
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
