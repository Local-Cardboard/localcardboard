// A client component, so the page sends each tile's props after its HTML instead of all its elements.
"use client";

import { useCallback, useEffect, useState } from "react";
import { CardLink } from "./card-modal/card-link";
import { type ShopPrice, ShopPrices } from "./shop-prices";

type ResultTileProps = {
  name: string;
  /** The pictured printing, such as "CLU #141". */
  printing?: string;
  /** The card image's full grid address (488w), already resolved against the API's reply. */
  image?: string;
  /** The card image's thumbnail address (146w), chosen on 1x displays via srcSet. */
  thumb?: string;
  /** One of the first two visible tiles, which every screen shows at once. */
  first?: boolean;
  /** The card modal's own link. */
  href?: string;
  /** True when an ancestor results grid delegates tile clicks. */
  delegated?: boolean;
  prices: ShopPrice[];
};

const TILE_WIDTH = 146;
const TILE_HEIGHT = 204;

export function ResultTile({
  name,
  printing,
  image,
  thumb,
  first,
  href,
  delegated,
  prices,
}: ResultTileProps) {
  const src = image ?? thumb;
  // Exact 146x204 native slot for thumb on 1x displays (zero upscaling); 1.25x+ screens select 488w grid.
  const srcSet = thumb && image && thumb !== image ? `${thumb} 1x, ${image} 1.5x` : undefined;
  const srcKey = `${thumb ?? ""}\0${image ?? ""}`;

  const [lastSrcKey, setLastSrcKey] = useState(srcKey);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  if (srcKey !== lastSrcKey) {
    setLastSrcKey(srcKey);
    setFailed(false);
    setAttempt(0);
  }

  // Catch SSR images that failed before hydration attached onError.
  const imgRef = useCallback((node: HTMLImageElement | null) => {
    if (node && node.complete && node.naturalWidth === 0 && node.currentSrc) {
      setFailed(true);
    }
  }, []);

  const retry = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };

  // Recover failed tiles automatically once the browser regains connectivity.
  useEffect(() => {
    if (!failed) return;
    const onOnline = () => {
      setFailed(false);
      setAttempt((n) => n + 1);
    };
    window.addEventListener("online", onOnline, { once: true });
    return () => window.removeEventListener("online", onOnline);
  }, [failed]);

  const loading = first || attempt > 0 ? "eager" : "lazy";
  const decoding = first ? undefined : "async";
  const fetchPriority = first ? "high" : "low";

  return (
    <article>
      {src ? (
        failed ? (
          <div data-tile-fallback="">
            <p>Card image didn’t load</p>
            <button type="button" onClick={retry}>
              Try again
            </button>
          </div>
        ) : (
          // The name below already says what this shows, so screen readers skip it.
          <img
            key={attempt}
            ref={imgRef}
            src={src}
            srcSet={srcSet}
            width={TILE_WIDTH}
            height={TILE_HEIGHT}
            alt=""
            loading={loading}
            decoding={decoding}
            fetchPriority={fetchPriority}
            onError={() => setFailed(true)}
          />
        )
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
