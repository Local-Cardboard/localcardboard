import type { SearchShop } from "@localcardboard/contracts";

const shops: SearchShop[] = [
  {
    slug: "lantern",
    name: "Lantern Games",
    lowestShopPrice: "1.50",
    goPath: "/api/go?shop=lantern",
  },
  { slug: "spire", name: "Spire Cards", lowestShopPrice: null, goPath: "/api/go?shop=spire" },
];

export default function Home() {
  return (
    <main style={{ lineHeight: 1.5 }}>
      <h1>Local Cardboard</h1>
      <p>Sample shops and prices for a fictional card. No live stock.</p>
      <ul>
        {shops.map(({ slug, name, lowestShopPrice }) => (
          <li key={slug}>
            {name} — {lowestShopPrice === null ? "Price unknown" : `$${lowestShopPrice}`}
          </li>
        ))}
      </ul>
    </main>
  );
}
