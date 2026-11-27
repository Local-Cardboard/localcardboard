import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport, type ScryfallStandIn } from "@/lib/http-client/scryfall-transport";

// Runs in each worker before every test file, ahead of test/worker-database-setup.ts, so
// the baseline taken there holds what this puts in place. No test sends to Scryfall
// (decision 139). The client refuses Scryfall's hosts on its own real network while
// REFUSE_SCRYFALL is set, but a test can reach the network past that check: through a
// fake network that calls the real fetch, or by calling Scryfall's transport itself. In
// a test both refuse Scryfall's hosts, and say so on stderr, as the client retries a
// request that failed to send, and a test can time out before it gives up.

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
const realSend = scryfallTransport.send;
if (!(REFUSES in realSend)) {
  const refusingSend = (url: string, headers: Record<string, string>, standIn?: ScryfallStandIn) =>
    standIn || !toScryfall(url) ? realSend(url, headers, standIn) : refused(url);
  scryfallTransport.send = Object.assign(refusingSend, { [REFUSES]: true });
}
