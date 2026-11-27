import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

// oxlint.config.ts holds every import to the shared code the Scryfall and MTGJSON
// imports share: HTTP through createHttpClient, the command line through
// runImportCommand, staging through src/db/staging.ts.

const HTTP = expect.stringContaining(
  "Fetch through createHttpClient (src/lib/http-client/index.ts)",
);
const NETWORK = expect.stringContaining(
  "Node's network modules stay in the transports, src/lib/http-client/moxfield.ts and scryfall-transport.ts",
);
const TRANSPORT = expect.stringContaining(
  "(src/lib/moxfield/deck.ts): it keeps calls more than a second apart",
);
const COMPUTED = expect.stringContaining("Import a module by its name written out");
const COMMAND = expect.stringContaining("Go through runImportCommand (src/imports/command.ts)");
const STAGING = expect.stringContaining("Stage rows through src/db/staging.ts");

const globalFetch = [
  'export const get = () => fetch("https://api.scryfall.com/sets");',
  // The way a second client would copy http-client/index.ts.
  "export const pick = (options: { fetch?: typeof fetch }) => options.fetch ?? fetch;",
  'export const get = () => globalThis.fetch("https://mtgjson.com/api/v5/Meta.json");',
];
// The global fetch reached through a global object: Node's global, a chain of them, a
// TypeScript wrapper, a computed member, destructuring, a const that keeps one.
const throughGlobalObject = [
  'export const get = () => global.fetch("https://api.scryfall.com/sets");',
  'export const get = () => global["fetch"]("https://api.scryfall.com/sets");',
  'export const get = () => window.window.fetch("https://api.scryfall.com/sets");',
  'export const get = () => globalThis.self["fetch"]("https://api.scryfall.com/sets");',
  'export const get = () => self[`fetch`]("https://api.scryfall.com/sets");',
  'export const get = () => (window.window as Window).fetch("https://api.scryfall.com/sets");',
  'export const get = () => globalThis!.fetch("https://api.scryfall.com/sets");',
  "export const { fetch } = globalThis;",
  "export const { fetch: get } = global;",
  "export const { window: { fetch: get } } = globalThis;",
  "export const take = (to: { fetch?: unknown }) => ({ fetch: to.fetch } = window);",
  "export const pick = ({ fetch: get } = self.window) => get;",
  'const g = globalThis;\nexport const get = () => g.fetch("https://api.scryfall.com/sets");',
  'const g = window as Window;\nexport const get = () => g["fetch"]("https://api.scryfall.com/sets");',
  "const g = globalThis;\nconst w = g.window;\nexport const { fetch } = w;",
  'const { window: w } = globalThis;\nexport const get = () => w.fetch("https://api.scryfall.com/sets");',
  'const g = globalThis?.window;\nexport const get = () => g.fetch("https://api.scryfall.com/sets");',
  'const { window: w = window } = window;\nexport const get = () => w.fetch("https://api.scryfall.com/sets");',
  'export const { "fetch": get } = globalThis;',
  // A choice whose every side is a global object.
  'const root = typeof window === "undefined" ? global : window;\nexport const get = () => root.fetch("https://api.scryfall.com/sets");',
  'const g = window ?? globalThis;\nexport const get = () => g.fetch("https://api.scryfall.com/sets");',
  'export const get = () => (self || window).fetch("https://api.scryfall.com/sets");',
  'export const get = (a: boolean, b: boolean) => (a ? window : b ? self : globalThis.window).fetch("x");',
  "export const { fetch } = typeof window === 'undefined' ? global : (window as Window);",
];
// Requests the browser sends without fetch could go anywhere, so lint refuses them in all
// of src, our own routes included.
const otherRequests = [
  'export const get = () => {\n  const request = new XMLHttpRequest();\n  request.open("GET", "https://api.scryfall.com/sets");\n  request.send();\n};',
  'export const events = () => new EventSource("https://api.scryfall.com/sets");',
  'export const events = () => new EventSource("/api/suggest?q=bolt");',
  'export const events = () => new window.EventSource("https://api.scryfall.com/sets");',
  'export const beacon = () => navigator.sendBeacon("https://api.scryfall.com/sets");',
  'export const beacon = () => navigator.sendBeacon("/api/suggest?q=bolt");',
  'export const beacon = () => globalThis.window.navigator["sendBeacon"]("/api/suggest");',
  "export const { sendBeacon } = navigator;",
  "export const { navigator: { sendBeacon: beacon } } = window;",
  'const n = navigator;\nexport const beacon = () => n.sendBeacon("https://api.scryfall.com/sets");',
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
  // A const that keeps a global object but takes something else from it, and a
  // parameter of the same name.
  "const holder = globalThis as { gate?: number };\nexport const gate = () => holder.gate;",
  "const g = globalThis;\nexport const call = (g: { fetch: () => void }) => g.fetch();\nexport const all = g;",
  // The rest of navigator, and a sendBeacon that isn't the browser's.
  "export const copy = (text: string) => navigator.clipboard.writeText(text);",
  "const n = window.navigator;\nexport const agent = () => n.userAgent;",
  "export const send = (navigator: { sendBeacon: (url: string) => boolean }) => navigator.sendBeacon('x');",
  // A default the value never needs, a key with a dot in it, and defaults that read the
  // const they set.
  'const { client = window } = { client: { fetch: () => Promise.resolve("cached") } };\nexport const load = () => client.fetch();',
  'const globals = globalThis as Record<string, unknown>;\nexport const on = () => globals["navigator.sendBeacon"];',
  "const { window: w = w } = window;\nexport const name = () => w.name;",
  "const { window: { window: w } = w } = window;\nexport const name = () => w.name;",
  // A choice with another value on one side, which may never hold the global; one whose
  // test alone is a global object; and one between two different globals.
  'const cached = { fetch: () => Promise.resolve("cached") };\nconst g = typeof window === "undefined" ? cached : window;\nexport const load = () => g.fetch();',
  "export const load = (cached?: { fetch: () => void }) => (cached ?? window).fetch();",
  "export const load = (cached: { fetch: () => void }) => (window || cached).fetch();",
  "export const load = (a: { fetch: () => void }, b: { fetch: () => void }) => (window ? a : b).fetch();",
  'const n = self.window ? navigator : globalThis;\nexport const beacon = () => n.sendBeacon("x");',
];
const localFetch = 'export const get = () => fetch("http://127.0.0.1:3000/");';
// Next runs a page, layout, template and default, and a route handler, on the server.
const pageFetch = ["fetch", "globalThis.fetch"].map(
  (call) =>
    `export default async function Page() {\n  await ${call}("https://api.scryfall.com/sets");\n  return null;\n}`,
);
const pages = [
  "src/app/page.tsx",
  "src/app/layout.tsx",
  "src/app/decks/template.tsx",
  "src/app/decks/default.tsx",
];
const routeFetch = ["fetch", "globalThis.fetch"].map(
  (call) => `export const GET = () => ${call}("https://api.scryfall.com/sets");`,
);
// Server code beside a page: a server action, a module a page imports, a server component.
const serverModules = [
  { path: "src/app/decks/actions.ts", directive: '"use server";\n' },
  { path: "src/app/decks/read-deck.ts", directive: "" },
  { path: "src/components/shop-stock.tsx", directive: "" },
];
// A module that starts with "use client" runs in the browser, where createHttpClient
// can't, and calls our own routes with the bare fetch: an address of one slash and a
// path. Anything else could send the player's browser to Scryfall's API.
const clientModules = ["src/components/name-search.tsx", "src/app/decks/deck-form.tsx"];
const USE_CLIENT = '"use client";\n';
const ownRoutes = [
  'export const suggest = () => fetch("/api/suggest?q=bolt");',
  "export const suggest = (q: string) => fetch(`/api/suggest?q=${q}`);",
  'export const suggest = (signal: AbortSignal) => fetch("/api/suggest?q=bolt", { signal });',
];
const otherAddresses = [
  'export const get = () => fetch("https://api.scryfall.com/sets");',
  "export const get = (id: string) => fetch(`https://api.scryfall.com/cards/${id}`);",
  // A second slash or a backslash starts another host, and a tab or newline is dropped.
  'export const get = () => fetch("//api.scryfall.com/sets");',
  'export const get = () => fetch("/\\\\api.scryfall.com/sets");',
  'export const get = () => fetch("/\\t/api.scryfall.com/sets");',
  "export const get = (path: string) => fetch(`/${path}`);",
  "export const get = (url: string) => fetch(url);",
  "export const get = fetch;",
  'export const suggest = () => window.fetch("/api/suggest?q=bolt");',
];
const BARE_FETCH = expect.stringContaining(
  'Browser code, in a module that starts with "use client", calls the bare fetch with one of our own routes',
);
const ownCommandLine = [
  'import { parseArgs } from "node:util";\nparseArgs({ options: {} });',
  'import { connectForImport } from "@/db/client";\nconnectForImport();',
  'import { connectForImport } from "../db/client";\nconnectForImport();',
  'import postgres from "postgres";\npostgres("postgres:///x");',
  "export const path = process.argv[2];",
  'console.error("failed");\nprocess.exit(1);',
  "process.exitCode = 1;",
];
const commandLine =
  'import { parseArgs } from "node:util";\nparseArgs({ options: {} });\nprocess.exit(1);';
const restOfUtil = 'import { styleText } from "node:util";\nconsole.log(styleText("red", "x"));';
const ownStaging = [
  "export const make = (name: string) => sql.raw(`CREATE TEMPORARY TABLE IF NOT EXISTS ${name} (key text)`);",
  'export const make = () => sql.raw("CREATE TEMP TABLE IF NOT EXISTS staged (key text)");',
  "export const fill = (client: Sql, name: string) => client`COPY ${client(name)} (key) FROM STDIN`;",
];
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
const computedImport =
  'const name = ["node", "https"].join(":");\nexport const load = () => import(name);';
const transport = [
  'import * as moxfield from "@/lib/http-client/moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "@/lib/http-client/moxfield.js";\nexport const transport = moxfield;',
  'import { moxfieldDeckId } from "../http-client/moxfield";\nexport const id = moxfieldDeckId;',
  'import { moxfieldDeckId } from "../http-client/moxfield.ts";\nexport const id = moxfieldDeckId;',
  // As http-client/index.ts, beside the transport, would write it.
  'import * as moxfield from "./moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "./moxfield.ts";\nexport const transport = moxfield;',
  'export const load = () => import("@/lib/http-client/moxfield");',
  'export const load = () => import("@/lib/http-client/moxfield.js");',
  'export const load = () => import("./moxfield");',
  // A ./ segment inside the path names the same file.
  'import * as moxfield from "@/lib/http-client/./moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "././moxfield";\nexport const transport = moxfield;',
  'import * as moxfield from "../http-client/./moxfield";\nexport const transport = moxfield;',
];
const transportTypes =
  'import type { MoxfieldAnswer } from "@/lib/http-client/moxfield";\nexport type Answer = MoxfieldAnswer;';
// The folder src/lib/moxfield/ is not the transport.
const moxfieldFolder =
  'import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";\nexport const read = readMoxfieldDeck;';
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
const workTable = [
  "export const work = sql`",
  "  CREATE TEMPORARY TABLE price_grouped ON COMMIT DROP AS SELECT 1`;",
  'export const note = "a copy of each stock line";',
].join("\n");

const cases = [
  ...globalFetch.flatMap((code) => [
    { path: "src/lib/mtgjson/files.ts", code },
    { path: "src/imports/prices.ts", code },
    { path: "src/tools/scryfall-search.ts", code },
  ]),
  ...pages.flatMap((path) => pageFetch.map((code) => ({ path, code }))),
  ...routeFetch.map((code) => ({ path: "src/app/api/search/route.ts", code })),
  ...serverModules.flatMap(({ path, directive }) =>
    globalFetch.map((code) => ({ path, code: directive + code })),
  ),
  ...throughGlobalObject.flatMap((code) => [
    { path: "src/lib/mtgjson/files.ts", code },
    { path: "src/imports/prices.ts", code },
  ]),
  ...otherRequests.flatMap((code) => [
    { path: "src/lib/mtgjson/files.ts", code },
    { path: "src/imports/prices.ts", code },
  ]),
  ...clientModules.flatMap((path) =>
    [...ownRoutes, ...otherAddresses, ...throughGlobalObject, ...otherRequests].map((code) => ({
      path,
      code: USE_CLIENT + code,
    })),
  ),
  ...ownRoutes.map((code) => ({ path: "src/components/shop-stock.tsx", code })),
  ...otherFetch.map((code) => ({ path: "src/lib/scryfall/search.ts", code })),
  { path: "src/lib/http-client/index.ts", code: localFetch },
  { path: "src/tools/dev-server.ts", code: localFetch },
  ...ownCommandLine.map((code) => ({ path: "src/imports/stock.ts", code })),
  { path: "src/imports/command.ts", code: commandLine },
  { path: "src/imports/prices.ts", code: restOfUtil },
  ...ownStaging.map((code) => ({ path: "src/db/prices.ts", code })),
  { path: "src/db/prices.ts", code: workTable },
  { path: "src/db/staging.ts", code: ownStaging[2]! },
  ...outsideTransport.flatMap((path) =>
    [...networkImports, computedImport, ...transport, transportTypes, moxfieldFolder].map(
      (code) => ({
        path,
        code,
      }),
    ),
  ),
  ...networkImports.map((code) => ({ path: "src/lib/http-client/moxfield.ts", code })),
  ...networkImports.map((code) => ({ path: "src/lib/moxfield/deck.ts", code })),
  ...transport.map((code) => ({ path: "src/lib/moxfield/deck.ts", code })),
  ...[...networkImports, ...transport].map((code) => ({
    path: "src/lib/http-client/scryfall-transport.ts",
    code,
  })),
];
const results = await lintAs(cases);

// What linting the text as that file's says, one finding a line.
function errors(path: string, code: string): string[] {
  const n = cases.findIndex((one) => one.path === path && one.code === code);
  return results[n]!.map((finding) => finding.text);
}

describe("HTTP from the server code", () => {
  it.each(globalFetch)("refuses the global fetch outside createHttpClient: %s", (code) => {
    expect(errors("src/lib/mtgjson/files.ts", code)).toEqual([HTTP]);
    expect(errors("src/imports/prices.ts", code)).toEqual([HTTP]);
    expect(errors("src/tools/scryfall-search.ts", code)).toEqual([HTTP]);
  });

  it.each(pages)("refuses it in %s, which Next runs on the server", (path) => {
    for (const code of pageFetch) expect(errors(path, code), code).toEqual([HTTP]);
  });

  it("refuses it in a route handler", () => {
    for (const code of routeFetch) {
      expect(errors("src/app/api/search/route.ts", code), code).toEqual([HTTP]);
    }
  });

  it.each(serverModules)("refuses it in $path, server code beside the pages", (module) => {
    for (const code of globalFetch) {
      expect(errors(module.path, module.directive + code), code).toEqual([HTTP]);
    }
  });

  it.each(throughGlobalObject)("refuses it through a global object: %s", (code) => {
    expect(errors("src/lib/mtgjson/files.ts", code)).toEqual([HTTP]);
    expect(errors("src/imports/prices.ts", code)).toEqual([HTTP]);
  });

  it.each(otherRequests)("refuses the browser's other requests: %s", (code) => {
    expect(errors("src/lib/mtgjson/files.ts", code)).toEqual([HTTP]);
    expect(errors("src/imports/prices.ts", code)).toEqual([HTTP]);
  });

  it.each(clientModules)("allows %s, starting with use client, our own routes", (path) => {
    for (const code of ownRoutes) expect(errors(path, USE_CLIENT + code), code).toEqual([]);
  });

  it.each(clientModules)("refuses %s, starting with use client, any other fetch", (path) => {
    for (const code of [...otherAddresses, ...throughGlobalObject, ...otherRequests]) {
      expect(errors(path, USE_CLIENT + code), code).toEqual([BARE_FETCH]);
    }
  });

  it("refuses our own routes in server code", () => {
    for (const code of ownRoutes) {
      expect(errors("src/components/shop-stock.tsx", code), code).toEqual([HTTP]);
    }
  });

  it("refuses it in the tools, a local page included", () => {
    expect(errors("src/tools/dev-server.ts", localFetch)).toEqual([HTTP]);
  });

  it.each(otherFetch)("allows a fetch that isn't the global one, and its type: %s", (code) => {
    expect(errors("src/lib/scryfall/search.ts", code)).toEqual([]);
  });

  it("allows it in createHttpClient", () => {
    expect(errors("src/lib/http-client/index.ts", localFetch)).toEqual([]);
  });
});

describe("Moxfield's transport", () => {
  it.each(outsideTransport)("refuses Node's network modules in %s", (path) => {
    for (const code of networkImports) expect(errors(path, code), code).toEqual([NETWORK]);
  });

  it.each(outsideTransport)("refuses an import() lint can't read in %s", (path) => {
    expect(errors(path, computedImport)).toEqual([COMPUTED]);
  });

  it.each(outsideTransport)("refuses the transport in %s, but not its types", (path) => {
    for (const code of transport) expect(errors(path, code), code).toEqual([TRANSPORT]);
    expect(errors(path, transportTypes)).toEqual([]);
    expect(errors(path, moxfieldFolder)).toEqual([]);
  });

  it("allows Node's network modules in the transport alone", () => {
    for (const code of networkImports) {
      expect(errors("src/lib/http-client/moxfield.ts", code), code).toEqual([]);
      expect(errors("src/lib/moxfield/deck.ts", code), code).toEqual([NETWORK]);
    }
  });

  it("allows the transport in getMoxfieldDeck's module", () => {
    for (const code of transport) expect(errors("src/lib/moxfield/deck.ts", code)).toEqual([]);
  });

  it("allows Node's network modules in Scryfall's transport, but not Moxfield's transport", () => {
    const scryfall = "src/lib/http-client/scryfall-transport.ts";
    for (const code of networkImports) expect(errors(scryfall, code), code).toEqual([]);
    for (const code of transport) expect(errors(scryfall, code), code).toEqual([TRANSPORT]);
  });
});

describe("an import's command line", () => {
  it.each(ownCommandLine)("refuses one of its own: %s", (code) => {
    expect(errors("src/imports/stock.ts", code)).toEqual([COMMAND]);
  });

  it("allows it in runImportCommand", () => {
    expect(errors("src/imports/command.ts", commandLine)).toEqual([]);
  });

  it("allows the rest of node:util", () => {
    expect(errors("src/imports/prices.ts", restOfUtil)).toEqual([]);
  });
});

describe("staging", () => {
  it.each(ownStaging)("refuses a staging table or COPY of its own: %s", (code) => {
    expect(errors("src/db/prices.ts", code)).toEqual([STAGING]);
  });

  it("allows a work table a merge makes and drops, and the word copy in text", () => {
    expect(errors("src/db/prices.ts", workTable)).toEqual([]);
  });

  it("allows both in src/db/staging.ts", () => {
    expect(errors("src/db/staging.ts", ownStaging[2]!)).toEqual([]);
  });
});
