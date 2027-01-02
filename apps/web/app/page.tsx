import { headers } from "next/headers";
import { Fragment } from "react";
import { preload } from "react-dom";
import { ContentAhead } from "../components/ui/card-modal/load-content";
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
    <p>
      {live ? "Live API" : "Mock data · Sample shops and prices only."}{" "}
      {origin && <a href={`/?${switchParams}`}>Switch to {live ? "mock data" : "live API"}</a>}
    </p>
  );
}

async function SearchRefusal({ pending }: { pending: Promise<SearchResult> }) {
  const refused = (await pending)?.refused;
  return refused ? <RefusalAlert message={refused} /> : null;
}

/**
 * Viewport width where each extra above-the-fold grid tile (indices 2..11) sits in the first two
 * rows of the grid (`minmax(min(100%, 14rem), 1fr)` plus default 1rem body margin), so wide screens
 * preload them before layout without downloading offscreen images on single-column mobile screens.
 */
function aboveFoldPreloadMedia(index: number): string | undefined {
  if (index < 2 || index >= 12) return undefined;
  if (index < 4) return "(min-width: 29rem)";
  if (index < 6) return "(min-width: 43rem)";
  if (index < 8) return "(min-width: 57rem)";
  if (index < 10) return "(min-width: 71rem)";
  return "(min-width: 85rem)";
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
    ({ cardKey, name, printing: tilePrinting, image, thumb, shops }) => ({
      cardKey,
      name,
      ...(tilePrinting && {
        printing: {
          id: tilePrinting.scryfallId,
          label: `${tilePrinting.setCode.toUpperCase()} #${tilePrinting.collectorNumber}`,
        },
      }),
      ...(image && { image }),
      ...(thumb && { thumb }),
      prices: shops.map((shop) => ({
        id: shop.slug,
        shop: shop.name,
        price: shop.lowestShopPrice,
      })),
    }),
  );

  const firstGridPicture = cards?.reduce<string | undefined>(
    (found, card) => found ?? card.thumb ?? card.image,
    undefined,
  );
  const pictureOrigins = [
    ...new Set(
      [initialPicture, firstGridPicture]
        .filter((href): href is string => Boolean(href))
        .map((href) => new URL(href).origin),
    ),
  ];

  const aboveFoldPreloads =
    !cardId && gridCards
      ? gridCards.slice(2, 12).flatMap((card, offset) => {
          const media = aboveFoldPreloadMedia(offset + 2);
          const src = card.image ?? card.thumb;
          if (!media || !src) return [];
          const imageSrcSet =
            card.thumb && card.image && card.thumb !== card.image
              ? `${card.thumb} 1x, ${card.image} 2x`
              : undefined;
          return [
            {
              key: card.printing?.id ?? card.cardKey,
              media,
              href: imageSrcSet ? undefined : src,
              imageSrcSet,
            },
          ];
        })
      : [];

  const initialName = cardId ? cards?.find(({ cardKey }) => cardKey === cardId)?.name : undefined;

  return (
    <>
      {pictureOrigins.map((pictureOrigin) => (
        <Fragment key={pictureOrigin}>
          <link rel="preconnect" href={pictureOrigin} />
          <link rel="dns-prefetch" href={pictureOrigin} />
        </Fragment>
      ))}
      {aboveFoldPreloads.map(({ key, media, href, imageSrcSet }) => (
        <link
          key={key}
          rel="preload"
          as="image"
          media={media}
          href={href}
          imageSrcSet={imageSrcSet}
        />
      ))}
      <div>
        {cards && cards.length > 0 && (
          <p>
            {result.total} {result.total === 1 ? "match" : "matches"}
          </p>
        )}
        <ModeLine live={live} origin={origin} switchParams={switchParams} />
      </div>
      <div>
        {result?.warnings?.map((warning) => (
          <p key={warning.span.start}>
            {warning.text} — {warning.reason}
          </p>
        ))}
        {result?.message && <p role="alert">{result.message}</p>}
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
              <a href={`/?${new URLSearchParams({ mode: "live", q: wider })}`}>Show {hidden}</a>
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
        <ResultsGrid cards={gridCards} query={q} mode={resolvedMode} background={Boolean(cardId)} />
      )}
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
      <main>
        <h1>Local Cardboard</h1>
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
        <Wait
          ready={ready}
          fallback={
            <div>
              {/* A shared card link without a search has no search to wait for. */}
              {!sharedCardOnly && <p role="status">Searching…</p>}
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
