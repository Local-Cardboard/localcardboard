import { headers } from "next/headers";
import { ContentAhead } from "../components/ui/card-modal/load-content";
import { Logo } from "../components/ui/logo";
import { ResultTile } from "../components/ui/result-tile";
import { SearchBar } from "../components/ui/search-bar";
import { OpenCard } from "./open-card";
import { search, visitorAddress } from "./search";

type Params = { q?: string | string[]; mode?: string | string[]; card?: string | string[] };

const link = "text-content-primary underline underline-offset-4";

/** The player API refuses a longer search. It counts an emoji as one character. */
const MAX_SEARCH_CHARACTERS = 1000;

export default async function Home({ searchParams }: { searchParams: Promise<Params> }) {
  const { q, mode, card } = await searchParams;
  const query = typeof q === "string" ? q : "Lightning Bolt";
  const origin = process.env.API_BASE_URL?.trim();
  const live = Boolean(origin) && mode !== "mock";
  const api = live ? origin : undefined;
  const result = await search(query, api, await visitorAddress(api, headers));
  const { coverage, leftOut, cards } = result;
  const switchParams = new URLSearchParams({ mode: live ? "mock" : "live", q: query });
  const wider = "include:unstocked " + query;
  const hidden = `${leftOut} ${leftOut === 1 ? "match" : "matches"} with no matching copies reported`;

  return (
    <main className="grid grid-cols-1 gap-4 px-4 py-6 md:px-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:gap-8">
        <h1>
          <Logo className="w-48 md:w-64" />
        </h1>
        <div className="min-w-0 grow">
          <SearchBar
            action="/"
            query={query}
            keep={{ mode: live ? "live" : "mock" }}
            error={result.refused}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {cards && cards.length > 0 && (
          <p className="bg-accent px-2 font-semibold text-content-on-accent">
            {result.total} {result.total === 1 ? "match" : "matches"}
          </p>
        )}
        <p className="text-label text-content-tertiary">
          {live ? "Live API" : "Mock data · Sample shops and prices only."}{" "}
          {origin && (
            <a href={`/?${switchParams}`} className={link}>
              Switch to {live ? "mock data" : "live API"}
            </a>
          )}
        </p>
      </div>
      <div className="grid gap-1 text-content-secondary empty:hidden">
        {result.warnings?.map((warning) => (
          <p key={warning.span.start}>
            {warning.text} — {warning.reason}
          </p>
        ))}
        {result.message && (
          <p role="alert" className="text-danger">
            {result.message}
          </p>
        )}
        {coverage?.status === "no-shops" && <p>No listed shops in this area.</p>}
        {coverage?.status === "unknown" && <p>No shops here have reported stock yet.</p>}
        {coverage?.status === "partial" && (
          <p>
            {coverage.shopsWithArrivals} of {coverage.countedShops} shops have reported stock. Stock
            at the others is unknown.
          </p>
        )}
        {leftOut ? (
          <p>
            {[...wider].length > MAX_SEARCH_CHARACTERS ? (
              hidden
            ) : (
              <a href={`/?${new URLSearchParams({ mode: "live", q: wider })}`} className={link}>
                Show {hidden}
              </a>
            )}
          </p>
        ) : (
          cards?.length === 0 && <p>No matching cards.</p>
        )}
        {cards && cards.length < result.total && (
          <p>
            Showing the first {cards.length} of {result.total} matches. Narrow your search to see
            more specific results.
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4 lg:grid-cols-4 xl:grid-cols-5">
        {cards?.map(({ cardKey, name, printing, image, shops }, index) => (
          <ResultTile
            key={printing?.scryfallId ?? cardKey}
            name={name}
            printing={printing && `${printing.setCode.toUpperCase()} #${printing.collectorNumber}`}
            image={image}
            first={index < 2}
            href={`/?${new URLSearchParams({
              ...(typeof q === "string" && { q }),
              mode: live ? "live" : "mock",
              card: cardKey,
              ...(printing && { printing: printing.scryfallId }),
            })}`}
            prices={shops.map((shop) => ({
              id: shop.slug,
              shop: shop.name,
              price: shop.lowestShopPrice,
            }))}
          />
        ))}
      </div>
      <OpenCard
        // Everything passed here is sent to the browser again, so leave out the shops and printing.
        cards={cards?.map(({ cardKey, name }) => ({ cardKey, name })) ?? []}
        mode={live ? "live" : "mock"}
      />
      {card && <ContentAhead />}
    </main>
  );
}
