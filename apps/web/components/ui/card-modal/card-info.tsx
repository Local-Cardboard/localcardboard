"use client";

import type { Finish } from "@localcardboard/contracts";
import { memo, type ReactNode, useState } from "react";
import { NoPrice } from "../shop-prices";
import { useCardFace, useCardSelection, useCardShops } from "./context";
import { Caret } from "./icon";
import { FORMATS } from "./listings";
import { ManaCost, Symbols } from "./symbols";

export const textLink = "underline underline-offset-4 hover:decoration-2";

export const Credit = memo(function Credit() {
  const { current } = useCardSelection();
  const { faces } = useCardFace();
  const artists = [...new Set(faces.flatMap(({ artist }) => (artist ? [artist] : [])))];
  return (
    <p className="text-center text-label text-pretty text-content-tertiary">
      {/* Another printing's artist would be wrong, so this waits for the right one. */}
      {current && artists.length > 0 ? <i>Illustrated by {artists.join(" and ")}</i> : "\u00a0"}
    </p>
  );
});

/**
 * The front's cost, so nothing moves when the card is turned over. The card's own cost joins those
 * of both faces, which is right only when they share a side, as on a split card.
 */
export const Cost = memo(function Cost() {
  const { card, printing, faces } = useCardSelection().details;
  const [front] = faces;
  const cost =
    front && printing.images.length > 1 ? front.manaCost : card.manaCost || front?.manaCost;
  return cost ? <ManaCost cost={cost} /> : null;
});

const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});
export const date = (day: string) => dateFormat.format(new Date(`${day}T00:00:00Z`));

/** One price for each finish the player is looking at. Never a judgment about a shop's price. */
export const MarketPrices = memo(function MarketPrices() {
  const { current, status } = useCardSelection();
  const { filters, options } = useCardShops();
  if (!current) {
    // Holds the space while the printing loads. A failure is explained below.
    return status === "loading" ? <div className="h-10.5" /> : null;
  }
  const { finishes, marketPrices } = current.printing;
  // A shop can report a finish the printing doesn't list. Its market price is unknown, even
  // while another filter hides that listing.
  const reported = current.shops.flatMap(({ lines }) => lines.map(({ finish }): string => finish));
  const shown =
    filters.finish.length === 0
      ? finishes
      : options.finish.filter(
          (finish) =>
            filters.finish.includes(finish) &&
            (finishes.includes(finish) || reported.includes(finish)),
        );
  if (shown.length === 0 && finishes.length > 0) {
    return (
      <p className="text-content-secondary">
        This printing doesn’t come in {filters.finish.join(" or ")}.
      </p>
    );
  }
  const prices = shown.map((finish) => ({
    finish,
    market: finishes.includes(finish) ? marketPrices[finish as Finish] : undefined,
  }));
  const dates = [...new Set(prices.flatMap(({ market }) => (market ? [market.priceDate] : [])))];
  return (
    <div>
      <dl>
        {prices.map(({ finish, market }) => (
          <div key={finish} className="flex justify-between gap-4">
            <dt>
              Market price, {finish}
              {market && dates.length > 1 && `, ${date(market.priceDate)}`}
            </dt>
            <dd className="tabular-nums">
              {market ? (
                `$${market.price}`
              ) : (
                <span className="text-content-secondary">
                  <NoPrice />
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {dates[0] && (
        <p className="text-label text-content-tertiary">
          TCGplayer, from MTGJSON{dates.length === 1 && `, ${date(dates[0])}`}
        </p>
      )}
    </div>
  );
});

/** Mounts folded content only after the player first opens it. */
export function Fold({ title, children }: { title: ReactNode; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="group/fold peer"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="flex min-h-11 cursor-pointer touch-manipulation list-none items-center gap-3 underline-offset-4 hover:underline [&::-webkit-details-marker]:hidden">
        {title}
        <Caret />
      </summary>
      {opened && children}
    </details>
  );
}

const LEGALITY: Record<string, string> = {
  legal: "Legal",
  not_legal: "Not legal",
  banned: "Banned",
  restricted: "Restricted",
};

export function LegalityList({
  formats,
  legalities,
  className,
}: {
  formats: string[];
  legalities: Partial<Record<string, string>>;
  className: string;
}) {
  return (
    <dl className={className}>
      {formats.map((format) => (
        <div key={format} className="flex justify-between gap-3">
          <dt className="first-letter:uppercase">{format}</dt>
          <dd className="text-content-secondary">
            {LEGALITY[legalities[format] ?? ""] ?? legalities[format]}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export const shownFormats = (legalities: Partial<Record<string, string>>) =>
  FORMATS.filter((format) => legalities[format]);

export const Links = memo(function Links() {
  const { details, selected } = useCardSelection();
  const { name } = details.card;
  const elsewhere = [
    selected && {
      site: "Scryfall",
      href: `https://scryfall.com/card/${encodeURIComponent(selected.setCode)}/${encodeURIComponent(selected.collectorNumber)}${selected.language === "en" ? "" : `/${encodeURIComponent(selected.language)}`}`,
    },
    { site: "EDHREC", href: `https://edhrec.com/route/?${new URLSearchParams({ cc: name })}` },
  ].filter((one) => one !== undefined);
  return (
    <p className="flex shrink-0 gap-x-4 text-label text-content-secondary">
      {elsewhere.map(({ site, href }) => (
        <a
          key={site}
          href={href}
          target="_blank"
          rel="noreferrer"
          className={`inline-flex min-h-11 items-center ${textLink}`}
        >
          {site}
          <span className="sr-only"> (new tab)</span>
        </a>
      ))}
    </p>
  );
});

/** Rules and flavor text for each face on this side. */
export const RulesText = memo(function RulesText() {
  const { current, details } = useCardSelection();
  const { faces } = useCardFace();
  return (
    <>
      {faces.map((face) => {
        const stats = [
          face.power !== null && face.toughness !== null && `${face.power}/${face.toughness}`,
          face.loyalty && `Loyalty ${face.loyalty}`,
          face.defense && `Defense ${face.defense}`,
        ].filter(Boolean);
        return (
          <div key={face.name} className="grid gap-3">
            <div>
              {details.faces.length > 1 && <p className="font-semibold">{face.name}</p>}
              <p className="flex flex-wrap items-center gap-x-2 text-content-secondary">
                {face.typeLine}
                {face.manaCost && (
                  <span>
                    <span className="sr-only">Mana cost </span>
                    <Symbols text={face.manaCost} />
                  </span>
                )}
              </p>
            </div>
            {face.oracleText?.split("\n").map((line, index) => (
              // One face's lines never reorder.
              <p key={index} className="text-pretty">
                <Symbols text={line} />
              </p>
            ))}
            {stats.map((stat) => (
              <p key={String(stat)}>{stat}</p>
            ))}
            {current && face.flavorText && (
              <p className="border-t border-border pt-3 text-pretty whitespace-pre-line text-content-secondary">
                {/* Scryfall marks words the card prints upright with asterisks. */}
                <i>{face.flavorText.replaceAll("*", "")}</i>
              </p>
            )}
          </div>
        );
      })}
    </>
  );
});
