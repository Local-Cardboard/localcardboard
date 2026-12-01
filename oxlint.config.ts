import { defineConfig } from "oxlint";

// Oxlint lints the code (decision 95). Its rules are the ones eslint-config-next's
// core-web-vitals and typescript presets turned on, by Oxlint's names, with the same
// severity: a warning still fails `npm run lint`, which passes --max-warnings 0.
// Oxlint's own default rules stay off (correctness: off), so nothing here is new.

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
// options.fetch ?? fetch included, the way a second client would copy http-client/index.ts,
// and global.fetch or window.window.fetch.
const FETCH_MESSAGE =
  'Fetch through createHttpClient (src/lib/http-client/index.ts): it sends our User-Agent and Accept header and keeps to the rate limits. Browser code, in a module that starts with "use client", calls the bare fetch with one of our own routes, such as fetch("/api/suggest").';

const NETWORK_MESSAGE =
  "Send through createHttpClient (src/lib/http-client/index.ts), or to Moxfield through getMoxfieldDeck (src/lib/moxfield/deck.ts): Node's network modules stay in the transports, src/lib/http-client/moxfield.ts and scryfall-transport.ts.";
const NETWORK_IMPORTS = {
  paths: ["http", "https", "http2", "tls", "net", "undici"]
    .flatMap((name) => [name, `node:${name}`])
    .map((name) => ({ name, message: NETWORK_MESSAGE })),
  patterns: [{ group: ["undici/**"], message: NETWORK_MESSAGE }],
};
// Any path whose last segment is moxfield, with or without an extension: ./moxfield from
// http-client/index.ts beside it, and a path with ./ inside it. No other module is named
// moxfield; src/lib/moxfield/ is a folder, and its files keep their own names.
const MOXFIELD_IMPORT = {
  group: ["**/moxfield", "**/moxfield.*"],
  message:
    "Call Moxfield through getMoxfieldDeck (src/lib/moxfield/deck.ts): it keeps calls more than a second apart and stops after a 429.",
  allowTypeImports: true,
};
const TRANSPORT_IMPORTS = {
  paths: NETWORK_IMPORTS.paths,
  patterns: [...NETWORK_IMPORTS.patterns, MOXFIELD_IMPORT],
};
const computedImport = {
  selector: "ImportExpression[source.type!='Literal']",
  message: "Import a module by its name written out, so lint can check what it is.",
};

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

// Single-owner tables and search filters: each module owns the table's locks, filtering
// rules and shape invariants (decisions 34, 49, 60, 62, 66; docs/agents/search-words.md).
const dbBoundaries = [
  {
    allowed: ["src/db/schema.ts", "src/db/import-run.ts"],
    symbols: ["importRun", "importStatus"],
    sqlPattern: String.raw`\bimport_run\b`,
    message:
      "Record import runs through runImport (src/db/import-run.ts): it takes the per-source lock and logs status, counts and peak memory.",
  },
  {
    allowed: ["src/db/schema.ts", "src/db/prices.ts"],
    symbols: ["cardPrice"],
    sqlPattern: String.raw`\bcard_price\b`,
    message:
      "Read and write market prices through src/db/prices.ts (marketPrice, printingMarketPrice, marketPriceMeets, printingMarketPriceMeets, applyPrices).",
  },
  {
    allowed: ["src/db/schema.ts", "src/db/stock.ts"],
    symbols: ["stockLine", "stockArrival", "droppedStockLine"],
    sqlPattern: String.raw`\b(?:dropped_)?stock_line\b|\bstock_arrival\b`,
    message:
      "Read and write stock through src/db/stock.ts (writeShopStock, stockSummaryOfShown, cardStock).",
  },
  {
    allowed: ["src/db/schema.ts", "src/lib/moxfield/pace.ts"],
    symbols: ["moxfieldPace"],
    sqlPattern: String.raw`\bmoxfield_pace\b`,
    message:
      "Take and give back the Moxfield call slot through src/lib/moxfield/pace.ts (claimMoxfieldSlot, finishMoxfieldSlot).",
  },
  {
    under: "src/db/search/",
    allowed: ["src/db/search/dev-stock.ts"],
    properties: [
      { object: "cardPrinting", property: "contentWarning" },
      { object: "cardPrinting", property: "missingSince" },
    ],
    sqlPattern: String.raw`\bcontent_warning\b|(?<!card_set"?\."?)\bmissing_since\b`,
    message: "Check whether a printing is shown through isShown (src/db/shown-printings.ts).",
  },
  {
    under: "src/db/search/",
    allowed: ["src/db/search/dev-stock.ts"],
    properties: [{ object: "shop", property: "listed" }],
    sqlPattern: String.raw`(?:\b(?:WHERE|AND|OR|NOT)\s+(?:[A-Za-z_"]+\.)?"?listed"?\b|\bshop"?\."?listed\b)`,
    message: "Filter listed shops through countedShops (src/db/shops.ts).",
  },
];

// The files Next renders a route from: a page, layout, template or default.
const PAGE_FILES = "src/app/**/{page,layout,template,default}.tsx";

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

export default defineConfig({
  plugins: ["typescript", "react", "jsx-a11y", "import"],
  jsPlugins: [
    // outtrue (decision 130).
    { name: "design-system", specifier: "outtrue" },
    // The design-system rules outtrue lacks (decision 130).
    "./oxlint-design-rules.mjs",
    // Next's rules from Next's own plugin: Oxlint's nextjs plugin lacks one of them and
    // misses or adds findings in three (decision 95).
    { name: "next-plugin", specifier: "@next/eslint-plugin-next" },
    "./oxlint-local-rules.mjs",
  ],
  categories: { correctness: "off" },
  env: { browser: true, node: true, es2024: true },
  options: { reportUnusedDisableDirectives: "warn" },
  // shadcn's components in src/components/ui and ui-sdk's are the design system's
  // primitives, so a page's className on one only places it.
  settings: { "design-system": { primitives: ["src/components/ui", "@ui-sdk/react/"] } },
  ignorePatterns: [
    ".claude/worktrees/**",
    ".next/**",
    "out/**",
    "build/**",
    "coverage/**",
    "drizzle/**",
    "next-env.d.ts",
  ],
  rules: {
    "next-plugin/google-font-display": "warn",
    "next-plugin/google-font-preconnect": "warn",
    "next-plugin/inline-script-id": "error",
    "next-plugin/next-script-for-ga": "warn",
    "next-plugin/no-assign-module-variable": "error",
    "next-plugin/no-async-client-component": "warn",
    "next-plugin/no-before-interactive-script-outside-document": "warn",
    "next-plugin/no-css-tags": "warn",
    "next-plugin/no-document-import-in-page": "error",
    "next-plugin/no-duplicate-head": "error",
    "next-plugin/no-head-element": "warn",
    "next-plugin/no-head-import-in-document": "error",
    "next-plugin/no-html-link-for-pages": "error",
    "next-plugin/no-img-element": "warn",
    "next-plugin/no-location-assign-relative-destination": "warn",
    "next-plugin/no-page-custom-font": "warn",
    "next-plugin/no-script-component-in-head": "error",
    "next-plugin/no-styled-jsx-in-document": "warn",
    "next-plugin/no-sync-scripts": "error",
    "next-plugin/no-title-in-document-head": "warn",
    "next-plugin/no-typos": "warn",
    "next-plugin/no-unwanted-polyfillio": "warn",
    // typescript/ban-ts-comment checks TypeScript files only and differs on two cases.
    "local/ban-ts-comment": "error",
    "no-array-constructor": "error",
    "typescript/no-duplicate-enum-values": "error",
    "typescript/no-empty-object-type": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-extra-non-null-assertion": "error",
    "typescript/no-misused-new": "error",
    "typescript/no-namespace": "error",
    "typescript/no-non-null-asserted-optional-chain": "error",
    "typescript/no-require-imports": "error",
    "typescript/no-this-alias": "error",
    "typescript/no-unnecessary-type-constraint": "error",
    "typescript/no-unsafe-declaration-merging": "error",
    "typescript/no-unsafe-function-type": "error",
    "no-unused-expressions": [
      "warn",
      { allowShortCircuit: false, allowTaggedTemplates: false, allowTernary: false },
    ],
    "no-unused-vars": "warn",
    "typescript/no-wrapper-object-types": "error",
    "typescript/prefer-as-const": "error",
    "typescript/prefer-namespace-keyword": "error",
    "typescript/triple-slash-reference": "error",
    "import/no-anonymous-default-export": "warn",
    "jsx-a11y/alt-text": ["warn", { elements: ["img"], img: ["Image"] }],
    "jsx-a11y/aria-props": "warn",
    "jsx-a11y/aria-proptypes": "warn",
    "jsx-a11y/aria-unsupported-elements": "warn",
    "jsx-a11y/role-has-required-aria-props": "warn",
    "jsx-a11y/role-supports-aria-props": "warn",
    // React's hooks rules, React Compiler's among them, which Oxlint keeps under react/.
    "react/error-boundaries": "error",
    "react/exhaustive-deps": "warn",
    "react/globals": "error",
    "react/immutability": "error",
    "react/incompatible-library": "warn",
    "react/preserve-manual-memoization": "error",
    "react/purity": "error",
    "react/refs": "error",
    "react/rules-of-hooks": "error",
    "react/set-state-in-effect": "error",
    "react/set-state-in-render": "error",
    "react/static-components": "error",
    "react/unsupported-syntax": "warn",
    "react/use-memo": "error",
    "react/display-name": "error",
    "local/react-class-display-name": "error",
    "react/jsx-key": "error",
    "react/jsx-no-comment-textnodes": "error",
    "react/jsx-no-duplicate-props": "error",
    "react/jsx-no-undef": "error",
    "react/no-children-prop": "error",
    "react/no-danger-with-children": "error",
    "react/no-direct-mutation-state": "error",
    "react/no-find-dom-node": "error",
    "react/no-is-mounted": "error",
    "react/no-render-return-value": "error",
    "react/no-string-refs": "error",
    "react/no-unescaped-entities": "error",
    "react/require-render-return": "error",
    "local/react-no-deprecated": "error",
    "local/restricted-syntax": ["error", nestedSql, joinedInPlace],
  },
  overrides: [
    {
      // typescript-eslint's eslint-recommended, which the typescript preset applies to
      // TypeScript files only.
      files: ["**/*.{ts,tsx,mts,cts}"],
      rules: {
        "no-var": "error",
        "prefer-const": ["error", { destructuring: "any", ignoreReadBeforeAssign: false }],
        "prefer-rest-params": "error",
        "prefer-spread": "error",
      },
    },
    {
      // outtrue (decision 130). src/components/ui is left out, shadcn's own source as
      // its CLI writes it (decision 89): the rules hold the pages that use it.
      files: ["**/*.{js,jsx,mjs,ts,tsx,mts}"],
      excludeFiles: ["src/components/ui/**"],
      rules: {
        // outtrue's recommended config, by name so an upgrade adds no rule unseen.
        "design-system/classname-passthrough": "error",
        "design-system/closed-variants": "error",
        "design-system/icon-button-label": "error",
        "design-system/known-tokens": "error",
        "design-system/layout-only-classname": "error",
        "design-system/no-duplicate-primitives": "error",
        "design-system/no-important": "error",
        "design-system/no-raw-values": "error",
        "design-system/no-reach-in-selectors": "error",
        "design-system/no-rebuilt-primitives": "error",
        "design-system/no-template-classname": "error",
        "design-system/prefer-shorthand": "error",
        "design-system/primitive-naming": "error",
        // outtrue's own list, and cmdk, which src/components/ui/command.tsx wraps.
        "design-system/wrapped-libraries": [
          "error",
          {
            libraries: [
              "@base-ui/react",
              "@base-ui-components/react",
              "@radix-ui/",
              "radix-ui",
              "@headlessui/react",
              "@ark-ui/react",
              "react-aria-components",
              "cmdk",
            ],
          },
        ],
        // Beyond recommended: components read Tier 2 colour tokens only (decision 128), and
        // a style object holds no fixed value. Each token holds its own dark value, so a
        // dark: colour at a call site goes around it.
        "design-system/no-theme-overrides": "error",
        "design-system/semantic-tokens-only": "error",
        "design-system/no-inline-style": "error",
        // What @shadcn/lint caught and outtrue doesn't (decision 130).
        "design-gaps/no-arbitrary-values": "error",
        "design-gaps/no-style-elements": "error",
        "design-gaps/no-unknown-classes": "error",
        "design-gaps/require-static-classes": "error",
        "design-system/one-way-imports": [
          "error",
          { layers: ["src/components/ui", "src/components", "src/app"] },
        ],
      },
    },
    {
      // The one outtrue rule that reads shadcn's source: each file in src/components/ui
      // has its line in the component index, and each line there still has its file.
      files: ["src/components/ui/**"],
      rules: {
        "design-system/index-in-sync": ["error", { index: "src/components/INDEX.md" }],
      },
    },
    {
      // Rules that need TypeScript's types, from tsrs-lint when `npm run lint` passes
      // --type-aware: a promise nobody awaits (postgres.js 4, #457, will reject a
      // statement sent after its transaction ends), an async function where a plain
      // callback goes, and a switch that misses a case. Not typescript-eslint's presets:
      // tried Nov 18, 2026, their 164 findings were noise but for one.
      files: ["**/*.{ts,tsx,mts}"],
      rules: {
        "typescript/no-floating-promises": "error",
        "typescript/no-misused-promises": "error",
        "typescript/await-thenable": "error",
        "typescript/switch-exhaustiveness-check": [
          "error",
          { considerDefaultExhaustiveForUnions: true },
        ],
      },
    },
    {
      files: ["src/**"],
      rules: {
        "local/db-boundaries": ["error", ...dbBoundaries],
        "local/restricted-syntax": ["error", nestedSql, joinedInPlace, computedImport],
      },
    },
    {
      files: ["src/**"],
      excludeFiles: [
        "src/lib/http-client/moxfield.ts",
        "src/lib/http-client/scryfall-transport.ts",
        "src/lib/moxfield/deck.ts",
      ],
      rules: { "no-restricted-imports": ["error", TRANSPORT_IMPORTS] },
    },
    {
      files: ["src/lib/moxfield/deck.ts"],
      rules: { "no-restricted-imports": ["error", NETWORK_IMPORTS] },
    },
    {
      // Scryfall's transport sends through Node's network modules too (decision 139).
      files: ["src/lib/http-client/scryfall-transport.ts"],
      rules: { "no-restricted-imports": ["error", { patterns: [MOXFIELD_IMPORT] }] },
    },
    {
      // All of src is server code but a module that starts with "use client", where
      // local/restricted-globals allows the bare fetch of our own routes and nothing else
      // (decision 136).
      files: ["src/**"],
      excludeFiles: ["src/lib/http-client/index.ts"],
      rules: {
        "local/restricted-globals": [
          "error",
          ...["fetch", "XMLHttpRequest", "EventSource", "navigator.sendBeacon"].map((name) => ({
            name,
            message: FETCH_MESSAGE,
          })),
        ],
      },
    },
    {
      files: ["src/{lib,db,imports}/**"],
      excludeFiles: ["src/db/staging.ts"],
      rules: {
        "local/restricted-syntax": ["error", nestedSql, joinedInPlace, ownStaging, computedImport],
      },
    },
    {
      files: ["src/imports/**"],
      excludeFiles: ["src/imports/command.ts"],
      rules: {
        "no-restricted-properties": [
          "error",
          ...["argv", "exit", "exitCode"].map((property) => ({
            object: "process",
            property,
            message: COMMAND_MESSAGE,
          })),
        ],
        // This replaces the src/** rule here, so the transport's imports are spread in.
        "no-restricted-imports": [
          "error",
          {
            paths: [
              { name: "node:util", importNames: ["parseArgs"], message: COMMAND_MESSAGE },
              { name: "postgres", message: COMMAND_MESSAGE },
              ...TRANSPORT_IMPORTS.paths,
            ],
            patterns: [
              { group: ["@/db/client", "**/db/client"], message: COMMAND_MESSAGE },
              ...TRANSPORT_IMPORTS.patterns,
            ],
          },
        ],
      },
    },
    {
      files: [PAGE_FILES],
      rules: {
        "local/restricted-syntax": [
          "error",
          nestedSql,
          joinedInPlace,
          computedImport,
          ...pageExports,
        ],
      },
    },
    {
      files: ["test/**/*.test.{ts,tsx}"],
      rules: { "local/restricted-syntax": ["error", nestedSql, joinedInPlace, testExports] },
    },
    {
      // #377: a test that checks only an exit code (oxlint-local-rules.mjs).
      files: ["test/**"],
      rules: { "local/exit-code-only": "error" },
    },
  ],
});
