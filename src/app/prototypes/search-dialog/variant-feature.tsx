// The locked mobile suggestions (Feature): the best match is a large, card-forward block: a 120px
// whole card, a bigger name, the set line, a stock line and a clear View card button. Plain name
// rows under it; the list scrolls under the keyboard.

import { useEffect } from "react";
import { ChevronRightIcon, StoreIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Card } from "./cards";
import {
  CardThumb,
  imageAt,
  MatchedName,
  NameRow,
  setLine,
  warm,
  type SuggestionListProps,
} from "./shared";
import styles from "./motion.module.css";

// The top hit plus 14 names.
export const FEATURE_COUNT = 15;

// Placeholder stock, the same for a card every time: 0–5 shops from a hash of its name.
function shopsWithStock(card: Card) {
  let h = 0;
  for (const ch of card.name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 6;
}

function stockText(card: Card) {
  const n = shopsWithStock(card);
  if (n === 0) return "Not in stock nearby";
  return `In stock at ${n} ${n === 1 ? "shop" : "shops"} near you`;
}

export function FeatureList({ matches, onPick }: SuggestionListProps) {
  const [top, ...rest] = matches;
  useEffect(() => warm(matches.slice(0, 6).map((m) => imageAt(m.card, "normal"))), [matches]);
  if (!top) return null;
  const inStock = shopsWithStock(top.card) > 0;

  return (
    <ul aria-label="Suggestions">
      <li>
        <button
          type="button"
          data-suggestion={0}
          aria-label={`${top.card.name}, ${setLine(top.card)}. ${stockText(top.card)}. View card`}
          className={cn(styles.tappable, styles.row, "items-stretch p-4")}
          onClick={(e) => onPick(top.card, e.detail === 0)}
        >
          <span className={cn(styles.featureContent, "flex flex-1 items-stretch gap-4")}>
            <CardThumb key={top.card.name} card={top.card} width={120} size="normal" />
            <span className="flex min-w-0 flex-1 flex-col py-1">
              {/* No line clamp, and Texturina's own line height (1.5): line-clamp's overflow:hidden
                  at leading-tight cut its descenders. A one-word name too long for the line
                  (Asmoranomardicadaistinaculdacar) breaks inside the word. */}
              <span
                data-name
                className="font-heading text-xl leading-normal text-pretty wrap-anywhere"
              >
                <MatchedName match={top} />
              </span>
              <span className="mt-1 text-sm text-muted-foreground">{setLine(top.card)}</span>
              <span
                data-stock
                className={cn(
                  "mt-1.5 flex items-center gap-1 text-xs",
                  inStock ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                <StoreIcon aria-hidden className="size-3.5 shrink-0" />
                {stockText(top.card)}
              </span>
              <span
                aria-hidden
                className="mt-auto inline-flex h-10 w-full items-center justify-center gap-1 rounded-full bg-primary px-4 text-sm font-medium whitespace-nowrap text-primary-foreground select-none"
              >
                View card
                <ChevronRightIcon className="-mr-1 size-4" />
              </span>
            </span>
          </span>
        </button>
      </li>
      {rest.slice(0, FEATURE_COUNT - 1).map((match, i) => (
        <NameRow key={match.card.name} match={match} index={i + 1} onPick={onPick} />
      ))}
    </ul>
  );
}
