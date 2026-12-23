import { Logo } from "../../components/ui/logo";

const results = [
  {
    name: "Lightning Bolt",
    printing: "CLU #141",
    shops: [
      { shop: "Lantern Games", price: "$1.50" },
      { shop: "Spire Cards", price: null },
    ],
  },
  {
    name: "Asmoranomardicadaistinaculdacar",
    printing: "MH2 #186",
    shops: [{ shop: "Lantern Games", price: "$14.25" }],
  },
  { name: "Lightning Strike", printing: "M19 #152", shops: [] },
  {
    name: "Lim-Dûl’s Vault",
    printing: "ALL #107",
    shops: [{ shop: "Spire Cards", price: "$111.11" }],
  },
  {
    name: "Llanowar Elves",
    printing: "DOM #168",
    shops: [{ shop: "Lantern Games", price: "$0.25" }],
  },
  {
    name: "Kongming, “Sleeping Dragon”",
    printing: "PTK #9",
    shops: [{ shop: "Spire Cards", price: null }],
  },
];

export function Together() {
  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="grid items-center gap-4 md:grid-cols-[auto_minmax(0,1fr)] md:gap-8">
        <Logo className="w-48 md:w-64" />
        <form
          action="/kitchen-sink"
          className="flex gap-1 rounded-control border border-border-strong bg-surface-raised p-1"
        >
          <input
            aria-label="Card search"
            name="q"
            defaultValue="lightning"
            className="h-10 min-w-0 grow rounded-inner px-3"
          />
          <button
            type="submit"
            className="h-10 rounded-inner bg-surface-inverse px-4 font-semibold text-content-inverse"
          >
            Search
          </button>
        </form>
      </div>
      <div className="flex items-center justify-between gap-4">
        <p className="bg-accent px-2 font-semibold text-content-on-accent">
          {results.length} matches
        </p>
        <p className="text-label text-content-tertiary">Sample shops and prices only</p>
      </div>
      <p className="text-content-secondary">
        2 of 5 shops have reported stock. Stock at the others is unknown.{" "}
        <a href="#together" className="text-content-primary underline underline-offset-4">
          Show 1 match with no matching copies reported
        </a>
      </p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4 lg:grid-cols-4 xl:grid-cols-5">
        {results.map(({ name, printing, shops }) => (
          <article
            key={name}
            className="flex min-w-0 flex-col gap-3 rounded-panel border border-border bg-surface-raised p-2 md:p-3"
          >
            <div className="aspect-63/88 bg-surface-sunken" />
            <div>
              <h3 className="font-title text-title">{name}</h3>
              <p className="text-label text-content-tertiary">{printing}</p>
            </div>
            <div className="mt-auto rounded-control bg-surface-shops px-3 py-2 text-content-on-shops">
              {shops.length === 0 && <p>No matching shop offers.</p>}
              {shops.map(({ shop, price }) => (
                <p key={shop} className="flex flex-wrap justify-between gap-x-4 tabular-nums">
                  {shop}
                  {price ? (
                    <span className="font-semibold">{price}</span>
                  ) : (
                    <span className="text-content-on-shops-secondary">Price unknown</span>
                  )}
                </p>
              ))}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
