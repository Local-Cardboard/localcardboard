import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

// Each probe is a file Oxlint lints with oxlint.config.ts, and what it must find there:
// for each finding in order, a piece of its rule and message ("local(db-boundaries) Read
// and write stock ..."), and nothing when the file passes. A probe that sets `only` is
// held to the findings of the rules it matches. Every probe is linted in one run first.
type Piece = string | RegExp;
interface Probe {
  path: string;
  code: string;
  finds: Piece[];
  verdict: "refuses" | "allows";
  only?: RegExp;
}

// One probe for each code at each path, all finding the same.
function probes(
  paths: string | string[],
  codes: string[],
  finds: Piece[] = [],
  options: { only?: RegExp } = {},
): Probe[] {
  const verdict = finds.length > 0 ? "refuses" : "allows";
  return [paths]
    .flat()
    .flatMap((path) => codes.map((code) => ({ path, code, finds, verdict, ...options }) as const));
}

const rule = (name: string) => new RegExp(`^${name.replace(/[()]/g, "\\$&")}`);
const inSql = (text: string) =>
  `export const q = (sql: (s: TemplateStringsArray) => unknown) => sql\`${text}\`;`;

const APP = "src/app/probe.tsx";
const COMPOSITE = "src/components/shop-stock.tsx";
const APP_MODULE = "src/app/shops/read-shops.ts";

const IMPORT_RUN = "Record import runs through runImport (src/db/import-run.ts)";
const PRICES = "Read and write market prices through src/db/prices.ts";
const STOCK = "Read and write stock through src/db/stock.ts";
const PACE = "Take and give back the Moxfield call slot through src/lib/moxfield/pace.ts";
const SHOWN = "Check whether a printing is shown through isShown (src/db/shown-printings.ts)";
const SHOPS = "Filter listed shops through countedShops (src/db/shops.ts)";
const CARD_KEY = "Key a card through cardKey, cardKeyOf, isOfCard or isOfCards";
const STAGING = "Stage rows through src/db/staging.ts";
const PAGE_EXPORTS = "A page or layout exports only what Next reads";

const importRunBypass = [
  'import { importRun } from "@/db/schema";\nexport const table = importRun;',
  'import { importStatus as st } from "../db/schema";\nexport const status = st;',
  'import * as schema from "@/db/schema";\nexport const table = schema.importRun;',
  'import * as schema from "@/db/schema";\nconst { importRun } = schema;\nexport const table = importRun;',
  'export { importRun } from "@/db/schema";',
  inSql("SELECT * FROM import_run"),
];
const priceBypass = [
  'import { cardPrice } from "@/db/schema";\nexport const table = cardPrice;',
  'import * as schema from "@/db/schema";\nexport const table = schema.cardPrice;',
  'import * as schema from "@/db/schema";\nconst { cardPrice } = schema;\nexport const table = cardPrice;',
  'export { cardPrice } from "@/db/schema";',
  'export const q = () => "SELECT price FROM card_price";',
];
const stockBypass = [
  'import { stockLine } from "@/db/schema";\nexport const table = stockLine;',
  'import * as schema from "@/db/schema";\nconst dbSchema = schema;\nexport const table = dbSchema.stockLine;',
  'export { stockLine } from "@/db/schema";',
  "export const q = (db: { query: { stockLine: unknown } }) => db.query.stockLine;",
  inSql("DELETE FROM stock_line"),
  'import { stockArrival } from "@/db/schema";\nexport const table = stockArrival;',
  'import { droppedStockLine } from "@/db/schema";\nexport const table = droppedStockLine;',
  inSql("TRUNCATE stock_arrival"),
  inSql("DELETE FROM dropped_stock_line"),
];
const paceBypass = [
  'import { moxfieldPace } from "@/db/schema";\nexport const table = moxfieldPace;',
  'import * as schema from "@/db/schema";\nexport const table = schema.moxfieldPace;',
  'export { moxfieldPace } from "@/db/schema";',
  "export const q = (db: { query: { moxfieldPace: unknown } }) => db.query.moxfieldPace;",
  inSql("UPDATE moxfield_pace SET blocked_until = NULL"),
];
const shownBypass = [
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting.missingSince;',
  'import { cardPrinting } from "@/db/schema";\nconst { contentWarning } = cardPrinting;\nexport const check = () => contentWarning;',
  'import { cardPrinting as cp } from "@/db/schema";\nexport const check = () => cp.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nconst p = cardPrinting;\nexport const check = () => p.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting["contentWarning"];',
  'import * as schema from "@/db/schema";\nexport const check = () => schema.cardPrinting.contentWarning;',
  inSql("WHERE content_warning IS NULL"),
  inSql("WHERE missing_since IS NULL"),
];
const shopBypass = [
  'import { shop } from "@/db/schema";\nexport const check = () => shop.listed;',
  'import { shop } from "@/db/schema";\nconst { listed } = shop;\nexport const check = () => listed;',
  'import { shop as s } from "@/db/schema";\nexport const check = () => s.listed;',
  'import * as schema from "@/db/schema";\nexport const check = () => schema.shop.listed;',
  inSql("WHERE listed"),
  inSql("WHERE shop.listed"),
];
const cardKeyBypass = [
  'import { cardPrinting } from "@/db/schema";\nexport const key = () => cardPrinting.oracleId;',
  'import { cardPrinting as cp } from "@/db/schema";\nexport const key = () => cp.oracleId;',
  'import * as schema from "@/db/schema";\nexport const key = () => schema.cardPrinting.oracleId;',
  'import { cardPrinting } from "@/db/schema";\nconst { oracleId } = cardPrinting;\nexport const key = () => oracleId;',
  inSql("SELECT DISTINCT oracle_id FROM card_printing"),
];
const cardKeyOwners = [
  "src/db/search/tags.ts",
  "src/db/search/card-printings.ts",
  "src/db/search/sets.ts",
  "src/db/shown-printings.ts",
];

const boundaries: Probe[] = [
  ...probes("src/imports/stock.ts", importRunBypass, [IMPORT_RUN]),
  ...probes("src/db/search/prices.ts", priceBypass, [PRICES]),
  ...probes("src/db/search/stock.ts", stockBypass, [STOCK]),
  ...probes(["src/lib/moxfield/gate.ts", "src/imports/scryfall.ts"], paceBypass, [PACE]),
  ...probes(
    "src/lib/reexport.ts",
    ['export * from "@/db/schema";'],
    [IMPORT_RUN, PRICES, STOCK, PACE],
  ),
  ...probes(["src/db/search/flags.ts", APP_MODULE], shownBypass, [SHOWN]),
  ...probes(["src/db/search/shops.ts", APP_MODULE], shopBypass, [SHOPS]),
  ...probes("src/db/search/colors.ts", cardKeyBypass, [CARD_KEY]),
  // The owning modules, and the exceptions each boundary names.
  ...probes("src/db/import-run.ts", [importRunBypass[0]!, importRunBypass[5]!]),
  ...probes("src/db/schema.ts", ['export const t = "import_run card_price stock_line";']),
  ...probes("src/lib/moxfield/pace.ts", [paceBypass[0]!, paceBypass[4]!]),
  ...probes("src/db/prices.ts", [priceBypass[0]!, priceBypass[4]!]),
  ...probes("src/db/stock.ts", [stockBypass[0]!, stockBypass[4]!]),
  ...probes("src/db/shown-printings.ts", [shownBypass[0]!]),
  ...probes("src/db/shops.ts", [shopBypass[0]!]),
  ...probes("src/db/search/dev-stock.ts", [shownBypass[1]!, shopBypass[0]!]),
  ...probes("src/db/search/card-printings.ts", [
    'import { cardSet } from "@/db/schema";\nexport const check = () => cardSet.missingSince;',
    inSql("WHERE card_set.missing_since IS NULL"),
    inSql('WHERE "card_set"."missing_since" IS NULL'),
  ]),
  ...probes("src/app/cards/view.ts", [
    "export const read = (props: { stockLine: string }) => props.stockLine;",
  ]),
  ...probes("src/db/search/shops.ts", [
    'import { shop } from "@/db/schema";\nexport const table = shop;\nexport const check = (shop: { listed: boolean }) => shop.listed;',
  ]),
  ...probes("src/db/search/side-by-side.ts", [
    "export const message = (label: string) => `${label} is listed twice`;",
  ]),
  ...probes("src/imports/prices.ts", ["// logged in import_run\nexport const ok = 1;"]),
  ...probes(cardKeyOwners, [cardKeyBypass[0]!, cardKeyBypass[4]!]),
  ...probes("src/db/search/colors.ts", [
    'import { tagging } from "@/db/schema";\nexport const key = () => tagging.oracleId;',
    "export const word = { oracleid: (value: string) => value };",
  ]),
  // Where another restricted-syntax option holds the same file.
  ...probes(
    "src/db/prices.ts",
    ['export const make = () => "CREATE TEMP TABLE IF NOT EXISTS staged (key text)";'],
    [STAGING],
  ),
  ...probes(
    "src/app/cards/page.tsx",
    [
      'export const extra = 1;\nexport default function Page() { return "SELECT * FROM stock_line"; }',
    ],
    [PAGE_EXPORTS, STOCK],
  ),
];

const react: Probe[] = [
  ...probes(
    APP,
    [
      "export function Items({ items }: { items: string[] }) { return <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>; }\n",
    ],
    ["react(no-array-index-key)"],
  ),
  ...probes(APP, [
    "export function Items({ items }: { items: string[] }) { return <ul>{items.map((x) => <li key={x}>{x}</li>)}</ul>; }\n",
  ]),
];

const PAGE = "src/app/page.tsx";
const SYNTAX = { only: rule("local(restricted-syntax)") };
const TEST_EXPORTS = "A test file exports nothing";

const exportsOf: Probe[] = [
  ...probes(
    PAGE,
    [
      "export default function Page() { return null; }",
      "export const metadata = {};",
      "export async function generateMetadata() { return {}; }",
      "export const revalidate = 60;",
      "const revalidate = 60;\nexport { revalidate };",
    ],
    [],
    SYNTAX,
  ),
  ...probes(
    PAGE,
    [
      "export const probe = 1;",
      "export function probe() {}",
      "export class Probe {}",
      "export type Probe = string;",
      "export interface Probe { a: string }",
      "const value = { probe: 1 };\nexport const { probe } = value;",
      "const probe = 1;\nexport { probe };",
      "const value = 1;\nexport { value as probe };",
      'export { userAgent } from "@/lib/http-client";',
      'export * from "@/lib/http-client";',
    ],
    [PAGE_EXPORTS],
    SYNTAX,
  ),
  ...probes("src/app/layout.tsx", ["export const probe = 1;"], [PAGE_EXPORTS], SYNTAX),
  ...probes(
    "test/stock.test.ts",
    [
      "export const probe = 1;",
      "export default {};",
      "export type Probe = string;",
      'export * from "./helper";',
    ],
    [TEST_EXPORTS],
    SYNTAX,
  ),
  ...probes("test/db.ts", ["export const probe = 1;"], [], SYNTAX),
];

const HTTP = "Fetch through createHttpClient (src/lib/http-client/index.ts)";
const BARE_FETCH =
  'Browser code, in a module that starts with "use client", calls the bare fetch with one of our own routes';
const NETWORK =
  "Node's network modules stay in the transports, src/lib/http-client/moxfield.ts and scryfall-transport.ts";
const TRANSPORT = "(src/lib/moxfield/deck.ts): it keeps calls more than a second apart";
const COMMAND = "Go through runImportCommand (src/imports/command.ts)";
const USE_CLIENT = '"use client";\n';

const globalFetch = [
  'export const get = () => fetch("https://api.example.invalid/sets");',
  "export const pick = (options: { fetch?: typeof fetch }) => options.fetch ?? fetch;",
  'export const get = () => globalThis.fetch("https://mtgjson.com/api/v5/Meta.json");',
];
const throughGlobalObject = [
  'export const get = () => global.fetch("https://api.example.invalid/sets");',
  'export const get = () => global["fetch"]("https://api.example.invalid/sets");',
  'export const get = () => window.window.fetch("https://api.example.invalid/sets");',
  'export const get = () => globalThis.self["fetch"]("https://api.example.invalid/sets");',
  'export const get = () => self[`fetch`]("https://api.example.invalid/sets");',
  'export const get = () => (window.window as Window).fetch("https://api.example.invalid/sets");',
  'export const get = () => globalThis!.fetch("https://api.example.invalid/sets");',
  "export const { fetch } = globalThis;",
  "export const { fetch: get } = global;",
  "export const { window: { fetch: get } } = globalThis;",
  "export const take = (to: { fetch?: unknown }) => ({ fetch: to.fetch } = window);",
  "export const pick = ({ fetch: get } = self.window) => get;",
  'const g = globalThis;\nexport const get = () => g.fetch("https://api.example.invalid/sets");',
  'const g = window as Window;\nexport const get = () => g["fetch"]("https://api.example.invalid/sets");',
  "const g = globalThis;\nconst w = g.window;\nexport const { fetch } = w;",
  'const { window: w } = globalThis;\nexport const get = () => w.fetch("https://api.example.invalid/sets");',
  'const g = globalThis?.window;\nexport const get = () => g.fetch("https://api.example.invalid/sets");',
  'const { window: w = window } = window;\nexport const get = () => w.fetch("https://api.example.invalid/sets");',
  'export const { "fetch": get } = globalThis;',
  'const root = typeof window === "undefined" ? global : window;\nexport const get = () => root.fetch("https://api.example.invalid/sets");',
  'const g = window ?? globalThis;\nexport const get = () => g.fetch("https://api.example.invalid/sets");',
  'export const get = () => (self || window).fetch("https://api.example.invalid/sets");',
  'export const get = (a: boolean, b: boolean) => (a ? window : b ? self : globalThis.window).fetch("x");',
  "export const { fetch } = typeof window === 'undefined' ? global : (window as Window);",
];
const otherRequests = [
  'export const get = () => {\n  const request = new XMLHttpRequest();\n  request.open("GET", "https://api.example.invalid/sets");\n  request.send();\n};',
  'export const events = () => new EventSource("https://api.example.invalid/sets");',
  'export const events = () => new EventSource("/api/suggest?q=bolt");',
  'export const events = () => new window.EventSource("https://api.example.invalid/sets");',
  'export const beacon = () => navigator.sendBeacon("https://api.example.invalid/sets");',
  'export const beacon = () => navigator.sendBeacon("/api/suggest?q=bolt");',
  'export const beacon = () => globalThis.window.navigator["sendBeacon"]("/api/suggest");',
  "export const { sendBeacon } = navigator;",
  "export const { navigator: { sendBeacon: beacon } } = window;",
  'const n = navigator;\nexport const beacon = () => n.sendBeacon("https://api.example.invalid/sets");',
  'const { navigator: n } = self;\nexport const beacon = () => n.sendBeacon("/api/suggest");',
  'const { "navigator": n } = window;\nexport const beacon = () => n.sendBeacon("/api/suggest");',
  'const n = typeof window === "undefined" ? globalThis.navigator : navigator;\nexport const beacon = () => n.sendBeacon("/api/suggest");',
];
const otherFetch = [
  "export type Options = { fetch?: typeof fetch };",
  "export type Fetch = typeof globalThis.fetch;",
  "export const call = (fetch: (url: string) => void) => fetch('x');",
  "export const take = (options: { fetch?: typeof fetch }) => options.fetch;",
  "export const take = (window: { fetch: () => void }) => window.fetch;",
  "const holder = globalThis as { gate?: number };\nexport const gate = () => holder.gate;",
  "const g = globalThis;\nexport const call = (g: { fetch: () => void }) => g.fetch();\nexport const all = g;",
  "export const copy = (text: string) => navigator.clipboard.writeText(text);",
  "const n = window.navigator;\nexport const agent = () => n.userAgent;",
  "export const send = (navigator: { sendBeacon: (url: string) => boolean }) => navigator.sendBeacon('x');",
  'const { client = window } = { client: { fetch: () => Promise.resolve("cached") } };\nexport const load = () => client.fetch();',
  'const globals = globalThis as Record<string, unknown>;\nexport const on = () => globals["navigator.sendBeacon"];',
  "const { window: w = w } = window;\nexport const name = () => w.name;",
  "const { window: { window: w } = w } = window;\nexport const name = () => w.name;",
  'const cached = { fetch: () => Promise.resolve("cached") };\nconst g = typeof window === "undefined" ? cached : window;\nexport const load = () => g.fetch();',
  "export const load = (cached?: { fetch: () => void }) => (cached ?? window).fetch();",
  "export const load = (cached: { fetch: () => void }) => (window || cached).fetch();",
  "export const load = (a: { fetch: () => void }, b: { fetch: () => void }) => (window ? a : b).fetch();",
  'const n = self.window ? navigator : globalThis;\nexport const beacon = () => n.sendBeacon("x");',
];
const ownRoutes = [
  'export const suggest = () => fetch("/api/suggest?q=bolt");',
  "export const suggest = (q: string) => fetch(`/api/suggest?q=${q}`);",
  'export const suggest = (signal: AbortSignal) => fetch("/api/suggest?q=bolt", { signal });',
];
const otherAddresses = [
  'export const get = () => fetch("https://api.example.invalid/sets");',
  "export const get = (id: string) => fetch(`https://api.example.invalid/cards/${id}`);",
  // A second slash or a backslash starts another host, and a tab or newline is dropped.
  'export const get = () => fetch("//api.example.invalid/sets");',
  'export const get = () => fetch("/\\\\api.example.invalid/sets");',
  'export const get = () => fetch("/\\t/api.example.invalid/sets");',
  "export const get = (path: string) => fetch(`/${path}`);",
  "export const get = (url: string) => fetch(url);",
  "export const get = fetch;",
  'export const suggest = () => window.fetch("/api/suggest?q=bolt");',
];
const localFetch = 'export const get = () => fetch("http://127.0.0.1:3000/");';
const clientModules = ["src/components/name-search.tsx", "src/app/decks/deck-form.tsx"];

const networkImports = [
  'import { request } from "node:https";\nexport const send = request;',
  'import https from "https";\nexport const send = https.request;',
  'import { request } from "node:http";\nexport const send = request;',
  'import { connect } from "http2";\nexport const open = connect;',
  'import { connect } from "node:tls";\nexport const open = connect;',
  'import { createConnection } from "net";\nexport const open = createConnection;',
  'import { Agent } from "undici";\nexport const agent = new Agent();',
  'import Agent from "undici/lib/dispatcher/agent.js";\nexport const agent = new Agent();',
  'export { request } from "node:https";',
  'export const load = () => import("node:https");',
];
const transport = [
  'import * as moxfield from "@/lib/http-client/moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "@/lib/http-client/moxfield.js";\nexport const transport = moxfield;',
  'import { moxfieldDeckId } from "../http-client/moxfield";\nexport const id = moxfieldDeckId;',
  'import { moxfieldDeckId } from "../http-client/moxfield.ts";\nexport const id = moxfieldDeckId;',
  'import * as moxfield from "./moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "./moxfield.ts";\nexport const transport = moxfield;',
  'export const load = () => import("@/lib/http-client/moxfield");',
  'export const load = () => import("@/lib/http-client/moxfield.js");',
  'export const load = () => import("./moxfield");',
  'import * as moxfield from "@/lib/http-client/./moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "././moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "../http-client/./moxfield";\nexport const transport = moxfield;',
];
const outsideTransport = [
  "src/lib/scryfall/api.ts",
  "src/lib/http-client/index.ts",
  "src/lib/moxfield/gate.ts",
  "src/db/stock.ts",
  "src/imports/prices.ts",
  "src/imports/command.ts",
  "src/app/decks/actions.ts",
  "src/tools/dev-server.ts",
];
const ownStaging = [
  "export const make = (name: string) => sql.raw(`CREATE TEMPORARY TABLE IF NOT EXISTS ${name} (key text)`);",
  'export const make = () => sql.raw("CREATE TEMP TABLE IF NOT EXISTS staged (key text)");',
  "export const fill = (client: Sql, name: string) => client`COPY ${client(name)} (key) FROM STDIN`;",
];

const requests: Probe[] = [
  // HTTP from the server code goes through createHttpClient.
  ...probes(
    ["src/lib/mtgjson/files.ts", "src/imports/prices.ts", "src/tools/scryfall-search.ts"],
    globalFetch,
    [HTTP],
  ),
  ...probes(
    [
      "src/app/page.tsx",
      "src/app/layout.tsx",
      "src/app/decks/template.tsx",
      "src/app/decks/default.tsx",
    ],
    ["fetch", "globalThis.fetch"].map(
      (call) =>
        `export default async function Page() {\n  await ${call}("https://api.example.invalid/sets");\n  return null;\n}`,
    ),
    [HTTP],
  ),
  ...probes(
    "src/app/api/search/route.ts",
    ["fetch", "globalThis.fetch"].map(
      (call) => `export const GET = () => ${call}("https://api.example.invalid/sets");`,
    ),
    [HTTP],
  ),
  ...probes(
    "src/app/decks/actions.ts",
    globalFetch.map((code) => `"use server";\n${code}`),
    [HTTP],
  ),
  ...probes(["src/app/decks/read-deck.ts", COMPOSITE], globalFetch, [HTTP]),
  ...probes(
    ["src/lib/mtgjson/files.ts", "src/imports/prices.ts"],
    [...throughGlobalObject, ...otherRequests],
    [HTTP],
  ),
  ...probes(
    clientModules,
    ownRoutes.map((code) => USE_CLIENT + code),
  ),
  ...probes(
    clientModules,
    [...otherAddresses, ...throughGlobalObject, ...otherRequests].map((code) => USE_CLIENT + code),
    [BARE_FETCH],
  ),
  ...probes(COMPOSITE, ownRoutes, [HTTP]),
  ...probes("src/tools/dev-server.ts", [localFetch], [HTTP]),
  ...probes("src/lib/scryfall/search.ts", otherFetch),
  ...probes("src/lib/http-client/index.ts", [localFetch]),
  // Node's network modules and Moxfield's transport stay in the transports.
  ...probes(outsideTransport, networkImports, [NETWORK]),
  ...probes(
    outsideTransport,
    ['const name = ["node", "https"].join(":");\nexport const load = () => import(name);'],
    ["Import a module by its name written out"],
  ),
  ...probes(outsideTransport, transport, [TRANSPORT]),
  ...probes(outsideTransport, [
    'import type { MoxfieldAnswer } from "@/lib/http-client/moxfield";\nexport type Answer = MoxfieldAnswer;',
    'import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";\nexport const read = readMoxfieldDeck;',
  ]),
  ...probes("src/lib/http-client/moxfield.ts", networkImports),
  ...probes("src/lib/moxfield/deck.ts", networkImports, [NETWORK]),
  ...probes("src/lib/moxfield/deck.ts", transport),
  ...probes("src/lib/http-client/scryfall-transport.ts", networkImports),
  ...probes("src/lib/http-client/scryfall-transport.ts", transport, [TRANSPORT]),
  // An import reads its command line through runImportCommand.
  ...probes(
    "src/imports/stock.ts",
    [
      'import { parseArgs } from "node:util";\nparseArgs({ options: {} });',
      'import { connectForImport } from "@/db/client";\nconnectForImport();',
      'import { connectForImport } from "../db/client";\nconnectForImport();',
      'import postgres from "postgres";\npostgres("postgres:///x");',
      "export const path = process.argv[2];",
      'console.error("failed");\nprocess.exit(1);',
      "process.exitCode = 1;",
    ],
    [COMMAND],
  ),
  ...probes("src/imports/command.ts", [
    'import { parseArgs } from "node:util";\nparseArgs({ options: {} });\nprocess.exit(1);',
  ]),
  ...probes("src/imports/prices.ts", [
    'import { styleText } from "node:util";\nconsole.log(styleText("red", "x"));',
  ]),
  // Staging tables and COPY belong to src/db/staging.ts.
  ...probes("src/db/prices.ts", ownStaging, [STAGING]),
  ...probes("src/db/prices.ts", [
    'export const work = sql`\n  CREATE TEMPORARY TABLE price_grouped ON COMMIT DROP AS SELECT 1`;\nexport const note = "a copy of each stock line";',
  ]),
  ...probes("src/db/staging.ts", [ownStaging[2]!]),
];

const PICTURES = "Show a card picture from Scryfall's WebP links, thumb, grid or display";
const PUBLIC_ENV =
  "is written into the JavaScript every browser downloads, as is every NEXT_PUBLIC_ variable";
const PIPE = "Join streams with pipeline (node:stream/promises)";
const PIPE_WAY_OUT = "// oxlint-disable-next-line local/no-bare-pipe -- ";
const PIPE_FILES = ["src/lib/mtgjson/files.ts", "src/tools/scryfall-get.ts"];
// The rule reads one file, so another module's export is refused even when it is a schema.
const untracedPipe =
  'import { printingShape } from "./shapes";\nexport const strict = printingShape.pipe(printingShape);';
const ENDPOINT = "src/db/probe-endpoint.ts";
const CACHE_CONTROL = "local(api-response-cache-control)";

const srcFences: Probe[] = [
  // Scryfall's January 2027 image change takes these picture links away.
  ...probes(
    ["src/lib/scryfall/pictures.ts", "src/app/cards/read-picture.ts"],
    [
      inSql("SELECT data->'image_uris'->>'normal' FROM card_printing"),
      inSql("SELECT data->'card_faces'->0->image_uris->'large' FROM card_printing"),
      "export const q = \"SELECT data #>> '{image_uris,art_crop}' FROM card_printing\";",
      "export const q = \"SELECT jsonb_path_query(data, '$.image_uris.png') FROM card_printing\";",
      "export const picture = (card: { image_uris: Record<string, string> }) => card.image_uris.normal;",
      "export const picture = (card: { image_uris?: Record<string, string> }) => card.image_uris?.border_crop;",
      'export const picture = (imageUris: Record<string, string>) => imageUris["small"];',
      "export const picture = (card: { imageUris: Record<string, string> }) => {\n  const { large } = card.imageUris;\n  return large;\n};",
    ],
    [PICTURES],
  ),
  ...probes(
    ["src/lib/scryfall/pictures.ts", "src/app/cards/read-picture.ts"],
    [
      inSql("SELECT data->'image_uris'->>'grid', data->'image_uris'->>'thumb' FROM card_printing"),
      "export const q = \"SELECT data #>> '{image_uris,display}' FROM card_printing\";",
      "export const picture = (card: { image_uris: { grid: string } }) => card.image_uris.grid;",
      "export const size = (sizes: { normal: number; large: number }) => sizes.normal + sizes.large;",
      "export const layout = \"WHERE layout = 'normal'\";",
    ],
  ),
  // A NEXT_PUBLIC_ variable reaches every browser, so it holds no credential.
  ...probes(
    ["src/lib/maps.ts", "src/app/decks/deck-form.tsx"],
    [
      "export const key = process.env.NEXT_PUBLIC_MAPS_API_KEY;",
      'export const secret = process.env["NEXT_PUBLIC_SESSION_SECRET"];',
      "export const { NEXT_PUBLIC_GITHUB_TOKEN } = process.env;",
      "export const address = process.env.NEXT_PUBLIC_DATABASE_URL;",
      "export const password = process.env.NEXT_PUBLIC_ADMIN_PASSWORD;",
    ],
    [PUBLIC_ENV],
  ),
  ...probes(
    ["src/lib/maps.ts", "src/app/decks/deck-form.tsx"],
    [
      "export const site = process.env.NEXT_PUBLIC_SITE_URL;",
      "export const key = process.env.SCRYFALL_API_KEY;",
    ],
  ),
  // #787: a download joined to its file with .pipe() crashed the run when the source failed.
  ...probes(
    PIPE_FILES,
    [
      'import { createReadStream, createWriteStream } from "node:fs";\nexport const copy = (from: string, to: string) => createReadStream(from).pipe(createWriteStream(to));',
      'import type { Readable, Writable } from "node:stream";\nexport const save = (body: Readable | undefined, file: Writable) => body?.pipe(file);',
      'import type { Writable } from "node:stream";\nexport const save = (body: unknown, file: Writable) => (body as NodeJS.ReadableStream)["pipe"](file);',
      'import { createReadStream, createWriteStream } from "node:fs";\nexport function copy(from: string, to: string) {\n  const z = createReadStream(from);\n  return z.pipe(createWriteStream(to));\n}',
    ],
    [PIPE],
  ),
  ...probes(
    PIPE_FILES,
    [
      'import { createGunzip } from "node:zlib";\nimport type { Readable, Writable } from "node:stream";\nexport const unzip = (from: Readable, to: Writable) => from.pipe(createGunzip()).pipe(to);',
    ],
    [PIPE, PIPE],
  ),
  ...probes(PIPE_FILES, [untracedPipe], [PIPE_WAY_OUT]),
  ...probes(PIPE_FILES, [
    untracedPipe.replace("export", `${PIPE_WAY_OUT}a zod schema\nexport`),
    'import { pipeline } from "node:stream/promises";\nimport { createGunzip } from "node:zlib";\nimport type { Readable, Writable } from "node:stream";\nexport const unzip = (from: Readable, to: Writable) => pipeline(from, createGunzip(), to);',
    'import { z } from "zod";\nexport const count = z.string().trim().pipe(z.coerce.number());',
    'import { z } from "zod";\nconst text = z.string();\nconst trimmed = text.trim();\nexport const count = trimmed.pipe(z.coerce.number());',
    'import { z as zod } from "zod";\nexport const count = zod.string().pipe(zod.coerce.number());',
    'import * as z from "zod";\nexport const count = z.string().pipe(z.coerce.number());',
  ]),
  ...probes("test/moxfield-server.ts", [
    'import type { Socket } from "node:net";\nexport function join(client: Socket, upstream: Socket) {\n  client.pipe(upstream);\n  upstream.pipe(client);\n}',
  ]),
  // An API response names its Cache-Control, where the file shows its options.
  ...probes(
    [ENDPOINT, "src/app/api/probe/route.ts"],
    [
      'export const bad = () => Response.json({ error: "bad" }, { status: 400 });\n',
      "export const badNoInit = () => Response.json({ ok: true });\n",
      'export const badHeader = () => new Response("nope", { status: 400, headers: { "Content-Type": "text/plain" } });\n',
      "const headers = {};\nexport const bad = () => Response.json({ ok: true }, { headers });\n",
      'const init = { status: 400 };\nexport const bad = () => Response.json({ error: "bad" }, init);\n',
      'const init = { headers: { "Content-Type": "text/plain" } };\nexport const bad = () => new Response("nope", init);\n',
      'const headers = new Headers({ "Content-Type": "text/plain" });\nexport const bad = () => new Response("nope", { headers });\n',
      'export const bad = () => new Response("nope", { headers: new Headers() });\n',
      'const JSON_TYPE = { "Content-Type": "application/json" };\nexport const bad = () => Response.json({ ok: true }, { headers: { ...JSON_TYPE } });\n',
      'const base = { status: 400 };\nexport const bad = () => Response.json({ error: "bad" }, { ...base });\n',
    ],
    [`${CACHE_CONTROL} API responses must set an explicit Cache-Control header`],
    { only: rule(CACHE_CONTROL) },
  ),
  ...probes(
    ENDPOINT,
    [
      'export const good = () => Response.json({ error: "bad" }, { status: 400, headers: { "Cache-Control": "no-store" } });\n',
      'const headers = { "Cache-Control": "no-store" };\nexport const good = () => Response.json({ ok: true }, { headers });\n',
      'const init = { status: 400, headers: { "cache-control": "no-store" } };\nexport const good = () => Response.json({ error: "bad" }, init);\n',
      'const NO_STORE = { "Cache-Control": "no-store" };\nexport const good = () => Response.json({ ok: true }, { headers: { ...NO_STORE, "Content-Type": "application/json" } });\n',
      'const headers = new Headers({ "Cache-Control": "no-store" });\nexport const good = () => new Response("ok", { headers });\n',
      'const headers = new Headers();\nheaders.set("Cache-Control", "no-store");\nexport const good = () => new Response("ok", { headers });\n',
      "export const good = (init: ResponseInit) => Response.json({ ok: true }, init);\n",
    ],
    [],
    { only: rule(CACHE_CONTROL) },
  ),
  ...probes("src/db/helper.ts", ["export const helper = () => Response.json({ ok: true });\n"]),
];

// Name a piece before putting it in a query, everywhere lint reads.
const QUERY_FILES = [
  "src/db/prices.ts",
  "src/db/staging.ts",
  "src/lib/search/query.ts",
  "src/imports/prices.ts",
  "src/tools/stock-reads.ts",
  "src/components/search-box.tsx",
  "src/app/page.tsx",
  "src/app/api/search/route.ts",
  "test/stock.test.ts",
  "test/db.ts",
  "vitest.config.ts",
];
const namedPieces: Probe[] = [
  ...probes(
    QUERY_FILES,
    [
      "const ids = [1, 2];\nconsole.log(sql`SELECT name FROM card WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);",
    ],
    ["Name a piece before putting it inside a query"],
  ),
  ...probes(
    QUERY_FILES,
    [
      'const columns = ["name", "set"];\nconsole.log(`SELECT ${[columns[0], columns[1]].join(", ")} FROM card`);\nconsole.log(`SELECT ${columns.map((column) => column.trim()).join(", ")} FROM card`);',
    ],
    ["Name the list before joining it", "Name the list before joining it"],
  ),
  ...probes(QUERY_FILES, [
    'const columns = ["name", "set"];\nconst point = { x: 1, y: 2 };\nconsole.log(`SELECT ${columns.join(", ")} FROM card`);\nconsole.log(sql`SELECT name FROM shop WHERE ${pointSql(point)}`);',
  ]),
];

const groups = {
  "single-owner database boundaries": boundaries,
  "React's own rule on the site's code": react,
  "exports from a page, a layout or a test file": exportsOf,
  "requests, transports, commands and staging": requests,
  "src's other fences": srcFences,
  "naming a piece before putting it in a query": namedPieces,
};
const all = Object.values(groups).flat();
const results = await lintAs(all);
const found = new Map(all.map((probe, n) => [probe, results[n]!]));

for (const [name, group] of Object.entries(groups)) {
  describe(name, () => {
    it.each(group)("$verdict $path: $code", (probe) => {
      const findings = found
        .get(probe)!
        .filter(({ rule }) => probe.only?.test(rule) ?? true)
        .map(({ rule, text }) => `${rule} ${text}`);
      expect(findings).toEqual(
        probe.finds.map((piece) =>
          typeof piece === "string" ? expect.stringContaining(piece) : expect.stringMatching(piece),
        ),
      );
    });
  });
}
