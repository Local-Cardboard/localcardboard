// A client component, so the page sends each tile's props after its HTML instead of all its elements.
"use client";

import { CardLink } from "./card-modal/card-link";
import { type ShopPrice, ShopPrices } from "./shop-prices";

type ResultTileProps = {
  name: string;
  /** The pictured printing, such as "CLU #141". */
  printing?: string;
  /** The card image's address, already resolved against the API's reply. */
  image?: string;
  /** One of the first two, which every screen shows at once. Its card image loads before the rest. */
  first?: boolean;
  /** The card modal's own link. */
  href?: string;
  /** True when an ancestor results grid delegates tile clicks. */
  delegated?: boolean;
  prices: ShopPrice[];
};

export function ResultTile({
  name,
  printing,
  image,
  first,
  href,
  delegated,
  prices,
}: ResultTileProps) {
  return (
    <article>
      {image ? (
        // The name below already says what this shows, so screen readers skip it.
        <img
          src={image}
          width={160}
          alt=""
          loading={first ? "eager" : "lazy"}
          decoding={first ? undefined : "async"}
          fetchPriority={first ? "high" : undefined}
        />
      ) : (
        <div>No card image</div>
      )}
      <div>
        <h3>
          {href ? (
            <CardLink href={href} delegated={delegated}>
              {name}
            </CardLink>
          ) : (
            name
          )}
        </h3>
        {printing && <p>{printing}</p>}
      </div>
      <div>
        <ShopPrices prices={prices} />
      </div>
    </article>
  );
}
