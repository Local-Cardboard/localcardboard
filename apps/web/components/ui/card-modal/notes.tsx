"use client";

import type { Ruling } from "@localcardboard/contracts";
import { date, RulesText } from "./card-info";
import { useCardSelection } from "./context";
import { Symbols } from "./symbols";

const SOURCE = { wotc: "Wizards of the Coast", scryfall: "Scryfall" };

/** Rulings published together share one heading, as most cards get all of theirs on one day. */
function grouped(rulings: Ruling[]) {
  const groups: [Ruling, ...Ruling[]][] = [];
  for (const one of rulings) {
    const group = groups.find(
      ([first]) => first.publishedAt === one.publishedAt && first.source === one.source,
    );
    if (group) group.push(one);
    else groups.push([one]);
  }
  return groups;
}

/**
 * The card's rulings, then its text. No rulings can also mean the server hasn't loaded any, so
 * this never says that a card has none.
 */
export function Notes() {
  const { rulings } = useCardSelection().details;
  return (
    <div className="grid gap-6 pt-2">
      {grouped(rulings).map((group) => {
        const [{ source, publishedAt }] = group;
        return (
          <section key={`${publishedAt} ${source}`} className="grid max-w-prose gap-3">
            <h3 className="text-label text-content-tertiary">
              {SOURCE[source]}, <time dateTime={publishedAt}>{date(publishedAt)}</time>
            </h3>
            <ul className="grid gap-3">
              {group.map(({ text }) => (
                <li key={text} className="text-pretty wrap-anywhere whitespace-pre-line">
                  <Symbols text={text} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <section
        className={`grid max-w-prose gap-4 ${rulings.length > 0 ? "border-t border-border pt-6" : ""}`}
      >
        <h3 className="text-label text-content-tertiary">Card text</h3>
        <RulesText />
      </section>
    </div>
  );
}
