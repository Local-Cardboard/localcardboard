import { createHttpClient, type HttpClient, type HttpClientOptions } from "@/lib/http-client";

export { userAgent } from "@/lib/http-client";

export type ScryfallClient = HttpClient;

export interface ScryfallClientOptions extends Omit<
  HttpClientOptions,
  "spacedHost" | "minIntervalMs"
> {
  // Gap kept between API requests; Scryfall's file host has no rate limit.
  minApiIntervalMs?: number;
}

// Scryfall asks for 50–100 ms between API requests.
export function createScryfallClient(options: ScryfallClientOptions = {}): ScryfallClient {
  const { minApiIntervalMs = 100, ...rest } = options;
  return createHttpClient({
    ...rest,
    spacedHost: "api.scryfall.com",
    minIntervalMs: minApiIntervalMs,
  });
}
