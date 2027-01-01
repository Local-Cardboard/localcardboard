export type ShopPrice = {
  id: string;
  shop: string;
  /** US dollars, such as "1.50". Null means unknown, never free. */
  price: string | null;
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
    return <p>No matching shop offers.</p>;
  }
  return (
    <ul>
      {prices.map(({ id, shop, price, href }) => (
        <li key={id}>
          <div>
            {href ? (
              // A plain link, so nothing prefetches it. The API counts every visit as a click.
              <a href={href}>{shop}</a>
            ) : (
              shop
            )}
          </div>
          {price === null ? <NoPrice /> : <span>${price}</span>}
        </li>
      ))}
    </ul>
  );
}
