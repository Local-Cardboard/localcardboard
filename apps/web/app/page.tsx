import { headers } from "next/headers";
import { preload } from "react-dom";
import { ContentAhead } from "../components/ui/card-modal/load-content";
import { Logo } from "../components/ui/logo";
import { loadCard } from "./card-details/load";
import { type InitialCard, OpenCard } from "./open-card";
import { type GridCard, ResultsGrid } from "./results-grid";
import { search, visitorAddress } from "./search";
import { RefusalAlert, SearchShell, ShellSearchBar } from "./search-refusal";
import { loadContacts } from "./shop-contacts/load";
import { Wait } from "./wait";

type Params = {
  q?: string | string[];
  mode?: string | string[];
  card?: string | string[];
  printing?: string | string[];
};
/** Nothing when a shared card link came without a search. */
type SearchResult = Awaited<ReturnType<typeof search>> | undefined;
type CardReply = Awaited<ReturnType<typeof loadCard>>;
type Contacts = Awaited<ReturnType<typeof loadContacts>>;

const link = "text-content-primary underline underline-offset-4";

/** The player API refuses a longer search. It counts an emoji as one character. */
const MAX_SEARCH_CHARACTERS = 1000;

/**
 * How long the page waits for its results before it shows "Searching…" instead. React hides results
 * that stream in later until 300 ms after the first paint, so streaming quick ones only delays them.
 */
const QUICK_RESULTS_MS = 150;

/** What a promise gives if it does so within that time, or else nothing. */
async function ifQuick<T>(wanted: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, QUICK_RESULTS_MS, undefined);
  });
  try {
    return await Promise.race([wanted, tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

function ModeLine({
  live,
  origin,
  switchParams,
}: {
  live: boolean;
  origin?: string;
  switchParams: URLSearchParams;
}) {
  return (
    <p className="text-label text-content-tertiary">
      {live ? "Live API" : "Mock data · Sample shops and prices only."}{" "}
      {origin && (
        <a href={`/?${switchParams}`} className={link}>
          Switch to {live ? "mock data" : "live API"}
        </a>
      )}
    </p>
  );
}

async function SearchRefusal({ pending }: { pending: Promise<SearchResult> }) {
  const refused = (await pending)?.refused;
  return refused ? <RefusalAlert message={refused} /> : null;
}

async function SearchResults({
  pending,
  pendingCard,
  pendingContacts,
  q,
  query,
  cardId,
  printingId,
  live,
  origin,
  switchParams,
}: {
  pending: Promise<SearchResult>;
  pendingCard: Promise<CardReply | undefined>;
  pendingContacts: Promise<Contacts | undefined>;
  /** The search the address named, if it named one. */
  q?: string;
  query: string;
  cardId?: string;
  printingId?: string;
  live: boolean;
  origin?: string;
  switchParams: URLSearchParams;
}) {
  const [result, cardReply, initialContacts] = await Promise.all([
    pending,
    pendingCard,
    pendingContacts,
  ]);
  const resolvedMode = live ? "live" : "mock";

  const initialCard: InitialCard | undefined =
    cardId && cardReply && cardReply.status !== "failed"
      ? { card: cardId, printing: printingId, mode: resolvedMode, reply: cardReply }
      : undefined;

  // Next.js sends this preload as data for its script, not as a <link>, so the picture waits for
  // JavaScript. The preconnect <link> below is in the HTML, so the host is connected by then.
  const initialPicture =
    initialCard?.reply.status === "found"
      ? initialCard.reply.details.printing.images[0]?.urls.display
      : undefined;
  if (initialPicture) preload(initialPicture, { as: "image", fetchPriority: "high" });

  const coverage = result?.coverage;
  const leftOut = result?.leftOut;
  const cards = result?.cards;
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
    <>
      {initialPicture && <link rel="preconnect" href={new URL(initialPicture).origin} />}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {cards && cards.length > 0 && (
          <p className="bg-accent px-2 font-semibold text-content-on-accent">
            {result.total} {result.total === 1 ? "match" : "matches"}
          </p>
        )}
        <ModeLine live={live} origin={origin} switchParams={switchParams} />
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
      {gridCards && <ResultsGrid cards={gridCards} query={q} mode={resolvedMode} />}
      <OpenCard
        mode={resolvedMode}
        initialName={initialName}
        initialCard={initialCard}
        initialContacts={initialContacts}
      />
    </>
  );
}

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
  const api = live ? origin : undefined;
  // Start the card and its shops' contacts before anything waits, so they load beside the search.
  const pendingCard = cardId
    ? loadCard({ card: cardId, printing: printingId }, api)
    : Promise.resolve(undefined);
  // The card modal asks for contacts it doesn't get here, so slow ones never hold up the page.
  const pendingContacts = cardId ? ifQuick(loadContacts(api)) : Promise.resolve(undefined);
  const pending: Promise<SearchResult> = sharedCardOnly
    ? Promise.resolve(undefined)
    : search(query, api, await visitorAddress(api, headers));
  const switchParams = new URLSearchParams({
    mode: live ? "mock" : "live",
    ...(sharedCardOnly
      ? { card: cardId, ...(printingId && { printing: printingId }) }
      : { q: query }),
  });

  const everything = Promise.all([pending, pendingCard, pendingContacts]);
  const ready = (await ifQuick(everything)) !== undefined;

  return (
    <SearchShell>
      <main className="grid grid-cols-1 gap-4 px-4 py-6 md:px-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:gap-8">
          <h1>
            <Logo className="w-48 md:w-64" />
          </h1>
          <div className="min-w-0 grow">
            <ShellSearchBar
              action="/"
              query={query}
              keep={{ mode: live ? "live" : "mock" }}
              alert={
                <Wait ready={ready} fallback={null}>
                  <SearchRefusal pending={pending} />
                </Wait>
              }
            />
          </div>
        </div>
        <Wait
          ready={ready}
          fallback={
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              {/* A shared card link without a search has no search to wait for. */}
              {!sharedCardOnly && (
                <p role="status" className="text-label text-content-tertiary">
                  Searching…
                </p>
              )}
              <ModeLine live={live} origin={origin} switchParams={switchParams} />
            </div>
          }
        >
          <SearchResults
            pending={pending}
            pendingCard={pendingCard}
            pendingContacts={pendingContacts}
            q={hasQuery ? q : undefined}
            query={query}
            cardId={cardId}
            printingId={printingId}
            live={live}
            origin={origin}
            switchParams={switchParams}
          />
        </Wait>
        {cardId && <ContentAhead />}
      </main>
    </SearchShell>
  );
}
