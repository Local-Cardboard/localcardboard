import { Fragment } from "react";

/**
 * Every card symbol with a picture in `public/card-symbols`, copied from Scryfall. A newer one
 * shows as its letters until it is added there and here.
 */
export const DRAWN = new Set(
  (
    "T Q E P PW CHAOS A TK X Y Z 0 ½ 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 100 " +
    "1000000 ∞ W/U W/B B/R B/G U/B U/R R/G R/W G/W G/U B/G/P B/R/P G/U/P G/W/P R/G/P R/W/P " +
    "U/B/P U/R/P W/B/P W/U/P C/W C/U C/B C/R C/G 2/W 2/U 2/B 2/R 2/G H W/P U/P B/P R/P G/P C/P " +
    "HW HR W U B R G C S L D"
  ).split(" "),
);
const NAMES: Record<string, string> = { "½": "HALF", "∞": "INFINITY" };

export const symbolFile = (code: string) => `${NAMES[code] ?? code.replaceAll("/", "")}.svg`;

function Symbol({ code, large }: { code: string; large?: boolean }) {
  if (!DRAWN.has(code)) {
    return (
      <span className="mx-px inline-block min-w-5 rounded-full border border-border bg-surface-sunken px-1 text-center text-label leading-4.5 font-semibold">
        {code}
      </span>
    );
  }
  return (
    <img
      src={`/card-symbols/${symbolFile(code)}`}
      alt={code}
      draggable={false}
      className={large ? "h-5.5 min-w-5.5" : "mx-px -mt-0.5 inline h-4.5 min-w-4.5 align-middle"}
    />
  );
}

/** The text cut at its symbols, each with its code when it is one. */
const parts = (text: string) =>
  text.split(/(\{[^}]+\})/).map((part) => ({ part, code: /^\{(.+)\}$/.exec(part)?.[1] }));

/** Card text with each {symbol} drawn. */
export function Symbols({ text }: { text: string }) {
  return parts(text).map(({ part, code }, index) =>
    // The parts of one text never reorder.
    code ? <Symbol key={index} code={code} /> : <Fragment key={index}>{part}</Fragment>,
  );
}

/** A mana cost beside the card's name. A split card's two costs keep the slashes between them. */
export function ManaCost({ cost }: { cost: string }) {
  return (
    <p className="-mt-1.5 inline-flex flex-wrap items-center gap-1 ps-1 align-middle">
      <span className="sr-only">Mana cost </span>
      {parts(cost).map(({ part, code }, index) => {
        if (code) return <Symbol key={index} code={code} large />;
        const between = part.trim();
        return (
          between && (
            <span key={index} className="px-1 text-content-tertiary">
              {between}
            </span>
          )
        );
      })}
    </p>
  );
}
