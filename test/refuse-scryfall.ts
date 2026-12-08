import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport, type ScryfallStandIn } from "@/lib/http-client/scryfall-transport";
import { REFUSAL, refusalFor, REFUSES } from "./refuse-scryfall-lookups";

// Runs in each worker before every test file, ahead of test/worker-database-setup.ts, so
// the baseline taken there holds what this puts in place. No test sends to Scryfall
// (decision 139) or MTGJSON. The client refuses Scryfall's hosts on its own real network
// in a test, but a test can reach the network past that check: through a fake network
// that calls the real fetch, by calling Scryfall's transport itself, or with Node's
// network modules. In a test all of them refuse Scryfall's hosts, and fetch and Node's
// network modules MTGJSON's too, and say so on stderr, as the client retries a request
// that failed to send, and a test can time out before it gives up. Node's network modules
// are refused by test/refuse-scryfall-lookups.ts, which every Node process a test starts
// loads too.

const toScryfall = (url: string) => URL.canParse(url) && isScryfall(url);

function refused(url: string, refusal: string): Promise<never> {
  process.stderr.write(`refuse-scryfall: not sent to ${url}\n`);
  return Promise.reject(new Error(refusal));
}

const realFetch = globalThis.fetch;
if (!(REFUSES in realFetch)) {
  const refusingFetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const refusal = refusalFor(url);
    return refusal ? refused(url, refusal) : realFetch(input, init);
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
  ) =>
    standIn || !toScryfall(url) ? realOpen(url, headers, standIn, unsent) : refused(url, REFUSAL);
  scryfallTransport.open = Object.assign(refusingOpen, { [REFUSES]: true });
}
