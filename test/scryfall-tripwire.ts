import { scryfallPace } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport } from "@/lib/http-client/scryfall-transport";

// Loaded before a command that a test runs with no fake network, to show that it sends
// nothing to Scryfall: a request that gets past the client's refusal stops here instead,
// before it takes a turn or reaches the network, and says so.
const tripped = (): Promise<never> => {
  process.stderr.write("tripwire: a request to Scryfall got past the refusal\n");
  return Promise.reject(new Error("stopped by the tripwire"));
};
scryfallPace.send = tripped;
scryfallTransport.send = tripped;
