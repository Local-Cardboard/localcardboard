export type ShopPrice = {
  id: string;
  shop: string;
  /** US dollars, such as "1.50". Null means unknown, never free. */
  price: string | null;
  /** Condition, finish and copies, when one listing is shown. */
  details?: string;
  /** The API's shop link, unchanged. */
  href?: string;
};

/** Stands in for a price we don't have, never for zero. Screen readers hear the words. */
export function NoPrice() {
  return (
    <>
      <span aria-hidden="true">$—</span>
      <span className="sr-only">Price unknown</span>
    </>
  );
}

export function ShopPrices({ prices }: { prices: ShopPrice[] }) {
  if (prices.length === 0) {
    return (
      <p className="rounded-control bg-surface-shops px-3 py-2 text-content-on-shops">
        No matching shop offers.
      </p>
    );
  }
  return (
    <ul className="grid gap-2 rounded-control bg-surface-shops px-3 py-2 text-content-on-shops">
      {prices.map(({ id, shop, price, details, href }) => (
        <li key={id} className="flex flex-wrap gap-x-3">
          {/* Long names wrap beside the price. In very narrow tiles, the price drops below. */}
          <div className="min-w-0 grow basis-20">
            {href ? (
              // A plain link, so nothing prefetches it. The API counts every visit as a click.
              <a href={href} className="underline underline-offset-4 hover:decoration-2">
                {shop}
              </a>
            ) : (
              shop
            )}
            {details && <p className="text-label text-content-on-shops-secondary">{details}</p>}
          </div>
          {price === null ? (
            <span className="ms-auto text-content-on-shops-secondary">
              <NoPrice />
            </span>
          ) : (
            <span className="ms-auto font-semibold tabular-nums">${price}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
