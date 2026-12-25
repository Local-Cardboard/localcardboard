import type { Reply, SearchCard } from "@localcardboard/contracts";
import { UNCOMPRESSED } from "./uncompressed";

type Result = Pick<SearchCard, "name" | "cardKey" | "shops"> & {
  printing?: undefined;
  image?: undefined;
};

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

const ADDRESS_HEADER = "CF-Connecting-IP";
const ON_THIS_MACHINE = ["127.0.0.1", "localhost", "[::1]"];

/**
 * The visitor's address, for the API to share out its search places. Undefined unless
 * LCB_SEARCH_CLIENT_SOURCE is on and the API runs on this machine, so it never travels further.
 */
export async function visitorAddress(origin: string | undefined, read: () => Promise<Headers>) {
  if (process.env.LCB_SEARCH_CLIENT_SOURCE !== "cloudflare-tunnel" || !origin) return undefined;
  if (!ON_THIS_MACHINE.includes(URL.parse(origin)?.hostname ?? "")) return undefined;
  return (await read()).get(ADDRESS_HEADER) ?? undefined;
}

export async function search(query: string, origin?: string, visitor?: string) {
  if (!origin) {
    const cards = samples.filter((card) =>
      card.name.toLowerCase().includes(query.trim().toLowerCase()),
    );
    return { cards, total: cards.length };
  }

  try {
    const url = new URL("/api/search", origin);
    url.searchParams.set("q", query);
    const response = await fetch(url, {
      cache: "no-store",
      headers: { ...UNCOMPRESSED, ...(visitor && { [ADDRESS_HEADER]: visitor }) },
      // A redirect could take the address to another machine.
      redirect: visitor ? "error" : "follow",
      signal: AbortSignal.timeout(8000),
    });
    const reply: Reply<"GET /api/search"> = await response.json();
    if (reply.ok === false && typeof reply.message === "string") {
      // Only a reply about the search itself carries warnings.
      return "warnings" in reply
        ? { refused: reply.message, warnings: reply.warnings }
        : { message: reply.message };
    }
    if (response.ok && reply.ok === true && Array.isArray(reply.cards)) {
      const { total, warnings, coverage, leftOut } = reply;
      const cards = reply.cards.map((card) => {
        const picture = card.printing.images[0]?.urls.grid;
        return { ...card, image: picture && new URL(picture, response.url || url).href };
      });
      return { cards, total, warnings, coverage, leftOut };
    }
  } catch {
    // Keep the query and the mode switch available when the API is offline.
  }
  return { message: "Live search is unavailable. Try again or switch to mock data." };
}
