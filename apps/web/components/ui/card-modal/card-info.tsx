"use client";

import type { Finish } from "@localcardboard/contracts";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "../button";
import { NoPrice } from "../shop-prices";
import { useCard } from "./context";
import { plural } from "./listings";

export const textLink = "underline underline-offset-4 hover:decoration-2";
/** Keeps every label's width, so nothing moves when one replaces another. */
const swap = "grid *:invisible *:col-start-1 *:row-start-1 *:data-shown:visible";

/** Rules text with each {symbol} as its letters. */
function Symbols({ text }: { text: string }) {
  return text.split(/(\{[^}]+\})/).map((part, index) =>
    /^\{.+\}$/.test(part) ? (
      <span
        // The parts of one text never reorder.
        key={index}
        className="mx-px inline-block min-w-5 rounded-full border border-border bg-surface-sunken px-1 text-center text-label leading-4.5 font-semibold"
      >
        {part.slice(1, -1)}
      </span>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}

export function ManaCost() {
  const { faces } = useCard();
  const costs = faces.flatMap(({ manaCost }) => (manaCost ? [manaCost] : []));
  if (costs.length === 0) return null;
  return (
    <p>
      <span className="sr-only">Mana cost </span>
      <Symbols text={costs.join(" // ")} />
    </p>
  );
}

export function Credit() {
  const { current, faces } = useCard();
  const artists = [...new Set(faces.flatMap(({ artist }) => (artist ? [artist] : [])))];
  return (
    <p className="text-label text-content-tertiary">
      {/* Another printing's artist would be wrong, so this waits for the right one. */}
      {current && artists.length > 0 ? <i>Illus. {artists.join(" and ")}</i> : "\u00a0"}
      <br />™ &amp; © Wizards of the Coast
    </p>
  );
}

export function SetLine() {
  const { current, selected, status } = useCard();
  const printing = current?.printing;
  const label = selected && `${selected.setCode.toUpperCase()} #${selected.collectorNumber}`;
  // Holds the line while the set's name loads.
  const waiting = status === "failed" ? "Printing details unavailable" : "\u00a0";
  const facts = [
    label,
    printing?.rarity,
    selected?.releasedAt.slice(0, 4),
    printing?.finishes.join(", "),
  ].filter(Boolean);
  return (
    <div className="min-w-0 text-center" aria-live="polite" aria-atomic="true">
      <h3 className="text-heading">
        {printing ? (printing.setName ?? printing.setCode.toUpperCase()) : waiting}
      </h3>
      <p className="text-label text-content-tertiary">{facts.join(" · ")}</p>
    </div>
  );
}

const date = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  });

/** One price for each finish the player is looking at. Never a judgment about a shop's price. */
export function MarketPrices() {
  const { current, filters, options, status } = useCard();
  if (!current) {
    // Holds the space while the printing loads. A failure is explained below.
    return status === "loading" ? <div className="h-16" /> : null;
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
    <div className="grid gap-1">
      <dl className="flex flex-wrap gap-x-6 gap-y-1">
        {prices.map(({ finish, market }) => (
          <div key={finish}>
            <dt className="text-label text-content-tertiary">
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
}

export function Caret() {
  return (
    <span
      aria-hidden="true"
      className="mx-1 -mt-1 block size-2 shrink-0 rotate-45 border-r-[1.5px] border-b-[1.5px] border-current transition-[rotate] duration-feedback ease-feedback group-open/fold:mt-1 group-open/fold:rotate-225 motion-reduce:transition-none"
    />
  );
}

export function Fold({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <details className="group/fold">
      <summary className="flex min-h-11 cursor-pointer touch-manipulation list-none items-center gap-3 underline-offset-4 hover:underline [&::-webkit-details-marker]:hidden">
        {title}
        <Caret />
      </summary>
      {children}
    </details>
  );
}

const FORMATS = ["standard", "pioneer", "modern", "legacy", "vintage", "commander", "pauper"];
const LEGALITY: Record<string, string> = {
  legal: "Legal",
  not_legal: "Not legal",
  banned: "Banned",
  restricted: "Restricted",
};

function Legality() {
  const { legalities } = useCard().details.printing;
  const formats = FORMATS.filter((format) => legalities[format]);
  if (formats.length === 0) return null;
  return (
    <div className="border-t border-border">
      <Fold title={<span className="grow">Format legality</span>}>
        <dl className="grid gap-1 pb-3">
          {formats.map((format) => (
            <div key={format} className="flex justify-between gap-3">
              <dt className="first-letter:uppercase">{format}</dt>
              <dd className="text-content-secondary">
                {LEGALITY[legalities[format] ?? ""] ?? legalities[format]}
              </dd>
            </div>
          ))}
        </dl>
      </Fold>
    </div>
  );
}

function CopyButton({ label, text }: { label: string; text: () => string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text());
      setState("done");
    } catch {
      setState("failed");
    }
    timer.current = setTimeout(() => setState("idle"), 2000);
  };
  return (
    <Button variant="secondary" onClick={() => void copy()}>
      <span className={swap} aria-live="polite">
        <span data-shown={state === "idle" || undefined}>{label}</span>
        <span data-shown={state === "done" || undefined}>Copied</span>
        <span data-shown={state === "failed" || undefined}>Can’t copy</span>
      </span>
    </Button>
  );
}

function Links() {
  const { details, selected, link } = useCard();
  const { name } = details.card;
  const elsewhere = [
    selected && {
      site: "Scryfall",
      href: `https://scryfall.com/card/${encodeURIComponent(selected.setCode)}/${encodeURIComponent(selected.collectorNumber)}${selected.language === "en" ? "" : `/${encodeURIComponent(selected.language)}`}`,
    },
    { site: "EDHREC", href: `https://edhrec.com/route/?${new URLSearchParams({ cc: name })}` },
  ].filter((one) => one !== undefined);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2">
        <CopyButton label="Copy name" text={() => name} />
        <CopyButton label="Copy link" text={() => new URL(link, location.origin).href} />
      </div>
      <p className="flex flex-wrap gap-x-4">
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
    </div>
  );
}

/** Rules and flavor text, always open, then what players need less often. */
export function CardText({ className }: { className: string }) {
  const { faces, current, details } = useCard();
  return (
    <div className={`grid min-w-0 content-start gap-4 ${className}`}>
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
              <p className="text-content-secondary">{face.typeLine}</p>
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
      <Legality />
      <Links />
    </div>
  );
}

export const shopCount = (count: number) => (count === 0 ? "None reported" : plural(count, "shop"));
