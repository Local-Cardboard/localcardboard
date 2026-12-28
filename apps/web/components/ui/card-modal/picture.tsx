"use client";

import { memo, useCallback, useRef, useState } from "react";
import { Button } from "../button";
import { Credit, Links } from "./card-info";
import { type ModalPrinting, useCardFace, useCardSelection } from "./context";
import { cardWidth } from "./frame";

export const image =
  "col-start-1 row-start-1 aspect-63/88 w-full rounded-card-image object-contain";
const flip =
  "transform-3d transition-transform duration-[400ms] ease-modal motion-reduce:transition-none";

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
  const { current, picture, onPictureDrawn } = useCardSelection();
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
  const under = `${image} backface-hidden ${front && side === 0 && state === "failed" ? "z-1" : ""}`;
  // Hold off on the back face until the player turns the card or the front has drawn.
  const showBack = back && (side === 1 || state === "drawn");
  return (
    <span className="grid w-full rounded-card-image bg-surface-sunken">
      <span
        className={`col-start-1 row-start-1 grid ${back ? flip : ""} ${back && side === 1 ? "rotate-y-180" : ""}`}
      >
        {small ? (
          <img src={small} alt="" draggable={false} loading="lazy" className={under} />
        ) : (
          <span
            className={`${image} grid place-content-center text-center text-label text-content-tertiary`}
          >
            No card image
          </span>
        )}
        {/* It leaves once the large one is drawn, or their edges would blend. */}
        {front && state !== "drawn" && picture && (
          <img src={picture} alt="" draggable={false} className={under} />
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
                  onPictureDrawn?.(printing.scryfallId);
                },
                () => {},
              );
            }}
            onError={() => setState("failed")}
            alt={front.name}
            aria-hidden={side === 1}
            draggable={false}
            className={`${image} backface-hidden`}
          />
        )}
        {showBack && (
          <img
            src={back.urls.display}
            fetchPriority={side === 1 ? "high" : "low"}
            alt={back.name}
            aria-hidden={side === 0}
            draggable={false}
            className={`${image} rotate-y-180 backface-hidden`}
          />
        )}
      </span>
    </span>
  );
}

/** Isolated so flipping a double-faced card doesn't re-render the card's picture. */
function TurnOverButton() {
  const { hasBack, turn } = useCardFace();
  if (!hasBack) return null;
  return (
    <Button variant="quiet" onClick={turn}>
      Turn over
    </Button>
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
      <div className={`aspect-63/88 ${cardWidth}`}>
        {selected && (
          <Picture
            key={selected.scryfallId}
            printing={selected}
            isDrawn={isDrawn}
            onDrawn={onDrawn}
          />
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-x-6 lg:flex-col lg:*:last:-mt-1.5">
        <div className="flex min-h-11 items-center gap-4 text-center">
          <Credit />
          <TurnOverButton />
        </div>
        <Links />
      </div>
    </>
  );
});
