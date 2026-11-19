import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";
import local from "./eslint-local-rules.mjs";

// Name a piece before putting it inside a query: a call nested inside a call inside a
// sql`…` template, as sql.join(values.map(…)), is built as a named const first.
// One call to a named helper (${pointSql(point)}) reads as a name and may stay.
const nestedSql = {
  selector:
    "TaggedTemplateExpression[tag.name='sql'] > TemplateLiteral > CallExpression CallExpression",
  message:
    "Name a piece before putting it inside a query: build the value list or condition as a const first.",
};

// The same for a list built in place and joined inside any template literal (#377, from
// Greptile on #364): ${[a, b].join(", ")} or ${xs.map(f).join(", ")}. A named list joined
// there (${names.join(", ")}) is fine.
const joinedInPlace = {
  selector:
    "TemplateLiteral > CallExpression[callee.property.name='join'][callee.object.type!='Identifier'][callee.object.type!='MemberExpression']",
  message: "Name the list before joining it inside a template literal: build it as a const first.",
};

// What Next reads from a page or layout besides its default export
// (node_modules/next/dist/docs/01-app/03-api-reference: metadata, generate-viewport,
// generate-static-params, route-segment-config). Knip leaves those files' exports
// alone, so anything else exported there is unused and stays unreported.
const NEXT_EXPORTS =
  "metadata|generateMetadata|viewport|generateViewport|generateStaticParams|dynamic|dynamicParams|revalidate|fetchCache|runtime|preferredRegion|maxDuration|ensureStatic|prefetch|instant";
const pageExports = [
  "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > Identifier.id",
  "ExportNamedDeclaration > :matches(FunctionDeclaration, ClassDeclaration, TSTypeAliasDeclaration, TSInterfaceDeclaration, TSEnumDeclaration) > Identifier.id",
  // export { name } and export { name } from "…"; `default` is the page itself.
  "ExportNamedDeclaration > ExportSpecifier > Identifier.exported",
]
  .map((path) => `${path}[name!=/^(default|${NEXT_EXPORTS})$/]`)
  .concat(
    // export const { a } = …, and export * from "…": names nothing can check.
    "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > :matches(ObjectPattern, ArrayPattern).id",
    "ExportAllDeclaration",
  )
  .map((selector) => ({
    selector,
    message:
      "A page or layout exports only what Next reads; move anything else to a module of its own.",
  }));

// Knip leaves a test file's exports alone too: a shared helper goes in a module the
// tests import, where Knip checks it.
const testExports = {
  selector: "ExportNamedDeclaration, ExportDefaultDeclaration, ExportAllDeclaration",
  message: "A test file exports nothing; put a shared helper in a module of its own.",
};

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,
  {
    rules: { "no-restricted-syntax": ["error", nestedSql, joinedInPlace] },
  },
  {
    // Rules that need TypeScript's types: a promise nobody awaits (postgres.js 4, #457, will
    // reject a statement sent after its transaction ends), an async function where a
    // plain callback goes, and a switch that misses a case. Not typescript-eslint's
    // presets: tried Nov 18, 2026, their 164 findings were noise but for one.
    files: ["**/*.{ts,tsx,mts}"],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
    },
  },
  {
    // The motion inspector's bar, copied from ~/agentation-motion. Its effects
    // keep React state in step with the inspector's engine; rewriting them for
    // these two rules is a change of its own, tried by hand on /motion-test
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
    files: ["src/app/**/{page,layout,template,default}.tsx"],
    rules: { "no-restricted-syntax": ["error", nestedSql, joinedInPlace, ...pageExports] },
  },
  {
    files: ["test/**/*.test.ts"],
    rules: { "no-restricted-syntax": ["error", nestedSql, joinedInPlace, testExports] },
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
