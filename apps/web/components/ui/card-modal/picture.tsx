"use client";

import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Credit, Links } from "./card-info";
import { type ModalPrinting, useCardFace, useCardSelection } from "./context";
import { heroImageSource } from "./hero-image";

/**
 * The large picture sits over any already-available lower-resolution image (the result tile's
 * image or a printing-picker thumbnail). Uses `2x/3x` `srcSet` so 1x/2x screens reuse cached
 * `grid.webp` at exact native 244px Retina while 3x screens upgrade to `display.webp`, and skips
 * fetching an uncached thumbnail while the hero is already loading or covered by the tile image.
 */
function Picture({
  printing,
  isDrawn,
  onDrawn,
}: {
  printing: ModalPrinting;
  isDrawn: (src: string) => boolean;
  onDrawn: (src: string) => void;
}) {
  const { current, picture } = useCardSelection();
  const { side } = useCardFace();
  const [front, back] = current ? current.printing.images : [];
  const frontHero = front ? heroImageSource(front.urls) : undefined;
  const backHero = back ? heroImageSource(back.urls) : undefined;
  const frontSrc = frontHero?.src;
  const frontSrcSet = frontHero?.srcSet;
  const frontDisplay = front?.urls.display;

  const [lastPrintingId, setLastPrintingId] = useState(printing.scryfallId);
  const [lastSrc, setLastSrc] = useState(frontSrc);
  const [state, setState] = useState<"loading" | "drawn" | "failed">(() =>
    frontSrc && isDrawn(frontSrc) ? "drawn" : "loading",
  );
  const [pictureFailed, setPictureFailed] = useState(false);
  const [failedSmallSrc, setFailedSmallSrc] = useState<string | undefined>(undefined);
  // Keep a printing-switcher thumbnail under `front` once shown while waiting for details, so
  // switching printings never flashes blank and never triggers an extra thumbnail request.
  const [previewThumb, setPreviewThumb] = useState<string | undefined>(() =>
    !frontSrc && !picture && printing.thumbnail ? printing.thumbnail : undefined,
  );

  if (printing.scryfallId !== lastPrintingId) {
    setLastPrintingId(printing.scryfallId);
    setLastSrc(frontSrc);
    setState(frontSrc && isDrawn(frontSrc) ? "drawn" : "loading");
    setPictureFailed(false);
    setFailedSmallSrc(undefined);
    setPreviewThumb(!frontSrc && !picture && printing.thumbnail ? printing.thumbnail : undefined);
  } else if (frontSrc !== lastSrc) {
    setLastSrc(frontSrc);
    setState(frontSrc && isDrawn(frontSrc) ? "drawn" : "loading");
  }

  // On 3x screens, srcSet selects `display` while the tile gave us `grid`. On 1x screens,
  // ResultTile gave us `thumb` (`picture !== frontSrc`). On 2x screens, hero already uses `grid`,
  // so avoid stacking a duplicate `grid` <img> beneath it.
  const expectsDisplay = Boolean(
    frontSrcSet && typeof window !== "undefined" && window.devicePixelRatio > 2,
  );
  const hasDistinctPicture = Boolean(
    picture && !pictureFailed && (picture !== frontSrc || expectsDisplay),
  );

  const frontImgRef = useRef<HTMLImageElement>(null);
  const decodeGen = useRef(0);
  const markDecoded = useCallback(
    (img: Pick<HTMLImageElement, "decode">, loadedSrc: string, gen: number) => {
      void img.decode().then(
        () => {
          if (decodeGen.current !== gen) return;
          onDrawn(loadedSrc);
          setState("drawn");
        },
        () => {},
      );
    },
    [onDrawn],
  );

  useLayoutEffect(() => {
    const gen = ++decodeGen.current;
    const img = frontImgRef.current;
    if (
      frontSrc &&
      img?.complete &&
      img.naturalWidth > 0 &&
      (!expectsDisplay || !img.currentSrc || img.currentSrc === frontDisplay)
    ) {
      if (!expectsDisplay && (picture === frontSrc || typeof img.decode !== "function")) {
        // Already decoded from the search grid tile; mark drawn synchronously before first paint.
        onDrawn(frontSrc);
        setState("drawn");
      } else {
        markDecoded(img, frontSrc, gen);
      }
    }
    return () => {
      decodeGen.current++;
    };
  }, [frontSrc, frontDisplay, expectsDisplay, picture, onDrawn, markDecoded]);

  const small = front?.urls.thumb ?? printing.thumbnail;
  const smallFailed = Boolean(small && failedSmallSrc === small);
  // If the large one fails, the browser draws a broken picture and the card's name in its place.
  // A working lower-resolution image covers it, but not over the back once the card is turned.
  // The previous face stays selected while the next printing loads.
  const displayingBack = side === 1 && !!back;
  const fallback = front && !displayingBack && state === "failed";
  // Hold off on the back face until the player turns the card or the front has drawn.
  const showBack = back && backHero?.src && (side === 1 || state === "drawn");
  const showSmall =
    Boolean(small) &&
    !smallFailed &&
    (!front ||
      (state !== "drawn" && Boolean(previewThumb)) ||
      (state === "failed" && !hasDistinctPicture));
  const showPlaceholder = !front && (!small || smallFailed);
  return (
    <span data-picture="">
      {showSmall && small && (
        <img
          src={small}
          alt=""
          draggable={false}
          data-fallback={fallback || undefined}
          hidden={displayingBack}
          onError={() => setFailedSmallSrc(small)}
        />
      )}
      {showPlaceholder && (
        <span hidden={displayingBack} data-fallback={fallback || undefined}>
          No card image
        </span>
      )}
      {/* It leaves once the large one is drawn, or their edges would blend. */}
      {front && frontSrc && state !== "drawn" && hasDistinctPicture && picture && (
        <img
          src={picture}
          alt=""
          draggable={false}
          data-fallback={fallback || undefined}
          hidden={displayingBack}
          onError={() => setPictureFailed(true)}
        />
      )}
      {front && frontSrc && (
        <img
          key={`front:${frontSrc}`}
          ref={frontImgRef}
          src={frontSrc}
          srcSet={frontSrcSet}
          fetchPriority="high"
          onLoad={({ currentTarget }) => {
            markDecoded(currentTarget, frontSrc, decodeGen.current);
          }}
          onError={() => setState("failed")}
          alt={front.name}
          hidden={displayingBack}
          draggable={false}
        />
      )}
      {showBack && (
        <img
          key={`back:${backHero.src}`}
          src={backHero.src}
          srcSet={backHero.srcSet}
          fetchPriority={side === 1 ? "high" : "low"}
          alt={back.name}
          hidden={!displayingBack}
          draggable={false}
        />
      )}
    </span>
  );
}

/** Isolated so flipping a double-faced card doesn't re-render the card's picture. */
function TurnOverButton() {
  const { hasBack, turn } = useCardFace();
  if (!hasBack) return null;
  return (
    <button type="button" onClick={turn}>
      Turn over
    </button>
  );
}

/** The selected printing's large card image, who made it, and where else to read about the card. */
export const SelectedCard = memo(function SelectedCard() {
  const { selected } = useCardSelection();
  const drawn = useRef(new Set<string>());
  const isDrawn = useCallback((src: string) => drawn.current.has(src), []);
  const onDrawn = useCallback((src: string) => {
    drawn.current.add(src);
  }, []);
  return (
    <>
      {selected && <Picture printing={selected} isDrawn={isDrawn} onDrawn={onDrawn} />}
      <Credit />
      <TurnOverButton />
      <Links />
    </>
  );
});
