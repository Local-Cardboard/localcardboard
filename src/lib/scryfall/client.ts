import { createHttpClient, type HttpClient, type HttpClientOptions } from "@/lib/http-client";

export type ScryfallClient = HttpClient;

export interface ScryfallClientOptions extends Omit<
  HttpClientOptions,
  "spacedHost" | "minIntervalMs"
> {
  // Gap kept between API requests; Scryfall's file host has no rate limit.
  minApiIntervalMs?: number;
}

// Scryfall's limit for the requests we make (bulk data, sets, symbols) is 10 a
// second. Searches and a few card lookups are limited to 2 a second, and
// /cards/manifest to 10 a minute, so calling those needs a longer gap.
export function createScryfallClient(options: ScryfallClientOptions = {}): ScryfallClient {
  const { minApiIntervalMs = 100, ...rest } = options;
  return createHttpClient({
    ...rest,
    spacedHost: "api.scryfall.com",
    minIntervalMs: minApiIntervalMs,
  });
}
