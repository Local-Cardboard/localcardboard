import { headers } from "next/headers";
import { preload } from "react-dom";
import { ContentAhead } from "../components/ui/card-modal/load-content";
import { Logo } from "../components/ui/logo";
import { SearchBar } from "../components/ui/search-bar";
import { loadCard } from "./card-details/load";
import { type InitialCard, OpenCard } from "./open-card";
import { type GridCard, ResultsGrid } from "./results-grid";
import { search, visitorAddress } from "./search";
import { loadContacts } from "./shop-contacts/load";

type Params = {
  q?: string | string[];
  mode?: string | string[];
  card?: string | string[];
  printing?: string | string[];
};

const link = "text-content-primary underline underline-offset-4";

/** The player API refuses a longer search. It counts an emoji as one character. */
const MAX_SEARCH_CHARACTERS = 1000;

export default async function Home({ searchParams }: { searchParams: Promise<Params> }) {
  const { q, mode, card, printing } = await searchParams;
  const hasQuery = typeof q === "string";
  const cardId = typeof card === "string" && card.length > 0 ? card : undefined;
  const printingId = typeof printing === "string" && printing.length > 0 ? printing : undefined;
  // A shared card link without a search skips the default "Lightning Bolt" query and its hidden tiles.
  const sharedCardOnly = !hasQuery && cardId !== undefined;
  const query = hasQuery ? q : sharedCardOnly ? "" : "Lightning Bolt";
  const origin = process.env.API_BASE_URL?.trim();
  const live = Boolean(origin) && mode !== "mock";
  const resolvedMode = live ? "live" : "mock";
  const api = live ? origin : undefined;

  const [result, cardReply, initialContacts] = await Promise.all([
    sharedCardOnly
      ? Promise.resolve(undefined)
      : search(query, api, await visitorAddress(api, headers)),
    cardId ? loadCard({ card: cardId, printing: printingId }, api) : Promise.resolve(undefined),
    cardId ? loadContacts(api) : Promise.resolve(undefined),
  ]);

  const initialCard: InitialCard | undefined =
    cardId && cardReply && cardReply.status !== "failed"
      ? { card: cardId, printing: printingId, mode: resolvedMode, reply: cardReply }
      : undefined;

  // Start fetching the shared card's large picture in parallel with JS instead of waiting for hydration.
  const initialPicture =
    initialCard?.reply.status === "found"
      ? initialCard.reply.details.printing.images[0]?.urls.display
      : undefined;
  if (initialPicture) preload(initialPicture, { as: "image", fetchPriority: "high" });

  const coverage = result?.coverage;
  const leftOut = result?.leftOut;
  const cards = result?.cards;
  const switchParams = new URLSearchParams({
    mode: live ? "mock" : "live",
    ...(sharedCardOnly
      ? { card: cardId, ...(printingId && { printing: printingId }) }
      : { q: query }),
  });
  const wider = "include:unstocked " + query;
  const hidden = `${leftOut} ${leftOut === 1 ? "match" : "matches"} with no matching copies reported`;

  const gridCards: GridCard[] | undefined = cards?.map(
    ({ cardKey, name, printing: tilePrinting, image, shops }) => ({
      cardKey,
      name,
      ...(tilePrinting && {
        printing: {
          id: tilePrinting.scryfallId,
          label: `${tilePrinting.setCode.toUpperCase()} #${tilePrinting.collectorNumber}`,
        },
      }),
      ...(image && { image }),
      prices: shops.map((shop) => ({
        id: shop.slug,
        shop: shop.name,
        price: shop.lowestShopPrice,
      })),
    }),
  );

  const initialName = cardId ? cards?.find(({ cardKey }) => cardKey === cardId)?.name : undefined;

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
            keep={{ mode: resolvedMode }}
            error={result?.refused}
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
        {result?.warnings?.map((warning) => (
          <p key={warning.span.start}>
            {warning.text} — {warning.reason}
          </p>
        ))}
        {result?.message && (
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
        {cards && result && cards.length < result.total && (
          <p>
            Showing the first {cards.length} of {result.total} matches. Narrow your search to see
            more specific results.
          </p>
        )}
      </div>
      {gridCards && (
        <ResultsGrid cards={gridCards} query={hasQuery ? q : undefined} mode={resolvedMode} />
      )}
      <OpenCard
        mode={resolvedMode}
        initialName={initialName}
        initialCard={initialCard}
        initialContacts={initialContacts}
      />
      {cardId && <ContentAhead />}
    </main>
  );
}
