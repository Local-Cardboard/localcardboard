// A client component, so the page sends each tile's props after its HTML instead of all its elements.
"use client";

import { useRef } from "react";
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
  prices: ShopPrice[];
};

export function ResultTile({ name, printing, image, first, href, prices }: ResultTileProps) {
  const picture = useRef<HTMLImageElement>(null);
  return (
    <article className="relative flex min-w-0 flex-col gap-3 rounded-panel border border-border bg-surface-raised p-2 outline-offset-2 outline-border-strong transition-colors duration-feedback ease-feedback [contain-intrinsic-size:auto_420px] [content-visibility:auto] has-[h3>a:hover]:border-border-strong supports-[content-visibility:auto]:has-[h3>a:focus-visible]:outline-2 md:p-3">
      {image ? (
        // The name below already says what this shows, so screen readers skip it.
        <img
          ref={picture}
          src={image}
          alt=""
          loading={first ? "eager" : "lazy"}
          fetchPriority={first ? "high" : undefined}
          className="aspect-63/88 w-full rounded-card-image bg-surface-sunken object-contain"
        />
      ) : (
        <div className="grid aspect-63/88 place-content-center rounded-card-image bg-surface-sunken text-label text-content-tertiary">
          No card image
        </div>
      )}
      <div>
        <h3 className="font-title text-title">
          {href ? (
            <CardLink href={href} image={picture}>
              {name}
            </CardLink>
          ) : (
            name
          )}
        </h3>
        {printing && <p className="text-label text-content-tertiary">{printing}</p>}
      </div>
      <div className="relative">
        <ShopPrices prices={prices} />
      </div>
    </article>
  );
}
