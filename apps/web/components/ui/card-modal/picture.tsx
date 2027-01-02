"use client";

import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Credit, Links } from "./card-info";
import { type ModalPrinting, useCardFace, useCardSelection } from "./context";

/**
 * The large picture sits over any already-available lower-resolution image (the result tile's
 * grid image or a printing-picker thumbnail). Avoids fetching an uncached thumbnail while the
 * large display image is already loading or covered by the result tile's grid image.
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
  const frontSrc = front?.urls.display;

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
    if (frontSrc && img?.complete && img.naturalWidth > 0) {
      markDecoded(img, frontSrc, gen);
    }
    return () => {
      decodeGen.current++;
    };
  }, [frontSrc, markDecoded]);

  const small = front?.urls.thumb ?? printing.thumbnail;
  const smallFailed = Boolean(small && failedSmallSrc === small);
  const hasPicture = Boolean(picture && !pictureFailed);
  // If the large one fails, the browser draws a broken picture and the card's name in its place.
  // A working lower-resolution image covers it, but not over the back once the card is turned.
  // The previous face stays selected while the next printing loads.
  const displayingBack = side === 1 && !!back;
  const fallback = front && !displayingBack && state === "failed";
  // Hold off on the back face until the player turns the card or the front has drawn.
  const showBack = back && (side === 1 || state === "drawn");
  const showSmall =
    Boolean(small) &&
    !smallFailed &&
    (!front || (state !== "drawn" && Boolean(previewThumb)) || (state === "failed" && !hasPicture));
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
      {front && state !== "drawn" && hasPicture && picture && (
        <img
          src={picture}
          alt=""
          draggable={false}
          data-fallback={fallback || undefined}
          hidden={displayingBack}
          onError={() => setPictureFailed(true)}
        />
      )}
      {front && (
        <img
          key={`front:${front.urls.display}`}
          ref={frontImgRef}
          src={front.urls.display}
          fetchPriority="high"
          onLoad={({ currentTarget }) => {
            markDecoded(currentTarget, front.urls.display, decodeGen.current);
          }}
          onError={() => setState("failed")}
          alt={front.name}
          hidden={displayingBack}
          draggable={false}
        />
      )}
      {showBack && (
        <img
          key={`back:${back.urls.display}`}
          src={back.urls.display}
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
