import { search } from "./search";

type Params = { q?: string | string[]; mode?: string | string[] };

export default async function Home({ searchParams }: { searchParams: Promise<Params> }) {
  const { q, mode } = await searchParams;
  const query = typeof q === "string" ? q : "Lightning Bolt";
  const origin = process.env.API_BASE_URL?.trim();
  const live = Boolean(origin) && mode !== "mock";
  const result = await search(query, live ? origin : undefined);
  const switchParams = new URLSearchParams({ mode: live ? "mock" : "live", q: query });

  return (
    <main>
      <h1>Local Cardboard</h1>
      <p>
        {live ? "Live API" : "Mock data · Sample shops and prices only."}{" "}
        {origin && <a href={`/?${switchParams}`}>Switch to {live ? "mock data" : "live API"}</a>}
      </p>
      <form action="/" method="get">
        <input type="hidden" name="mode" value={live ? "live" : "mock"} />
        <label>
          Card search <input key={query} name="q" defaultValue={query} />
        </label>{" "}
        <button type="submit">Search</button>
      </form>
      {result.warnings?.map((warning) => (
        <p key={warning.span.start}>
          {warning.text} — {warning.reason}
        </p>
      ))}
      {result.message && <p role="alert">{result.message}</p>}
      {result.cards?.length === 0 && <p>No matching cards.</p>}
      {result.cards && result.cards.length < result.total && (
        <p>
          Showing the first {result.cards.length} of {result.total} matches. Narrow your search to
          see more specific results.
        </p>
      )}
      {result.cards?.map((card) => (
        <section key={card.cardKey}>
          <h2>{card.name}</h2>
          {card.shops.length === 0 ? (
            <p>No matching shop offers.</p>
          ) : (
            <ul>
              {card.shops.map(({ slug, name, lowestShopPrice }) => (
                <li key={slug}>
                  {name} — {lowestShopPrice === null ? "Price unknown" : `$${lowestShopPrice}`}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </main>
  );
}
