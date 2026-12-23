import Link from "next/link";
import { type ShopPrice, ShopPrices } from "./shop-prices";

type ResultTileProps = {
  name: string;
  /** The pictured printing, such as "CLU #141". */
  printing?: string;
  /** The card image's address, already resolved against the API's reply. */
  image?: string;
  /** The card modal's own link. */
  href?: string;
  prices: ShopPrice[];
};

export function ResultTile({ name, printing, image, href, prices }: ResultTileProps) {
  return (
    <article className="relative flex min-w-0 flex-col gap-3 rounded-panel border border-border bg-surface-raised p-2 transition-colors duration-feedback ease-feedback has-[h3>a:hover]:border-border-strong md:p-3">
      {image ? (
        // The name below already says what this shows, so screen readers skip it.
        <img
          src={image}
          alt=""
          loading="lazy"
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
            // The link's ::after covers the tile, so the whole tile opens the card.
            <Link
              href={href}
              scroll={false}
              className="outline-none after:absolute after:-inset-px after:rounded-panel after:outline-offset-2 after:outline-border-strong focus-visible:after:outline-2"
            >
              {name}
            </Link>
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
