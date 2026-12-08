import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport, type ScryfallStandIn } from "@/lib/http-client/scryfall-transport";
import { REFUSAL, refusalFor, REFUSES } from "./refuse-scryfall-lookups";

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
