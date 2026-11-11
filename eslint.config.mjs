import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";
import globals from "globals";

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
    // The motion inspector's bar, copied from ~/agentation-motion. Its effects
    // keep React state in step with the inspector's engine; rewriting them for
    // these two rules is a change of its own, checked with `npm run motion:check`
    // (src/dev/motion-inspector/README.md).
    files: ["src/dev/motion-inspector/**"],
    rules: {
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
    },
  },
  {
    // The motion inspector's browser checks are plain JavaScript, one file per
    // section, each importing its helpers from harness.mjs. Nothing type-checks
    // them, so a helper a section uses but didn't import is caught here.
    files: [
      "src/tools/motion-inspector-check.mjs",
      "src/tools/motion-checks/**",
      "src/tools/preview-check.mjs",
      "src/tools/dev-server.mjs",
    ],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { "no-undef": "error" },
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
