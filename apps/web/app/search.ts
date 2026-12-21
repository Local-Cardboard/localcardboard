import type { Reply, SearchCard } from "@localcardboard/contracts";

type Result = Pick<SearchCard, "name" | "cardKey" | "shops"> & { printing?: undefined };

const samples: Result[] = [
  {
    name: "Lightning Bolt",
    cardKey: "bolt",
    shops: [
      {
        slug: "lantern",
        name: "Lantern Games",
        lowestShopPrice: "1.50",
        goPath: "/api/go?shop=lantern",
      },
      { slug: "spire", name: "Spire Cards", lowestShopPrice: null, goPath: "/api/go?shop=spire" },
    ],
  },
  { name: "Lightning Strike", cardKey: "strike", shops: [] },
];

export async function search(query: string, origin?: string) {
  if (!origin) {
    const cards = samples.filter((card) =>
      card.name.toLowerCase().includes(query.trim().toLowerCase()),
    );
    return { cards, total: cards.length };
  }

  try {
    const url = new URL("/api/search", origin);
    url.searchParams.set("q", query);
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    const reply: Reply<"GET /api/search"> = await response.json();
    if (reply.ok === false && typeof reply.message === "string") {
      return { message: reply.message, warnings: "warnings" in reply ? reply.warnings : [] };
    }
    if (response.ok && reply.ok === true && Array.isArray(reply.cards)) {
      const { cards, total, warnings, coverage, leftOut } = reply;
      return { cards, total, warnings, coverage, leftOut };
    }
  } catch {
    // Keep the query and the mode switch available when the API is offline.
  }
  return { message: "Live search is unavailable. Try again or switch to mock data." };
}
