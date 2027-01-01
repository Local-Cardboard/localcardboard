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
    <div data-card-notes="">
      {grouped(rulings).map((group) => {
        const [{ source, publishedAt }] = group;
        return (
          <section key={`${publishedAt} ${source}`}>
            <h3>
              {SOURCE[source]}, <time dateTime={publishedAt}>{date(publishedAt)}</time>
            </h3>
            <ul>
              {group.map(({ text }) => (
                <li key={text}>
                  <Symbols text={text} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <section>
        <h3>Card text</h3>
        <RulesText />
      </section>
    </div>
  );
}
