import { defineConfig } from "oxlint";
import { metas } from "./apps/web/scripts/ds-system.ts";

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
    "Stage rows through apps/api/src/db/staging.ts: createStaging makes the tables, and the run's stager fills them (COPY on Postgres, inserts on PGlite).",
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
  "Fetch through createHttpClient (apps/api/src/lib/http-client/index.ts): it sends our User-Agent and Accept header and keeps to the rate limits.";

const NETWORK_MESSAGE =
  "Send through createHttpClient (apps/api/src/lib/http-client/index.ts), or to Moxfield through getMoxfieldDeck (apps/api/src/lib/moxfield/deck.ts): Node's network modules stay in the transports, apps/api/src/lib/http-client/moxfield.ts and scryfall-transport.ts.";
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
        "Call Moxfield through getMoxfieldDeck (apps/api/src/lib/moxfield/deck.ts): it keeps calls more than a second apart and stops after a 429.",
      allowTypeImports: true,
    },
  ],
};
type ImportBans = {
  paths: { name: string; importNames?: string[]; message: string }[];
  patterns: { group: string[]; allowTypeImports?: boolean; message: string }[];
};

// One no-restricted-imports rule from several bans, as an override's option replaces the
// option of an override before it.
const restrictedImports = (...bans: ImportBans[]): ["error", ImportBans] => [
  "error",
  {
    paths: bans.flatMap((ban) => ban.paths),
    patterns: bans.flatMap((ban) => ban.patterns),
  },
];

// The files that send to Moxfield or Scryfall themselves, or to the search daemon's local
// socket, and the bans each keeps. Everywhere else in src keeps all of them.
const TRANSPORTS: Record<string, ImportBans[]> = {
  "apps/api/src/lib/http-client/moxfield.ts": [],
  "apps/api/src/lib/moxfield/deck.ts": [NETWORK_IMPORTS],
  "apps/api/src/lib/http-client/scryfall-transport.ts": [MOXFIELD_IMPORTS],
  "apps/api/src/db/search/daemon-connection.ts": [MOXFIELD_IMPORTS],
};

const DEV_HTTP_SERVERS = ["apps/api/src/tools/dev-assets-server.ts"];
const HTTP_CLIENT_NAMES = ["default", "Agent", "ClientRequest", "get", "globalAgent", "request"];
const NON_HTTP_SERVER_IMPORTS: ImportBans = {
  paths: [
    ...NETWORK_IMPORTS.paths.filter((entry) => entry.name !== "http" && entry.name !== "node:http"),
    ...["http", "node:http"].map((name) => ({
      name,
      importNames: HTTP_CLIENT_NAMES,
      message: NETWORK_MESSAGE,
    })),
  ],
  patterns: NETWORK_IMPORTS.patterns,
};

const COMMAND_MESSAGE =
  "Go through runImportCommand (apps/api/src/imports/command.ts): it reads the flags, gives the job its import handle, and prints a failed run as one line and exits 1.";
const COMMAND_IMPORTS = {
  paths: [
    { name: "node:util", importNames: ["parseArgs"], message: COMMAND_MESSAGE },
    { name: "postgres", message: COMMAND_MESSAGE },
  ],
  patterns: [{ group: ["@/db/client", "**/db/client"], message: COMMAND_MESSAGE }],
};

// The delivery checker and operational watchdog read import history and arrivals together.
const deliveryCheck = "apps/api/src/tools/check-stock.ts";
const watchdogCheck = "apps/api/src/tools/watchdog.ts";
const dbBoundaries = [
  {
    allowed: [
      "apps/api/src/db/schema.ts",
      "apps/api/src/db/import-run.ts",
      deliveryCheck,
      watchdogCheck,
    ],
    symbols: ["importRun", "importStatus"],
    sqlPattern: String.raw`\bimport_run\b`,
    message:
      "Record import runs through runImport (apps/api/src/db/import-run.ts): it takes the per-source lock and logs status, counts and peak memory.",
  },
  {
    allowed: ["apps/api/src/db/schema.ts", "apps/api/src/db/prices.ts"],
    symbols: ["cardPrice"],
    sqlPattern: String.raw`\bcard_price\b`,
    message:
      "Read and write market prices through apps/api/src/db/prices.ts (marketPrice, printingMarketPrice, marketPriceMeets, printingMarketPriceMeets, applyPrices).",
  },
  {
    allowed: [
      "apps/api/src/db/schema.ts",
      "apps/api/src/db/stock.ts",
      deliveryCheck,
      watchdogCheck,
    ],
    symbols: ["stockLine", "stockArrival", "droppedStockLine"],
    sqlPattern: String.raw`\b(?:dropped_)?stock_line\b|\bstock_arrival\b`,
    message:
      "Read and write stock through apps/api/src/db/stock.ts (writeShopStock, stockSummaryOfShown, cardStock).",
  },
  {
    allowed: ["apps/api/src/db/schema.ts", "apps/api/src/db/clicks.ts"],
    symbols: ["shopClick"],
    sqlPattern: String.raw`\bshop_click\b`,
    message: "Record a player sent to a shop through apps/api/src/db/clicks.ts (recordShopClick).",
  },
  {
    allowed: ["apps/api/src/db/schema.ts", "apps/api/src/lib/moxfield/pace.ts"],
    symbols: ["moxfieldPace"],
    sqlPattern: String.raw`\bmoxfield_pace\b`,
    message:
      "Take and give back the Moxfield call slot through apps/api/src/lib/moxfield/pace.ts (claimMoxfieldSlot, finishMoxfieldSlot).",
  },
  {
    under: ["apps/api/src/db/search/", "apps/api/src/app/"],
    allowed: ["apps/api/src/db/search/dev-stock.ts"],
    properties: [
      { object: "cardPrinting", property: "contentWarning" },
      { object: "cardPrinting", property: "missingSince" },
    ],
    sqlPattern: String.raw`\bcontent_warning\b|(?<!card_set"?\."?)\bmissing_since\b`,
    message:
      "Check whether a printing is shown through isShown (apps/api/src/db/shown-printings.ts).",
  },
  {
    under: ["apps/api/src/db/search/", "apps/api/src/app/"],
    allowed: ["apps/api/src/db/search/dev-stock.ts"],
    properties: [{ object: "shop", property: "listed" }],
    sqlPattern: String.raw`(?:\b(?:WHERE|AND|OR|NOT)\s+(?:[A-Za-z_"]+\.)?"?listed"?\b|\bshop"?\."?listed\b)`,
    message: "Filter listed shops through countedShops (apps/api/src/db/shops.ts).",
  },
  {
    under: ["apps/api/src/app/"],
    properties: [
      { object: "cardSet", property: "iconSvgUri" },
      { object: "cardSymbol", property: "svgUri" },
    ],
    sqlPattern: String.raw`\b(?:icon_svg_uri|svg_uri)\b`,
    message:
      "Show set and card symbols from our own copy, never Scryfall's icon_svg_uri or svg_uri links (Scryfall redraws them).",
  },
  {
    under: ["apps/api/src/db/search/"],
    allowed: [
      "apps/api/src/db/search/tags.ts",
      "apps/api/src/db/search/card-printings.ts",
      "apps/api/src/db/search/sets.ts",
      "apps/api/src/db/search/closed-sql.ts",
    ],
    properties: [{ object: "cardPrinting", property: "oracleId" }],
    sqlPattern: String.raw`\boracle_id\b`,
    message:
      "Key a card through cardKey, cardKeyOf, isOfCard or isOfCards (apps/api/src/db/shown-printings.ts): a reversible card whose sides are different cards has no oracle ID, so its key is the printing's own ID.",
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

// What a page may change on a component, and what each .meta.ts says to do instead.
const noRestyle = {
  allow: ["layout"],
  contracts: metas.flatMap(({ meta: { component, restyle } }) =>
    restyle
      ? [
          {
            pattern: `^${component}$`,
            allow: ["layout"],
            message: `"{{className}}" is not allowed on <{{component}}>. ${restyle}`,
          },
        ]
      : [],
  ),
};
const NEW_TOKEN =
  "Only if none fits, add one to apps/web/DESIGN.md and run npm run web:theme. Never declare it in a CSS file.";

export default defineConfig({
  plugins: ["typescript", "import"],
  jsPlugins: [
    "./tools/lint/oxlint-local-rules.mjs",
    "@shadcn/lint",
    "./apps/web/scripts/ds-rules.ts",
  ],
  categories: { correctness: "off" },
  env: { browser: true, node: true, es2024: true },
  options: { reportUnusedDisableDirectives: "warn" },
  settings: {
    shadcn: {
      note: "Tailwind's own colors, text sizes, corners and shadows are removed here. Use the names in apps/web/DESIGN.md.",
    },
  },
  ignorePatterns: [".claude/worktrees/**", "apps/api/drizzle/**"],
  rules: {
    // local/ban-ts-comment, as typescript/ban-ts-comment checks TypeScript files only and
    // differs on two cases.
    ...at(
      "error",
      `no-array-constructor
      local/ban-ts-comment typescript/no-duplicate-enum-values
      typescript/no-empty-object-type typescript/no-explicit-any
      typescript/no-extra-non-null-assertion typescript/no-misused-new typescript/no-namespace
      typescript/no-non-null-asserted-optional-chain typescript/no-require-imports
      typescript/no-this-alias typescript/no-unnecessary-type-constraint
      typescript/no-unsafe-declaration-merging typescript/no-unsafe-function-type
      typescript/no-wrapper-object-types typescript/prefer-as-const
      typescript/prefer-namespace-keyword typescript/triple-slash-reference`,
    ),
    ...at("warn", "no-unused-vars import/no-anonymous-default-export"),
    "no-unused-expressions": [
      "warn",
      { allowShortCircuit: false, allowTaggedTemplates: false, allowTernary: false },
    ],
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
      files: [
        "apps/api/src/app/api/**",
        "apps/api/src/db/**/*-endpoint.ts",
        "apps/api/src/lib/**/*-endpoint.ts",
      ],
      rules: { "local/api-response-cache-control": "error" },
    },
    {
      // Rules that need TypeScript's types, from tsrs-lint when `npm run lint` passes
      // --type-aware: a promise nobody awaits (postgres.js 4, #457, will reject a
      // statement sent after its transaction ends), an async function where a plain
      // callback goes, and a switch that misses a case. Not typescript-eslint's presets:
      // tried Nov 18, 2026, their 164 findings were noise but for one.
      files: ["**/*.{ts,tsx,mts,cts}"],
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
      files: ["apps/api/src/**", "apps/web/**", "tools/**"],
      rules: {
        ...at("error", "local/no-bare-pipe local/scryfall-image-links local/public-env"),
        "local/restricted-syntax": syntax(computedImport),
      },
    },
    {
      files: ["apps/api/src/**", "tools/**"],
      rules: { "local/db-boundaries": ["error", ...dbBoundaries] },
    },
    {
      files: ["apps/web/**"],
      rules: {
        "no-restricted-imports": restrictedImports({
          paths: [
            {
              name: "cn",
              message:
                "Import cn from apps/web/lib/utils.ts. The package doesn't know our token names and drops text-title.",
            },
          ],
          patterns: [
            {
              group: [
                "@localcardboard/api",
                "@localcardboard/api/**",
                "**/../api/**",
                "**/apps/api/**",
                "**/docs/api/**",
              ],
              message: "Use @localcardboard/contracts for player API types.",
            },
            {
              group: ["drizzle-orm", "pg", "pg-copy-streams", "postgres"].flatMap((name) => [
                name,
                `${name}/**`,
              ]),
              message: "Keep database access in apps/api.",
            },
          ],
        }),
        // The design system's rules (apps/web/DESIGN.md).
        "shadcn/no-restyle": ["error", noRestyle],
        "shadcn/no-raw-colors": [
          "error",
          {
            allow: [],
            deny: ["*-white", "*-black"],
            message: `"{{className}}" isn't a color role. Closest: {{suggestions|none}}. Choose one by its job: {{tokens}}. ${NEW_TOKEN}`,
          },
        ],
        "shadcn/no-arbitrary-values": [
          "error",
          {
            message: `"{{className}}" is a one-off value. Closest: {{suggestions|none}}. Use a token or Tailwind's spacing scale. ${NEW_TOKEN}`,
          },
        ],
        ...at("error", "shadcn/no-unknown-classes shadcn/no-inline-styles"),
      },
    },
    {
      // Tests and scripts can name colors and classes.
      files: ["apps/web/{app,components}/**"],
      rules: at("error", "design/use-component design/limits design/tokens"),
    },
    {
      // Components style themselves.
      files: ["apps/web/components/ui/**"],
      rules: {
        "shadcn/no-restyle": "off",
        "shadcn/no-arbitrary-values": "off",
        "design/use-component": "off",
      },
    },
    {
      // The card modal's parts call Button as a page does.
      files: ["apps/web/components/ui/card-modal/**"],
      rules: { "shadcn/no-restyle": ["error", noRestyle] },
    },
    {
      // Shows raw colors, which have no classes.
      files: ["apps/web/app/kitchen-sink/color.tsx"],
      rules: { "shadcn/no-inline-styles": "off" },
    },
    {
      files: ["apps/api/src/**", "tools/**"],
      excludeFiles: [...Object.keys(TRANSPORTS), ...DEV_HTTP_SERVERS],
      rules: {
        "no-restricted-imports": restrictedImports(NETWORK_IMPORTS, MOXFIELD_IMPORTS),
      },
    },
    ...Object.entries(TRANSPORTS).map(([file, bans]) => ({
      files: [file],
      rules: { "no-restricted-imports": restrictedImports(...bans) },
    })),
    {
      files: DEV_HTTP_SERVERS,
      rules: {
        "no-restricted-imports": restrictedImports(NON_HTTP_SERVER_IMPORTS, MOXFIELD_IMPORTS),
      },
    },
    {
      files: ["apps/api/src/**", "tools/**"],
      excludeFiles: [
        "apps/api/src/lib/http-client/index.ts",
        // Asks only our own Photon server. The client's errors would name what a player typed.
        "apps/api/src/lib/photon.ts",
        // Posts to the alert receiver. The client only reads, follows redirects, and names the
        // address in its errors, and the receiver's address is a secret.
        "apps/api/src/lib/alert-webhook.ts",
        "apps/api/src/tools/send-stock-alerts.ts",
      ],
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
      files: ["apps/api/src/{lib,db,imports}/**"],
      excludeFiles: ["apps/api/src/db/staging.ts"],
      rules: { "local/restricted-syntax": syntax(ownStaging, computedImport) },
    },
    {
      files: ["apps/api/src/imports/**"],
      excludeFiles: ["apps/api/src/imports/command.ts"],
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
      files: [
        "apps/api/src/app/**/{page,layout,template,default}.tsx",
        "apps/web/app/**/{page,layout,template,default}.tsx",
      ],
      rules: { "local/restricted-syntax": syntax(computedImport, ...pageExports) },
    },
    {
      files: ["apps/api/test/**/*.test.{ts,tsx}"],
      rules: { "local/restricted-syntax": syntax(testExports) },
    },
    {
      files: ["apps/web/test/**/*.test.{ts,tsx}"],
      rules: { "local/restricted-syntax": syntax(computedImport, testExports) },
    },
    {
      files: ["apps/{api,web}/test/**"],
      rules: { "local/exit-code-only": "error" },
    },
  ],
});
