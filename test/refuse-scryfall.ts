import dns, { type LookupOptions } from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport, type ScryfallStandIn } from "@/lib/http-client/scryfall-transport";

// Runs in each worker before every test file, ahead of test/worker-database-setup.ts, so
// the baseline taken there holds what this puts in place. No test sends to Scryfall
// (decision 139). The client refuses Scryfall's hosts on its own real network in a test,
// but a test can reach the network past that check: through a fake network that calls
// the real fetch, by calling Scryfall's transport itself, or with Node's network modules.
// In a test all of them refuse Scryfall's hosts, and say so on stderr, as the client
// retries a request that failed to send, and a test can time out before it gives up.

const REFUSES = Symbol.for("localcardboard.refuses-scryfall");
const REFUSAL = "Not sent: no test sends to Scryfall (test/refuse-scryfall.ts)";

const toScryfall = (url: string) => URL.canParse(url) && isScryfall(url);

function refused(url: string): Promise<never> {
  process.stderr.write(`refuse-scryfall: not sent to ${url}\n`);
  return Promise.reject(new Error(REFUSAL));
}

const realFetch = globalThis.fetch;
if (!(REFUSES in realFetch)) {
  const refusingFetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return toScryfall(url) ? refused(url) : realFetch(input, init);
  };
  globalThis.fetch = Object.assign(refusingFetch, { [REFUSES]: true });
}

// A stand-in server is on this machine; with none, the transport would send to Scryfall.
const realOpen = scryfallTransport.open;
if (!(REFUSES in realOpen)) {
  const refusingOpen = (
    url: string,
    headers: Record<string, string>,
    standIn?: ScryfallStandIn,
    unsent?: AbortSignal,
  ) => (standIn || !toScryfall(url) ? realOpen(url, headers, standIn, unsent) : refused(url));
  scryfallTransport.open = Object.assign(refusingOpen, { [REFUSES]: true });
}

// Every connection Node's network modules open by a host name looks it up here first,
// fetch's included: node:http, node:https, node:net, node:tls, node:http2 and undici. A
// stand-in server is reached through a lookup of its own, so it still answers.
const scryfallHost = (hostname: string) => toScryfall(`http://${hostname}/`);

function notLookedUp(hostname: string): Error {
  process.stderr.write(`refuse-scryfall: not looked up: ${hostname}\n`);
  return Object.assign(new Error(REFUSAL), { code: "ENOTFOUND", hostname });
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string) => void;

const realLookup = dns.lookup;
if (!(REFUSES in realLookup)) {
  const refusingLookup = (hostname: string, ...rest: unknown[]) => {
    if (!scryfallHost(hostname)) {
      return (realLookup as (...args: unknown[]) => void)(hostname, ...rest);
    }
    const done = rest.at(-1) as LookupCallback;
    process.nextTick(() => done(notLookedUp(hostname), ""));
  };
  // Node's own marks on it, as the one that has util.promisify give an address and family.
  for (const mark of Object.getOwnPropertySymbols(realLookup)) {
    Object.defineProperty(refusingLookup, mark, Object.getOwnPropertyDescriptor(realLookup, mark)!);
  }
  dns.lookup = Object.assign(refusingLookup, { [REFUSES]: true }) as unknown as typeof dns.lookup;
}

const realPromisedLookup = dns.promises.lookup;
if (!(REFUSES in realPromisedLookup)) {
  const refusingLookup = (hostname: string, options?: LookupOptions | number) =>
    scryfallHost(hostname)
      ? Promise.reject(notLookedUp(hostname))
      : realPromisedLookup(hostname, options as LookupOptions);
  dns.promises.lookup = Object.assign(refusingLookup, {
    [REFUSES]: true,
  }) as typeof dns.promises.lookup;
}

// So that a test importing lookup by name gets the refusing one too.
syncBuiltinESMExports();
