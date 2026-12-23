"use client";

import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import type { StockCoverage, StockLine } from "@localcardboard/contracts";
import { type ReactNode, useId, useState } from "react";
import { Button } from "../button";
import { NoPrice } from "../shop-prices";
import { Caret, Fold, textLink } from "./card-info";
import { type ShopContact, useCard } from "./context";
import {
  age,
  type FilterName,
  label,
  plural,
  reported,
  type Sort,
  SORTS,
  summary,
} from "./listings";

const popup =
  "max-w-[min(320px,calc(100vw-16px))] origin-(--transform-origin) rounded-control border border-border bg-surface-raised text-content-primary shadow-menu transition-[opacity,transform] duration-feedback ease-feedback data-ending-style:opacity-0 data-starting-style:opacity-0 motion-safe:data-ending-style:scale-97 motion-safe:data-starting-style:scale-97";
const item =
  "flex min-h-11 min-w-45 cursor-pointer items-center gap-2.5 px-3.5 outline-none select-none first:rounded-t-[7px] last:rounded-b-[7px] data-highlighted:bg-surface-raised-hover";
const area = "rounded-control bg-surface-shops text-content-on-shops";
const rule = "not-first:border-t not-first:border-content-on-shops/14";

function FilterMenu({ name, title }: { name: FilterName; title: string }) {
  const { options, filters, toggle } = useCard();
  const count = filters[name].length;
  if (options[name].length === 0) return null;
  return (
    <Menu.Root>
      <Menu.Trigger render={<Button variant="secondary" />}>
        {title}
        {count > 0 && <span className="ms-2 tabular-nums">({count})</span>}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="start">
          <Menu.Popup className={popup}>
            {options[name].map((option) => (
              <Menu.CheckboxItem
                key={option}
                checked={filters[name].includes(option)}
                onCheckedChange={() => toggle(name, option)}
                closeOnClick={false}
                className={item}
              >
                <span
                  aria-hidden="true"
                  className="grid size-4.5 place-content-center rounded-inner border border-border-strong"
                >
                  <Menu.CheckboxItemIndicator className="-mt-0.5 block h-2.5 w-1.5 rotate-45 border-r-2 border-b-2 border-content-primary" />
                </span>
                <span className="inline-block first-letter:uppercase">{label(name, option)}</span>
              </Menu.CheckboxItem>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function Toolbar() {
  const { current, filters, filtering, toggle, clear, sort, setSort, shops } = useCard();
  const id = useId();
  const near = current?.shops.some(({ distanceMiles }) => distanceMiles !== undefined);
  const sorts: Record<Sort, string> = {
    shop: near ? "Distance" : "Shop name",
    price: "Price",
    freshness: "Freshness",
  };
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <FilterMenu name="finish" title="Finish" />
        <FilterMenu name="condition" title="Condition" />
        <FilterMenu name="language" title="Language" />
      </div>
      <div className="flex items-center justify-between gap-3">
        <p role="status">{shops.length === 0 ? "No shops" : plural(shops.length, "shop")}</p>
        <div className="flex items-center gap-2">
          <label htmlFor={id} className="text-label text-content-tertiary">
            Sort
          </label>
          <div className="relative">
            <select
              id={id}
              value={sort}
              onChange={(event) =>
                setSort(SORTS.find((one) => one === event.target.value) ?? "shop")
              }
              className="h-11 appearance-none rounded-control border border-border-strong bg-surface-raised ps-3 pe-10"
            >
              {SORTS.map((one) => (
                <option key={one} value={one}>
                  {sorts[one]}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute end-3 top-4.5">
              <Caret />
            </span>
          </div>
        </div>
      </div>
      {filtering && (
        <div className="flex flex-wrap items-center gap-2">
          {(["finish", "condition", "language"] as const).flatMap((name) =>
            filters[name].map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => toggle(name, value)}
                className="relative inline-flex h-9 cursor-pointer items-center gap-2 rounded-control bg-surface-sunken px-3 before:absolute before:inset-x-0 before:-inset-y-1 hover:bg-border"
              >
                <span className="sr-only">Remove filter </span>
                <span className="inline-block first-letter:uppercase">{label(name, value)}</span>
                <span aria-hidden="true">×</span>
              </button>
            )),
          )}
          <button
            type="button"
            onClick={clear}
            className={`min-h-11 cursor-pointer px-1 ${textLink}`}
          >
            Clear all
          </button>
        </div>
      )}
    </div>
  );
}

const CONFIRM = "Contact the shop to confirm the current price.";

function ListingPrice({ price }: { price: string | null }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (price !== null) return <span className="font-semibold tabular-nums">${price}</span>;
  return (
    <Popover.Root open={open} onOpenChange={(next) => setOpen(next)}>
      <Popover.Trigger
        openOnHover
        delay={150}
        aria-describedby={id}
        // Hover and tap open it already. This adds keyboard focus.
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        className="relative cursor-help text-content-on-shops-secondary underline decoration-dotted underline-offset-4 before:absolute before:-inset-y-2.5 before:end-0 before:-start-6"
      >
        <NoPrice />
      </Popover.Trigger>
      <span id={id} hidden>
        {CONFIRM}
      </span>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="end">
          <Popover.Popup initialFocus={false} finalFocus={false} className={popup}>
            <Popover.Description className="max-w-64 px-3 py-2 text-label">
              {CONFIRM}
            </Popover.Description>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Listing({ line, className = "" }: { line: StockLine; className?: string }) {
  const { condition, finish, language, quantity, shopPrice, madeUp } = line;
  return (
    <li className={`flex items-start justify-between gap-3 pt-2 pe-2 ${className}`}>
      <div className="min-w-0">
        <p>
          {label("condition", condition)}, {finish}
        </p>
        <p className="text-label text-content-on-shops-secondary">
          {label("language", language)} ·{" "}
          {quantity === null ? "In stock" : plural(quantity, "copy", "copies")}
          {madeUp && " · Made-up stock"}
        </p>
      </div>
      <ListingPrice price={shopPrice} />
    </li>
  );
}

/** Holds its space from the start, so names don't move when the contacts arrive. */
function ShopActions({ shop, contact }: { shop: string; contact?: ShopContact }) {
  if (!contact) return <span className="size-11 shrink-0" />;
  const { phone, address } = contact;
  const directions = new URLSearchParams({ api: "1", destination: `${shop}, ${address}` });
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={`More for ${shop}`}
        className="-my-1 grid size-11 shrink-0 cursor-pointer place-content-center rounded-control text-label transition-colors duration-feedback ease-feedback hover:bg-content-on-shops/10 data-popup-open:bg-content-on-shops/10"
      >
        <span aria-hidden="true">•••</span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={2} align="end">
          <Menu.Popup className={popup}>
            <Menu.LinkItem
              href={`https://www.google.com/maps/dir/?${directions}`}
              target="_blank"
              rel="noreferrer"
              className={item}
            >
              Directions<span className="sr-only"> (new tab)</span>
            </Menu.LinkItem>
            {phone && (
              <Menu.LinkItem href={`tel:${phone.replace(/[^\d+]/g, "")}`} className={item}>
                Call {phone}
              </Menu.LinkItem>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

const OPEN = { open: "Open now", closed: "Closed now", unknown: "Hours unknown" };

function ShopList() {
  const { shops, contacts } = useCard();
  return (
    <ul className={area}>
      {shops.map((shop) => {
        const { slug, name, distanceMiles, openNow, goPath, lines } = shop;
        const { count, range, unpriced } = summary(lines);
        return (
          <li key={slug} className={`py-3 ps-4 pe-2 ${rule}`}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 grow">
                {goPath ? (
                  // A plain link, so nothing prefetches it. The API counts every visit as a click.
                  <a
                    href={goPath}
                    className={`relative font-semibold before:absolute before:-inset-x-1 before:-inset-y-3 ${textLink}`}
                  >
                    {name}
                  </a>
                ) : (
                  <span className="font-semibold">{name}</span>
                )}
                <p className="text-label text-content-on-shops-secondary tabular-nums">
                  {distanceMiles !== undefined && `${distanceMiles.toFixed(1)} mi · `}
                  {OPEN[openNow]} · Reported {age(reported(shop))}
                </p>
              </div>
              <ShopActions shop={name} contact={contacts?.[slug]} />
            </div>
            {lines.length === 1 ? (
              <ul>
                {lines.map((line) => (
                  <Listing key={slug} line={line} />
                ))}
              </ul>
            ) : (
              <Fold
                title={
                  <>
                    <span className="min-w-0 grow">
                      {count}
                      {lines.some(({ madeUp }) => madeUp) && (
                        <span className="block text-label text-content-on-shops-secondary">
                          Includes made-up stock
                        </span>
                      )}
                    </span>
                    <span className="text-end tabular-nums">
                      {range ? (
                        <span className="font-semibold">{range}</span>
                      ) : (
                        <span className="text-content-on-shops-secondary">
                          <NoPrice />
                        </span>
                      )}
                      {unpriced && (
                        <span className="block text-label text-content-on-shops-secondary">
                          {unpriced}
                        </span>
                      )}
                    </span>
                  </>
                }
              >
                <ul>
                  {lines.map((line) => (
                    <Listing
                      key={`${line.finish} ${line.condition} ${line.language}`}
                      line={line}
                      className="border-t border-content-on-shops/14 pb-2"
                    />
                  ))}
                </ul>
              </Fold>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className={`grid justify-items-start gap-3 p-4 ${area}`}>
      {children}
    </div>
  );
}

function coverageNote({ status, countedShops, shopsWithArrivals }: StockCoverage) {
  switch (status) {
    case "no-shops":
      return "No listed shops in this area.";
    case "unknown":
      return "No shops here have reported stock yet.";
    case "partial":
      return `${shopsWithArrivals} of ${countedShops} shops have reported stock. Stock at the others is unknown.`;
    case "all-reported":
      return countedShops === 1
        ? "The only shop has reported stock."
        : `All ${countedShops} shops have reported stock.`;
  }
}

/** Nothing to list. Says why, and offers the quickest way on. */
function Nobody() {
  const { current, clear, printings, printing, onPrintingChange } = useCard();
  if (current && current.shops.length > 0) {
    return (
      <Notice>
        <p>Your filters hide every listing of this printing.</p>
        <Button variant="secondary" onClick={clear}>
          Clear filters
        </Button>
      </Notice>
    );
  }
  const other = printings.find((one) => one.shopCount > 0 && one.scryfallId !== printing);
  return (
    <Notice>
      <p>No shop has reported this printing.</p>
      {other && (
        <>
          <p>Another printing is in {plural(other.shopCount, "shop")}.</p>
          <Button variant="secondary" onClick={() => onPrintingChange(other.scryfallId)}>
            See {other.setCode.toUpperCase()} #{other.collectorNumber}
          </Button>
        </>
      )}
    </Notice>
  );
}

export function Shops() {
  const { current, status, message, onRetry, shops } = useCard();
  return (
    <section aria-label="Shops" className="grid min-w-0 content-start gap-4">
      {current ? (
        <>
          {current.shops.length > 0 && <Toolbar />}
          {shops.length > 0 ? <ShopList /> : <Nobody />}
          <p className="text-label text-content-tertiary">{coverageNote(current.coverage)}</p>
        </>
      ) : status === "failed" ? (
        <Notice>
          <p>
            This printing didn’t load, so we can’t say which shops have it or what it costs.{" "}
            {message}
          </p>
          <Button variant="secondary" onClick={onRetry}>
            Try again
          </Button>
        </Notice>
      ) : (
        <Loading />
      )}
    </section>
  );
}

export function Loading() {
  return (
    <div role="status" className={area}>
      <span className="sr-only">Loading shop stock…</span>
      {[0, 1, 2].map((row) => (
        <div
          key={row}
          aria-hidden="true"
          className={`grid gap-2 px-4 py-3 motion-safe:animate-pulse ${row > 0 ? "border-t border-content-on-shops/14" : ""}`}
        >
          <span className="h-4.5 w-1/2 rounded-inner bg-content-on-shops/12" />
          <span className="h-4.5 w-4/5 rounded-inner bg-content-on-shops/12" />
        </div>
      ))}
    </div>
  );
}
