import dns, { type LookupOptions } from "node:dns";
import { syncBuiltinESMExports } from "node:module";

// No test sends to Scryfall, MTGJSON or Moxfield. Every connection Node's network
// modules open by a host name looks it up first, fetch's included: node:http, node:https,
// node:net, node:tls, node:http2 and undici.
//
// It runs in each worker, through test/refuse-scryfall.ts, and in every Node process a
// test starts with its environment, before anything else: vitest.config.ts puts it in
// NODE_OPTIONS, through test/refuse-scryfall-preload.mjs, so a script with a fetch of its
// own, such as `node -e "fetch(…)"`, or a command that sends past the client, is refused
// too. Node loads it there by itself, before tsx or any other loader, so it imports only
// Node's own modules by name, and the pace by its file's path.
const pace: string = "../src/lib/http-client/scryfall-pace.ts";
const { isScryfall } = (await import(pace)) as typeof import("@/lib/http-client/scryfall-pace");

export const REFUSES = Symbol.for("localcardboard.refuses-scryfall");
export const REFUSAL = "Not sent: no test sends to Scryfall (apps/api/test/refuse-scryfall.ts)";
export const MTGJSON_REFUSAL =
  "Not sent: no test sends to MTGJSON (apps/api/test/refuse-scryfall.ts)";
export const MOXFIELD_REFUSAL =
  "Not sent: no test sends to Moxfield (apps/api/test/refuse-scryfall.ts)";

const isAt = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

export function refusalFor(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  if (isScryfall(url)) return REFUSAL;
  const host = new URL(url).hostname.replace(/\.+$/, "");
  if (isAt(host, "mtgjson.com")) return MTGJSON_REFUSAL;
  return isAt(host, "moxfield.com") ? MOXFIELD_REFUSAL : undefined;
}

// A stand-in server is reached through a lookup of its own, so it still answers.
const refusedHost = (hostname: string) => refusalFor(`http://${hostname}/`);

function notLookedUp(hostname: string, refusal: string): Error {
  process.stderr.write(`refuse-scryfall: not looked up: ${hostname}\n`);
  return Object.assign(new Error(refusal), { code: "ENOTFOUND", hostname });
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string) => void;

const realLookup = dns.lookup;
if (!(REFUSES in realLookup)) {
  const refusingLookup = (hostname: string, ...rest: unknown[]) => {
    const refusal = refusedHost(hostname);
    if (!refusal) return (realLookup as (...args: unknown[]) => void)(hostname, ...rest);
    const done = rest.at(-1) as LookupCallback;
    process.nextTick(() => done(notLookedUp(hostname, refusal), ""));
  };
  // Node's own marks on it, as the one that has util.promisify give an address and family.
  for (const mark of Object.getOwnPropertySymbols(realLookup)) {
    Object.defineProperty(refusingLookup, mark, Object.getOwnPropertyDescriptor(realLookup, mark)!);
  }
  dns.lookup = Object.assign(refusingLookup, {
    [REFUSES]: true,
  }) as unknown as typeof dns.lookup;
}

const realPromisedLookup = dns.promises.lookup;
if (!(REFUSES in realPromisedLookup)) {
  const refusingLookup = (hostname: string, options?: LookupOptions | number) => {
    const refusal = refusedHost(hostname);
    return refusal
      ? Promise.reject(notLookedUp(hostname, refusal))
      : realPromisedLookup(hostname, options as LookupOptions);
  };
  dns.promises.lookup = Object.assign(refusingLookup, {
    [REFUSES]: true,
  }) as typeof dns.promises.lookup;
}

// So that code importing lookup by name gets the refusing one too.
syncBuiltinESMExports();
