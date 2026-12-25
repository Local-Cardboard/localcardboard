import { defineConfig } from "oxlint";
import {
  at,
  computedImport,
  pageExports,
  restrictedImports,
  syntax,
  testExports,
  type ImportBans,
} from "./tools/lint/oxlint-shared.ts";

const stagingSql = String.raw`/CREATE\s+TEMP(ORARY)?\s+TABLE\s+IF\s+NOT\s+EXISTS|^\s*COPY\s/`;
const ownStaging = {
  selector: `:matches(Literal[value=${stagingSql}], TemplateElement[value.raw=${stagingSql}])`,
  message:
    "Stage rows through apps/api/src/db/staging.ts: createStaging makes the tables, and the run's stager fills them (COPY on Postgres, inserts on PGlite).",
};

const FETCH_MESSAGE =
  "Fetch through createHttpClient (apps/api/src/lib/http-client/index.ts): it sends our User-Agent and Accept header and keeps to the rate limits.";

const NETWORK_MESSAGE =
  "Send through createHttpClient (apps/api/src/lib/http-client/index.ts), or to Moxfield through getMoxfieldDeck (apps/api/src/lib/moxfield/deck.ts): Node's network modules stay in the transports, apps/api/src/lib/http-client/moxfield.ts and scryfall-transport.ts.";
const NETWORK_IMPORTS: ImportBans = {
  paths: ["http", "https", "http2", "tls", "net", "undici"]
    .flatMap((name) => [name, `node:${name}`])
    .map((name) => ({ name, message: NETWORK_MESSAGE })),
  patterns: [{ group: ["undici/**"], message: NETWORK_MESSAGE }],
};
const MOXFIELD_IMPORTS: ImportBans = {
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
const COMMAND_IMPORTS: ImportBans = {
  paths: [
    { name: "node:util", importNames: ["parseArgs"], message: COMMAND_MESSAGE },
    { name: "postgres", message: COMMAND_MESSAGE },
  ],
  patterns: [{ group: ["@/db/client", "**/db/client"], message: COMMAND_MESSAGE }],
};

// The rehearsal checker reads import history and arrivals together to detect missed deliveries.
const deliveryCheck = "apps/api/src/tools/check-stock.ts";
const dbBoundaries = [
  {
    allowed: ["apps/api/src/db/schema.ts", "apps/api/src/db/import-run.ts", deliveryCheck],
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
    allowed: ["apps/api/src/db/schema.ts", "apps/api/src/db/stock.ts", deliveryCheck],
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

// Website-specific JS plugins (@shadcn/lint and apps/web/scripts/ds-rules.ts) live in
// apps/web/oxlint.config.ts so linting apps/api and root files never loads them.
export default defineConfig({
  plugins: ["typescript", "import"],
  jsPlugins: ["./tools/lint/oxlint-local-rules.mjs"],
  categories: { correctness: "off" },
  env: { browser: true, node: true, es2024: true },
  options: { reportUnusedDisableDirectives: "warn" },
  ignorePatterns: [
    ".agents/skills/**",
    ".claude/skills/**",
    ".claude/worktrees/**",
    "**/.next/**",
    "**/out/**",
    "build/**",
    "apps/*/build/**",
    "**/coverage/**",
    "apps/api/drizzle/**",
    "next-env.d.ts",
  ],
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
      files: ["apps/api/src/**", "tools/**"],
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
      files: ["apps/api/src/app/**/{page,layout,template,default}.tsx"],
      rules: { "local/restricted-syntax": syntax(computedImport, ...pageExports) },
    },
    {
      files: ["apps/api/test/**/*.test.{ts,tsx}"],
      rules: { "local/restricted-syntax": syntax(testExports) },
    },
    {
      files: ["apps/api/test/**"],
      rules: { "local/exit-code-only": "error" },
    },
  ],
});
