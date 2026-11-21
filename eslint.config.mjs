import { plugin as shadcn } from "@shadcn/lint";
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

// The server code's HTTP goes through createHttpClient, which sends our User-Agent and
// an Accept header and keeps to Scryfall's rate limits. Any use of the global fetch counts,
// options.fetch ?? fetch included, the way a second client would copy http-client.ts.
const FETCH_MESSAGE =
  "Fetch through createHttpClient (src/lib/http-client.ts): it sends our User-Agent and Accept header and keeps to the rate limits.";
const globalFetch = ["globalThis", "window", "self"].map((object) => ({
  object,
  property: "fetch",
  message: FETCH_MESSAGE,
}));

// Staging tables and COPY belong to src/db/staging.ts (decision 35), as the Scryfall and
// MTGJSON imports each had their own until #19. A staging table is made IF NOT EXISTS and
// kept for the run; a work table made AS SELECT … ON COMMIT DROP inside a merge is not one.
const stagingSql = String.raw`/CREATE\s+TEMP(ORARY)?\s+TABLE\s+IF\s+NOT\s+EXISTS|^\s*COPY\s/`;
const ownStaging = {
  selector: `:matches(Literal[value=${stagingSql}], TemplateElement[value.raw=${stagingSql}])`,
  message:
    "Stage rows through src/db/staging.ts: createStaging makes the tables, and the run's stager fills them (COPY on Postgres, inserts on PGlite).",
};

// An import's command line, connection and exit belong to runImportCommand; the shop
// import had its own until #188.
const COMMAND_MESSAGE =
  "Go through runImportCommand (src/imports/command.ts): it reads the flags, gives the job its import handle, and prints a failed run as one line and exits 1.";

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
    // @shadcn/lint (decision 88). Next's config already parses JSX and TypeScript.
    // src/dev is left out: the motion inspector styles itself with its own CSS classes
    // and inline styles. So is src/components/ui, shadcn's own source as its CLI writes
    // it (decision 89): the rules hold the pages that use it. So is src/app/prototypes:
    // throwaway pages that try motion and layout before the design system has tokens for
    // them. no-restyle waits for components to write contracts for.
    files: ["**/*.{js,jsx,mjs,ts,tsx,mts}"],
    ignores: ["src/dev/**", "src/components/ui/**", "src/app/prototypes/**"],
    plugins: { shadcn },
    // shadcn's and ui-sdk's components count as the design system's, so their className
    // is checked.
    settings: { shadcn: { componentImports: ["^@/components/ui/", "^@ui-sdk/react/"] } },
    rules: {
      "shadcn/no-raw-colors": "error",
      "shadcn/no-arbitrary-values": "error",
      "shadcn/no-inline-styles": "error",
      "shadcn/no-unknown-classes": "error",
      "shadcn/require-static-classes": "error",
    },
  },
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
    files: ["src/{lib,db,imports}/**"],
    ignores: ["src/lib/http-client.ts"],
    rules: {
      "no-restricted-globals": ["error", { name: "fetch", message: FETCH_MESSAGE }],
      "no-restricted-properties": ["error", ...globalFetch],
    },
  },
  {
    files: ["src/{lib,db,imports}/**"],
    ignores: ["src/db/staging.ts"],
    rules: { "no-restricted-syntax": ["error", nestedSql, joinedInPlace, ownStaging] },
  },
  {
    files: ["src/imports/**"],
    ignores: ["src/imports/command.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        ...globalFetch,
        ...["argv", "exit", "exitCode"].map((property) => ({
          object: "process",
          property,
          message: COMMAND_MESSAGE,
        })),
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "node:util", importNames: ["parseArgs"], message: COMMAND_MESSAGE },
            { name: "postgres", message: COMMAND_MESSAGE },
          ],
          patterns: [{ group: ["@/db/client", "**/db/client"], message: COMMAND_MESSAGE }],
        },
      ],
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
