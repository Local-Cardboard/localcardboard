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
  const [smallFailed, setSmallFailed] = useState(false);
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
    setSmallFailed(false);
    setPreviewThumb(!frontSrc && !picture && printing.thumbnail ? printing.thumbnail : undefined);
  } else if (frontSrc !== lastSrc) {
    setLastSrc(frontSrc);
    setState(frontSrc && isDrawn(frontSrc) ? "drawn" : "loading");
    setSmallFailed(false);
  }

  const activeSrc = useRef<string | undefined>(frontSrc);
  useLayoutEffect(() => {
    activeSrc.current = frontSrc;
    return () => {
      activeSrc.current = undefined;
    };
  }, [frontSrc]);

  const small = front?.urls.thumb ?? printing.thumbnail;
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
          onError={() => setSmallFailed(true)}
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
          src={front.urls.display}
          fetchPriority="high"
          onLoad={({ currentTarget }) => {
            const loadedSrc = front.urls.display;
            void currentTarget.decode().then(
              () => {
                if (activeSrc.current !== loadedSrc) return;
                onDrawn(loadedSrc);
                setState("drawn");
              },
              () => {},
            );
          }}
          onError={() => setState("failed")}
          alt={front.name}
          hidden={displayingBack}
          draggable={false}
        />
      )}
      {showBack && (
        <img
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
