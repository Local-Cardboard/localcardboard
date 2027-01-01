"use client";

import { memo, useCallback, useRef, useState } from "react";
import { Credit, Links } from "./card-info";
import { type ModalPrinting, useCardFace, useCardSelection } from "./context";

/** The large picture sits over the small one, which is there first. */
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
  const [state, setState] = useState<"loading" | "drawn" | "failed">(() =>
    frontSrc && isDrawn(frontSrc) ? "drawn" : "loading",
  );
  const [lastSrc, setLastSrc] = useState(frontSrc);
  if (frontSrc !== lastSrc) {
    setLastSrc(frontSrc);
    setState(frontSrc && isDrawn(frontSrc) ? "drawn" : "loading");
  }
  const small = front?.urls.thumb ?? printing.thumbnail;
  // If the large one fails, the browser draws a broken picture and the card's name in its place.
  // These then go over it, but not over the back once the card is turned.
  // The previous face stays selected while the next printing loads.
  const displayingBack = side === 1 && !!back;
  const fallback = front && !displayingBack && state === "failed";
  // Hold off on the back face until the player turns the card or the front has drawn.
  const showBack = back && (side === 1 || state === "drawn");
  return (
    <span data-picture="">
      {small ? (
        <img
          src={small}
          alt=""
          draggable={false}
          loading="lazy"
          data-fallback={fallback || undefined}
          hidden={displayingBack}
        />
      ) : (
        <span hidden={displayingBack} data-fallback={fallback || undefined}>
          No card image
        </span>
      )}
      {/* It leaves once the large one is drawn, or their edges would blend. */}
      {front && state !== "drawn" && picture && (
        <img
          src={picture}
          alt=""
          draggable={false}
          data-fallback={fallback || undefined}
          hidden={displayingBack}
        />
      )}
      {front && (
        <img
          src={front.urls.display}
          fetchPriority="high"
          onLoad={({ currentTarget }) => {
            void currentTarget.decode().then(
              () => {
                onDrawn(front.urls.display);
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
      {selected && (
        <Picture
          key={selected.scryfallId}
          printing={selected}
          isDrawn={isDrawn}
          onDrawn={onDrawn}
        />
      )}
      <Credit />
      <TurnOverButton />
      <Links />
    </>
  );
});
