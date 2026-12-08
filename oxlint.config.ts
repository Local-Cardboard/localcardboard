import { defineConfig } from "oxlint";

const nestedSql = {
  selector:
    "TaggedTemplateExpression[tag.name='sql'] > TemplateLiteral > CallExpression CallExpression",
  message:
    "Name a piece before putting it inside a query: build the value list or condition as a const first.",
};

const joinedInPlace = {
  selector:
    "TemplateLiteral > CallExpression[callee.property.name='join'][callee.object.type!='Identifier'][callee.object.type!='MemberExpression']",
  message: "Name the list before joining it inside a template literal: build it as a const first.",
};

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
const UI_SDK_MESSAGE =
  "Import a ui-sdk component from its own React entry, @ui-sdk/react/<name>: not the package root, ui-sdk's own @ui-sdk/core/internal, or another framework's package.";
const UI_SDK_IMPORTS = {
  paths: [{ name: "@ui-sdk/react", message: UI_SDK_MESSAGE }],
  patterns: [
    {
      group: ["core/internal", "vue", "svelte", "solid", "web"].flatMap((name) => [
        `@ui-sdk/${name}`,
        `@ui-sdk/${name}/**`,
      ]),
      message: UI_SDK_MESSAGE,
    },
  ],
};
// One no-restricted-imports option from several, as an override's option replaces the
// option of an override before it.
type ImportBans = {
  paths: { name: string; importNames?: string[]; message: string }[];
  patterns: { group: string[]; allowTypeImports?: boolean; message: string }[];
};
const LOCAL_SOCKET_FILES = ["src/db/search/daemon-connection.ts"];

const restrictedImports = (...bans: ImportBans[]): ImportBans => ({
  paths: bans.flatMap((ban) => ban.paths),
  patterns: bans.flatMap((ban) => ban.patterns),
});
const computedImport = {
  selector: "ImportExpression[source.type!='Literal']",
  message: "Import a module by its name written out, so lint can check what it is.",
};

const stagingSql = String.raw`/CREATE\s+TEMP(ORARY)?\s+TABLE\s+IF\s+NOT\s+EXISTS|^\s*COPY\s/`;
const ownStaging = {
  selector: `:matches(Literal[value=${stagingSql}], TemplateElement[value.raw=${stagingSql}])`,
  message:
    "Stage rows through src/db/staging.ts: createStaging makes the tables, and the run's stager fills them (COPY on Postgres, inserts on PGlite).",
};

const COMMAND_MESSAGE =
  "Go through runImportCommand (src/imports/command.ts): it reads the flags, gives the job its import handle, and prints a failed run as one line and exits 1.";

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
    under: ["src/db/search/", "src/app/"],
    allowed: ["src/db/search/dev-stock.ts", "src/app/prototypes/"],
    properties: [
      { object: "cardPrinting", property: "contentWarning" },
      { object: "cardPrinting", property: "missingSince" },
    ],
    sqlPattern: String.raw`\bcontent_warning\b|(?<!card_set"?\."?)\bmissing_since\b`,
    message: "Check whether a printing is shown through isShown (src/db/shown-printings.ts).",
  },
  {
    under: ["src/db/search/", "src/app/"],
    allowed: ["src/db/search/dev-stock.ts", "src/app/prototypes/"],
    properties: [{ object: "shop", property: "listed" }],
    sqlPattern: String.raw`(?:\b(?:WHERE|AND|OR|NOT)\s+(?:[A-Za-z_"]+\.)?"?listed"?\b|\bshop"?\."?listed\b)`,
    message: "Filter listed shops through countedShops (src/db/shops.ts).",
  },
  {
    under: ["src/app/", "src/components/"],
    allowed: ["src/app/prototypes/"],
    properties: [
      { object: "cardSet", property: "iconSvgUri" },
      { object: "cardSymbol", property: "svgUri" },
    ],
    sqlPattern: String.raw`\b(?:icon_svg_uri|svg_uri)\b`,
    message:
      "Show set and card symbols from our own copy, never Scryfall's icon_svg_uri or svg_uri links (Scryfall redraws them).",
  },
  {
    under: ["src/db/search/"],
    allowed: [
      "src/db/search/tags.ts",
      "src/db/search/fields.ts",
      "src/db/search/card-printings.ts",
      "src/db/search/joke-printings.ts",
      "src/db/search/sets.ts",
      "src/db/search/closed-sql.ts",
    ],
    properties: [{ object: "cardPrinting", property: "oracleId" }],
    sqlPattern: String.raw`\boracle_id\b`,
    message:
      "Key a card through cardKey, cardKeyOf, isOfCard or isOfCards (src/db/shown-printings.ts): a reversible card whose sides are different cards has no oracle ID, so its key is the printing's own ID (decision 47).",
  },
];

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
  "ExportNamedDeclaration > ExportSpecifier > Identifier.exported",
]
  .map((path) => `${path}[name!=/^(default|${NEXT_EXPORTS})$/]`)
  .concat(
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

const CN_IMPORTS = { cn: "@/lib/cn", "@/lib/utils": "@/lib/cn" };

const PROTOTYPE_ONLY = "has no look and is for src/app/prototypes/ only";
const PROTOTYPE_PARTS = Object.fromEntries(
  [
    ["ButtonBase", "Button"],
    ["CommandRoot", "Command"],
    ["CommandField", "CommandInput"],
    ["CommandItems", "CommandList"],
    ["CommandSection", "CommandGroup"],
    ["CommandRow", "CommandItem"],
    ["DialogBackdrop", "DialogContent, which renders its own overlay"],
    ["DialogPopup", "DialogContent"],
    ["PopoverPortal", "PopoverContent, which renders its own portal and positioner"],
    ["PopoverPositioner", "PopoverContent, which renders its own portal and positioner"],
    ["PopoverPopup", "PopoverContent"],
  ].map(([part, styled]) => [part, `${styled} (${part} ${PROTOTYPE_ONLY})`]),
);
const OWN_OVERLAY = {
  DialogOverlay:
    "DialogContent, which renders its own overlay (DialogOverlay is for src/components/ui/dialog.tsx only)",
};

function composed(required: (string | string[])[], otherParts: string[]) {
  return [...required, [required[0]!, ...otherParts].flat()];
}
const COMPOSITION_PARTS = {
  Dialog: composed(
    [["DialogContent", "DialogPopup"], "DialogTitle"],
    [
      "DialogBackdrop",
      "DialogClose",
      "DialogDescription",
      "DialogFooter",
      "DialogHeader",
      "DialogOverlay",
      "DialogPortal",
      "DialogTrigger",
    ],
  ),
  Drawer: composed(
    ["DrawerContent", "DrawerTitle"],
    [
      "DrawerClose",
      "DrawerDescription",
      "DrawerFooter",
      "DrawerHeader",
      "DrawerOverlay",
      "DrawerPortal",
      "DrawerSwipeHandle",
      "DrawerTrigger",
    ],
  ),
  Popover: composed(
    [["PopoverContent", "PopoverPopup"], "PopoverTrigger"],
    ["PopoverDescription", "PopoverHeader", "PopoverPortal", "PopoverPositioner", "PopoverTitle"],
  ),
  Tooltip: composed(["TooltipTrigger", "TooltipContent"], ["TooltipProvider"]),
  Command: composed(
    ["CommandInput", "CommandList"],
    [
      "CommandDialog",
      "CommandEmpty",
      "CommandField",
      "CommandGroup",
      "CommandItem",
      "CommandItems",
      "CommandRoot",
      "CommandRow",
      "CommandSection",
      "CommandSeparator",
      "CommandShortcut",
    ],
  ),
  Combobox: composed(
    [["ComboboxInput", "ComboboxChips", "ComboboxTrigger"], "ComboboxContent", "ComboboxList"],
    [
      "ComboboxChip",
      "ComboboxChipsInput",
      "ComboboxCollection",
      "ComboboxEmpty",
      "ComboboxGroup",
      "ComboboxItem",
      "ComboboxLabel",
      "ComboboxSeparator",
      "ComboboxValue",
    ],
  ),
  InputGroup: composed(
    [["InputGroupInput", "InputGroupTextarea"], "InputGroupAddon"],
    ["InputGroupButton", "InputGroupText"],
  ),
};

const LAYERS = { layers: ["src/components/ui", "src/components", "src/app"] };

export default defineConfig({
  plugins: ["typescript", "react", "jsx-a11y", "import"],
  jsPlugins: [
    { name: "design-system", specifier: "outtrue" },
    "./oxlint-design-rules.mjs",
    // Next's rules from Next's own plugin: Oxlint's nextjs plugin lacks one of them and
    // misses or adds findings in three (decision 95).
    { name: "next-plugin", specifier: "@next/eslint-plugin-next" },
    "./oxlint-local-rules.mjs",
  ],
  categories: { correctness: "off" },
  env: { browser: true, node: true, es2024: true },
  options: { reportUnusedDisableDirectives: "warn" },
  settings: { "design-system": { primitives: ["src/components/ui", "@ui-sdk/react/"] } },
  ignorePatterns: [
    ".agents/skills/**",
    ".claude/skills/**",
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
      // its CLI writes it (decision 89): these rules hold the pages that use it, and the
      // next block holds the primitives themselves.
      files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
      excludeFiles: ["src/components/ui/**"],
      rules: {
        "design-system/complete-composition": [
          "error",
          { parts: COMPOSITION_PARTS, primitives: ["src/components/ui"] },
        ],
        "design-system/icon-button-label": ["error", { components: ["Button", "ButtonBase"] }],
        "design-system/known-tokens": "error",
        "design-system/layout-only-classname": "error",
        "design-system/no-deprecated": [
          "error",
          { imports: CN_IMPORTS, components: { ...PROTOTYPE_PARTS, ...OWN_OVERLAY } },
        ],
        "design-system/no-duplicate-primitives": "error",
        "design-system/no-important": "error",
        "design-system/no-raw-values": "error",
        "design-system/no-reach-in-selectors": "error",
        "design-system/no-rebuilt-primitives": "error",
        "design-system/no-template-classname": "error",
        "design-system/prefer-shorthand": "error",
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
        "design-system/no-theme-overrides": "error",
        "design-system/semantic-tokens-only": "error",
        "design-system/no-inline-style": "error",
        "design-gaps/no-arbitrary-values": "error",
        "design-gaps/no-style-elements": "error",
        "design-gaps/no-unknown-classes": "error",
        "design-gaps/require-static-classes": "error",
        "design-system/one-way-imports": ["error", LAYERS],
      },
    },
    {
      files: ["src/components/ui/**"],
      rules: {
        "design-system/index-in-sync": ["error", { index: "src/components/INDEX.md" }],
        "design-system/classname-passthrough": "error",
        "design-system/closed-variants": "error",
        "design-system/no-boolean-variants": "error",
        "design-system/primitive-naming": "error",
        "design-system/one-way-imports": ["error", LAYERS],
        "design-system/no-deprecated": [
          "error",
          { imports: CN_IMPORTS, components: { ...PROTOTYPE_PARTS, ...OWN_OVERLAY } },
        ],
      },
    },
    {
      files: ["src/components/ui/dialog.tsx"],
      rules: {
        "design-system/no-deprecated": [
          "error",
          { imports: CN_IMPORTS, components: PROTOTYPE_PARTS },
        ],
      },
    },
    {
      files: ["src/app/prototypes/**"],
      rules: {
        "design-system/no-deprecated": ["error", { imports: CN_IMPORTS, components: OWN_OVERLAY }],
      },
    },
    {
      files: ["src/{app,components}/**"],
      excludeFiles: ["src/components/ui/**"],
      rules: {
        "design-gaps/tooltip-text-only": "error",
        "design-gaps/list-parts": "error",
        "design-gaps/palette-focus-outline": "error",
        "design-gaps/input-text-only": "error",
        "design-gaps/unaltered-card-image": "error",
        "design-gaps/reduced-motion-animation": "error",
        "design-gaps/no-card-on-muted": "error",
      },
    },
    {
      files: ["src/app/**"],
      rules: { "design-gaps/forced-colors-shadows": "error" },
    },
    {
      files: ["src/{app,components}/**"],
      excludeFiles: ["src/components/ui/**", "src/app/prototypes/**"],
      rules: {
        "react/no-array-index-key": "error",
        "design-gaps/card-uses-shadow-not-border": "error",
        "design-gaps/overflow-needs-overscroll-contain": "error",
      },
    },
    {
      files: ["src/app/api/**", "src/db/**/*-endpoint.ts"],
      rules: {
        "local/api-response-cache-control": "error",
      },
    },
    {
      files: ["src/app/**"],
      excludeFiles: ["src/app/prototypes/**"],
      rules: { "design-gaps/no-hand-rolled-widgets": "error" },
    },
    {
      files: ["src/app/prototypes/search-palette/**"],
      rules: {
        "design-gaps/palette-type-roles": "error",
        "design-gaps/palette-motion-tokens": "error",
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
        "local/no-bare-pipe": "error",
        "local/restricted-syntax": ["error", nestedSql, joinedInPlace, computedImport],
        "local/scryfall-image-links": "error",
        "local/public-env": "error",
        "design-gaps/card-shape": "error",
      },
    },
    {
      files: ["src/**"],
      excludeFiles: [
        "src/lib/http-client/moxfield.ts",
        "src/lib/http-client/scryfall-transport.ts",
        "src/lib/moxfield/deck.ts",
        ...LOCAL_SOCKET_FILES,
      ],
      rules: {
        "no-restricted-imports": ["error", restrictedImports(TRANSPORT_IMPORTS, UI_SDK_IMPORTS)],
      },
    },
    {
      files: ["src/lib/http-client/moxfield.ts"],
      rules: { "no-restricted-imports": ["error", UI_SDK_IMPORTS] },
    },
    {
      files: ["src/lib/moxfield/deck.ts"],
      rules: {
        "no-restricted-imports": ["error", restrictedImports(NETWORK_IMPORTS, UI_SDK_IMPORTS)],
      },
    },
    {
      files: LOCAL_SOCKET_FILES,
      rules: {
        "no-restricted-imports": [
          "error",
          restrictedImports({ paths: [], patterns: [MOXFIELD_IMPORT] }, UI_SDK_IMPORTS),
        ],
      },
    },
    {
      files: ["src/lib/http-client/scryfall-transport.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictedImports({ paths: [], patterns: [MOXFIELD_IMPORT] }, UI_SDK_IMPORTS),
        ],
      },
    },
    {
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
        // This replaces the src/** rule here, so its imports are added in.
        "no-restricted-imports": [
          "error",
          restrictedImports(
            {
              paths: [
                { name: "node:util", importNames: ["parseArgs"], message: COMMAND_MESSAGE },
                { name: "postgres", message: COMMAND_MESSAGE },
              ],
              patterns: [{ group: ["@/db/client", "**/db/client"], message: COMMAND_MESSAGE }],
            },
            TRANSPORT_IMPORTS,
            UI_SDK_IMPORTS,
          ),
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
      files: ["test/**"],
      rules: { "local/exit-code-only": "error" },
    },
  ],
});
