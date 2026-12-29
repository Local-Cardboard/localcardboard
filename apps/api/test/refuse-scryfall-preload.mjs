import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";

// Pure-JavaScript preload: runs in every Node process a test starts via NODE_OPTIONS
// before tsx or any TypeScript loader, avoiding TypeScript type-stripping and eager
// application-module imports on every child process spawn (LOC-203).
// test/refuse-scryfall-lookups.ts re-exports from here so there is one copy of the guard,
// and test/properties/tools-harness-refusals.test.ts checks SCRYFALL_ROOTS against
// src/lib/http-client/scryfall-pace.ts so the two cannot drift.

export const SCRYFALL_ROOTS = ["scryfall.com", "scryfall.io"];

export const REFUSES = Symbol.for("localcardboard.refuses-scryfall");
export const REFUSAL = "Not sent: no test sends to Scryfall (apps/api/test/refuse-scryfall.ts)";
const MTGJSON_REFUSAL = "Not sent: no test sends to MTGJSON (apps/api/test/refuse-scryfall.ts)";
const TCGPLAYER_REFUSAL = "Not sent: no test sends to TCGplayer (apps/api/test/refuse-scryfall.ts)";
const MOXFIELD_REFUSAL = "Not sent: no test sends to Moxfield (apps/api/test/refuse-scryfall.ts)";

const isAt = (host, domain) => host === domain || host.endsWith(`.${domain}`);

export function refusalFor(url) {
  if (!URL.canParse(url)) return undefined;
  const host = new URL(url).hostname.replace(/\.+$/, "");
  if (SCRYFALL_ROOTS.some((root) => isAt(host, root))) return REFUSAL;
  if (isAt(host, "mtgjson.com")) return MTGJSON_REFUSAL;
  if (isAt(host, "tcgplayer.com")) return TCGPLAYER_REFUSAL;
  return isAt(host, "moxfield.com") ? MOXFIELD_REFUSAL : undefined;
}

// A stand-in server is reached through a lookup of its own, so it still answers.
const refusedHost = (hostname) => refusalFor(`http://${hostname}/`);

function notLookedUp(hostname, refusal) {
  process.stderr.write(`refuse-scryfall: not looked up: ${hostname}\n`);
  return Object.assign(new Error(refusal), { code: "ENOTFOUND", hostname });
}

const realLookup = dns.lookup;
if (!(REFUSES in realLookup)) {
  const refusingLookup = (hostname, ...rest) => {
    const refusal = refusedHost(hostname);
    if (!refusal) return realLookup(hostname, ...rest);
    const done = rest.at(-1);
    process.nextTick(() => done(notLookedUp(hostname, refusal), ""));
  };
  // Node's own marks on it, as the one that has util.promisify give an address and family.
  for (const mark of Object.getOwnPropertySymbols(realLookup)) {
    Object.defineProperty(refusingLookup, mark, Object.getOwnPropertyDescriptor(realLookup, mark));
  }
  dns.lookup = Object.assign(refusingLookup, { [REFUSES]: true });
}

const realPromisedLookup = dns.promises.lookup;
if (!(REFUSES in realPromisedLookup)) {
  const refusingLookup = (hostname, options) => {
    const refusal = refusedHost(hostname);
    return refusal
      ? Promise.reject(notLookedUp(hostname, refusal))
      : realPromisedLookup(hostname, options);
  };
  dns.promises.lookup = Object.assign(refusingLookup, { [REFUSES]: true });
}

// So that code importing lookup by name gets the refusing one too.
syncBuiltinESMExports();
