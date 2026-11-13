import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";
import globals from "globals";
import local from "./eslint-local-rules.mjs";

// CODING_STANDARDS.md, Layout: a call nested inside a call inside a sql`…`
// template, as sql.join(values.map(…)), is a piece to name first.
const nestedSql = {
  selector:
    "TaggedTemplateExpression[tag.name='sql'] > TemplateLiteral > CallExpression CallExpression",
  message:
    "Name a piece before putting it inside a query: build the value list or condition as a const first (CODING_STANDARDS.md, Layout).",
};

// CODING_STANDARDS.md, Layout (#377, from Greptile on #364): a list built in place
// and joined inside a template literal, ${[a, b].join(", ")} or
// ${xs.map(f).join(", ")}. A named list joined there (${names.join(", ")}) is fine.
const joinedInPlace = {
  selector:
    "TemplateLiteral > CallExpression[callee.property.name='join'][callee.object.type!='Identifier'][callee.object.type!='MemberExpression']",
  message:
    "Name the list before joining it inside a template literal: build it as a const first (CODING_STANDARDS.md, Layout).",
};

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,
  {
    rules: { "no-restricted-syntax": ["error", nestedSql, joinedInPlace] },
  },
  {
    // The motion inspector's bar, copied from ~/agentation-motion. Its effects
    // keep React state in step with the inspector's engine; rewriting them for
    // these two rules is a change of its own, checked with `npm run motion:check`
    // (src/dev/motion-inspector/README.md).
    // #377: the same goes for joinedInPlace, which it breaks in 7 places.
    files: ["src/dev/motion-inspector/**"],
    rules: {
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "no-restricted-syntax": ["error", nestedSql],
    },
  },
  {
    // The browser checks are plain JavaScript (the motion inspector's are one
    // file per section, each importing its helpers from harness.mjs). Nothing
    // type-checks them, so a name used but not imported is caught here.
    files: [
      "src/tools/motion-inspector-check.mjs",
      "src/tools/motion-checks/**",
      "src/tools/preview-check.mjs",
      "src/tools/dev-server.mjs",
    ],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { "no-undef": "error" },
  },
  {
    // #377: a test that checks only an exit code (eslint-local-rules.mjs).
    files: ["test/**"],
    plugins: { local },
    rules: { "local/exit-code-only": "error" },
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
