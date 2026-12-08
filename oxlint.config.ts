import next from "@next/eslint-plugin-next";
import { defineConfig } from "oxlint";

// Each rule named in a list, at one level.
const at = (level: "error" | "warn", rules: string) =>
  Object.fromEntries(
    rules
      .trim()
      .split(/\s+/)
      .map((rule) => [rule, level]),
  );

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

// local/restricted-syntax's option for a file, as an override's option replaces the
// option of an override before it.
type Selector = { selector: string; message: string };
const syntax = (...more: Selector[]): ["error", ...Selector[]] => [
  "error",
  nestedSql,
  joinedInPlace,
  ...more,
];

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
const MOXFIELD_IMPORTS = {
  paths: [],
  patterns: [
    {
      group: ["**/moxfield", "**/moxfield.*"],
      message:
        "Call Moxfield through getMoxfieldDeck (src/lib/moxfield/deck.ts): it keeps calls more than a second apart and stops after a 429.",
      allowTypeImports: true,
    },
  ],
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
type ImportBans = {
  paths: { name: string; importNames?: string[]; message: string }[];
  patterns: { group: string[]; allowTypeImports?: boolean; message: string }[];
};

// One no-restricted-imports rule from several bans, ui-sdk's always among them, as an
// override's option replaces the option of an override before it.
const restrictedImports = (...bans: ImportBans[]): ["error", ImportBans] => [
  "error",
  {
    paths: [...bans, UI_SDK_IMPORTS].flatMap((ban) => ban.paths),
    patterns: [...bans, UI_SDK_IMPORTS].flatMap((ban) => ban.patterns),
  },
];

// The files that send to Moxfield or Scryfall themselves, or to the search daemon's local
// socket, and the bans each keeps. Everywhere else in src keeps all of them.
const TRANSPORTS: Record<string, ImportBans[]> = {
  "src/lib/http-client/moxfield.ts": [],
  "src/lib/moxfield/deck.ts": [NETWORK_IMPORTS],
  "src/lib/http-client/scryfall-transport.ts": [MOXFIELD_IMPORTS],
  "src/db/search/daemon-connection.ts": [MOXFIELD_IMPORTS],
};

const COMMAND_MESSAGE =
  "Go through runImportCommand (src/imports/command.ts): it reads the flags, gives the job its import handle, and prints a failed run as one line and exits 1.";
const COMMAND_IMPORTS = {
  paths: [
    { name: "node:util", importNames: ["parseArgs"], message: COMMAND_MESSAGE },
    { name: "postgres", message: COMMAND_MESSAGE },
  ],
  patterns: [{ group: ["@/db/client", "**/db/client"], message: COMMAND_MESSAGE }],
};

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
const deprecated = (components: Record<string, string>): ["error", object] => [
  "error",
  { imports: CN_IMPORTS, components },
];

// The parts each composable primitive needs, as outtrue's complete-composition reads
// them: a | between parts that stand in for one another, and last the parts that may sit
// under it, its first part among them.
function composed(required: string, others: string) {
  const parts = required.split(" ").map((part) => (part.includes("|") ? part.split("|") : part));
  return [...parts, [required.split(" ")[0]!.split("|"), others.split(" ")].flat()];
}
const COMPOSITION_PARTS = {
  Dialog: composed(
    "DialogContent|DialogPopup DialogTitle",
    "DialogBackdrop DialogClose DialogDescription DialogFooter DialogHeader DialogOverlay DialogPortal DialogTrigger",
  ),
  Drawer: composed(
    "DrawerContent DrawerTitle",
    "DrawerClose DrawerDescription DrawerFooter DrawerHeader DrawerOverlay DrawerPortal DrawerSwipeHandle DrawerTrigger",
  ),
  Popover: composed(
    "PopoverContent|PopoverPopup PopoverTrigger",
    "PopoverDescription PopoverHeader PopoverPortal PopoverPositioner PopoverTitle",
  ),
  Tooltip: composed("TooltipTrigger TooltipContent", "TooltipProvider"),
  Command: composed(
    "CommandInput CommandList",
    "CommandDialog CommandEmpty CommandField CommandGroup CommandItem CommandItems CommandRoot CommandRow CommandSection CommandSeparator CommandShortcut",
  ),
  Combobox: composed(
    "ComboboxInput|ComboboxChips|ComboboxTrigger ComboboxContent ComboboxList",
    "ComboboxChip ComboboxChipsInput ComboboxCollection ComboboxEmpty ComboboxGroup ComboboxItem ComboboxLabel ComboboxSeparator ComboboxValue",
  ),
  InputGroup: composed(
    "InputGroupInput|InputGroupTextarea InputGroupAddon",
    "InputGroupButton InputGroupText",
  ),
};

const CODE = "**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}";
const UI = "src/components/ui/**";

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
    ...Object.fromEntries(
      Object.entries(next.configs["core-web-vitals"].rules ?? {}).map(([rule, level]) => [
        rule.replace("@next/next/", "next-plugin/"),
        level,
      ]),
    ),
    ...at(
      "error",
      `no-array-constructor
      typescript/ban-ts-comment typescript/no-duplicate-enum-values
      typescript/no-empty-object-type typescript/no-explicit-any
      typescript/no-extra-non-null-assertion typescript/no-misused-new typescript/no-namespace
      typescript/no-non-null-asserted-optional-chain typescript/no-require-imports
      typescript/no-this-alias typescript/no-unnecessary-type-constraint
      typescript/no-unsafe-declaration-merging typescript/no-unsafe-function-type
      typescript/no-wrapper-object-types typescript/prefer-as-const
      typescript/prefer-namespace-keyword typescript/triple-slash-reference
      react/error-boundaries react/globals react/immutability
      react/preserve-manual-memoization react/purity react/refs react/rules-of-hooks
      react/set-state-in-effect react/set-state-in-render react/static-components
      react/use-memo react/display-name react/jsx-key react/jsx-no-comment-textnodes
      react/jsx-no-duplicate-props react/jsx-no-undef react/no-children-prop
      react/no-danger-with-children react/no-direct-mutation-state react/no-find-dom-node
      react/no-is-mounted react/no-render-return-value react/no-string-refs
      react/no-unescaped-entities react/require-render-return`,
    ),
    ...at(
      "warn",
      `no-unused-vars import/no-anonymous-default-export
      jsx-a11y/aria-props jsx-a11y/aria-proptypes jsx-a11y/aria-unsupported-elements
      jsx-a11y/role-has-required-aria-props jsx-a11y/role-supports-aria-props
      react/exhaustive-deps react/incompatible-library react/unsupported-syntax`,
    ),
    "no-unused-expressions": [
      "warn",
      { allowShortCircuit: false, allowTaggedTemplates: false, allowTernary: false },
    ],
    "jsx-a11y/alt-text": ["warn", { elements: ["img"], img: ["Image"] }],
    "local/restricted-syntax": syntax(),
  },
  overrides: [
    {
      files: ["**/*.{ts,tsx,mts,cts}"],
      rules: {
        ...at("error", "no-var prefer-rest-params prefer-spread"),
        "prefer-const": ["error", { destructuring: "any", ignoreReadBeforeAssign: false }],
      },
    },
    {
      files: [CODE],
      rules: {
        "design-system/one-way-imports": [
          "error",
          { layers: ["src/components/ui", "src/components", "src/app"] },
        ],
        "design-system/no-deprecated": deprecated({ ...PROTOTYPE_PARTS, ...OWN_OVERLAY }),
      },
    },
    {
      // outtrue (decision 130). src/components/ui is left out, shadcn's own source as
      // its CLI writes it (decision 89): these rules hold the pages that use it, and the
      // next block holds the primitives themselves.
      files: [CODE],
      excludeFiles: [UI],
      rules: {
        ...at(
          "error",
          `design-system/known-tokens design-system/layout-only-classname
          design-system/no-duplicate-primitives design-system/no-important
          design-system/no-raw-values design-system/no-reach-in-selectors
          design-system/no-rebuilt-primitives design-system/no-template-classname
          design-system/prefer-shorthand design-system/no-theme-overrides
          design-system/semantic-tokens-only design-system/no-inline-style
          design-gaps/no-style-elements design-gaps/no-unknown-classes`,
        ),
        "design-system/complete-composition": [
          "error",
          { parts: COMPOSITION_PARTS, primitives: ["src/components/ui"] },
        ],
        "design-system/icon-button-label": ["error", { components: ["Button", "ButtonBase"] }],
        "design-system/wrapped-libraries": [
          "error",
          {
            libraries: `@base-ui/react @base-ui-components/react @radix-ui/ radix-ui
              @headlessui/react @ark-ui/react react-aria-components cmdk`.split(/\s+/),
          },
        ],
      },
    },
    {
      files: [UI],
      rules: {
        ...at(
          "error",
          `design-system/classname-passthrough design-system/closed-variants
          design-system/no-boolean-variants design-system/primitive-naming`,
        ),
        "design-system/index-in-sync": ["error", { index: "src/components/INDEX.md" }],
      },
    },
    {
      files: ["src/components/ui/dialog.tsx"],
      rules: { "design-system/no-deprecated": deprecated(PROTOTYPE_PARTS) },
    },
    {
      files: ["src/app/prototypes/**"],
      rules: { "design-system/no-deprecated": deprecated(OWN_OVERLAY) },
    },
    {
      files: ["src/{app,components}/**"],
      excludeFiles: [UI],
      rules: at(
        "error",
        "design-gaps/tooltip-text-only design-gaps/input-text-only design-gaps/unaltered-card-image",
      ),
    },
    {
      files: ["src/{app,components}/**"],
      excludeFiles: [UI, "src/app/prototypes/**"],
      rules: at("error", "react/no-array-index-key design-gaps/no-hand-rolled-widgets"),
    },
    {
      files: ["src/app/prototypes/search-palette/**"],
      rules: { "design-gaps/palette-type-roles": "error" },
    },
    {
      files: ["src/app/api/**", "src/db/**/*-endpoint.ts"],
      rules: { "local/api-response-cache-control": "error" },
    },
    {
      // Rules that need TypeScript's types, from tsrs-lint when `npm run lint` passes
      // --type-aware: a promise nobody awaits (postgres.js 4, #457, will reject a
      // statement sent after its transaction ends), an async function where a plain
      // callback goes, and a switch that misses a case. Not typescript-eslint's presets:
      // tried Nov 18, 2026, their 164 findings were noise but for one.
      files: ["**/*.{ts,tsx,mts}"],
      rules: {
        ...at(
          "error",
          "typescript/no-floating-promises typescript/no-misused-promises typescript/await-thenable",
        ),
        "typescript/switch-exhaustiveness-check": [
          "error",
          { considerDefaultExhaustiveForUnions: true },
        ],
      },
    },
    {
      files: ["src/**"],
      rules: {
        ...at("error", "local/no-bare-pipe local/scryfall-image-links local/public-env"),
        "local/db-boundaries": ["error", ...dbBoundaries],
        "local/restricted-syntax": syntax(computedImport),
      },
    },
    {
      files: ["src/**"],
      excludeFiles: Object.keys(TRANSPORTS),
      rules: {
        "no-restricted-imports": restrictedImports(NETWORK_IMPORTS, MOXFIELD_IMPORTS),
      },
    },
    ...Object.entries(TRANSPORTS).map(([file, bans]) => ({
      files: [file],
      rules: { "no-restricted-imports": restrictedImports(...bans) },
    })),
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
      rules: { "local/restricted-syntax": syntax(ownStaging, computedImport) },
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
        "no-restricted-imports": restrictedImports(
          COMMAND_IMPORTS,
          NETWORK_IMPORTS,
          MOXFIELD_IMPORTS,
        ),
      },
    },
    {
      files: ["src/app/**/{page,layout,template,default}.tsx"],
      rules: { "local/restricted-syntax": syntax(computedImport, ...pageExports) },
    },
    {
      files: ["test/**/*.test.{ts,tsx}"],
      rules: { "local/restricted-syntax": syntax(testExports) },
    },
    {
      files: ["test/**"],
      rules: { "local/exit-code-only": "error" },
    },
  ],
});
