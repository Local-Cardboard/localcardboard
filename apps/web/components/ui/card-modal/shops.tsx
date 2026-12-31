"use client";

import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import type { PrintingShop, StockCoverage, StockLine } from "@localcardboard/contracts";
import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "../button";
import { NoPrice } from "../shop-prices";
import { Fold, MarketPrices, textLink } from "./card-info";
import { useCardContacts, useCardSelection, useCardShops } from "./context";
import { Caret, Icon } from "./icon";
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
import { Loading } from "./loading";
import { item, popup } from "./menu";

function FilterMenu({ name, title }: { name: FilterName; title: string }) {
  const { options, filters, toggle } = useCardShops();
  const count = filters[name].length;
  // One option can't narrow anything.
  if (options[name].length < 2 && count === 0) return null;
  return (
    <Menu.Root>
      {/* The number takes the arrow's place, so these still fit on one line. */}
      <Menu.Trigger render={<Button variant="quiet" />}>
        {count > 0 ? (
          <span className="tabular-nums">
            {title} ({count})
          </span>
        ) : (
          <>
            {title}
            <Caret />
          </>
        )}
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

const Filters = () => (
  <>
    <FilterMenu name="finish" title="Finish" />
    <FilterMenu name="condition" title="Condition" />
    <FilterMenu name="language" title="Language" />
  </>
);

function useSorts(): Record<Sort, string> {
  const { current } = useCardSelection();
  const near = current?.shops.some(({ distanceMiles }) => distanceMiles !== undefined);
  return { shop: near ? "Distance" : "Shop name", price: "Price", freshness: "Freshness" };
}

/** Says how the shops are sorted. */
function SortMenu() {
  const { sort, setSort } = useCardShops();
  const sorts = useSorts();
  return (
    <Menu.Root>
      <Menu.Trigger
        render={
          <Button
            variant="quiet"
            aria-label={`${sorts[sort]}, sort shops`}
            title="Sort"
            className="ms-auto"
          />
        }
      >
        {sorts[sort]}
        <Icon name="sort" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="end">
          <Menu.Popup className={popup}>
            <Menu.RadioGroup value={sort} onValueChange={setSort}>
              {SORTS.map((one) => (
                <Menu.RadioItem key={one} value={one} closeOnClick className={item}>
                  <span
                    aria-hidden="true"
                    className="grid size-4.5 place-content-center rounded-full border border-border-strong"
                  >
                    <Menu.RadioItemIndicator className="block size-2 rounded-full bg-content-primary" />
                  </span>
                  {sorts[one]}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** What's switched on, each with a way to switch it off. */
function ChosenFilters() {
  const { filters, filtering, toggle, clear } = useCardShops();
  if (!filtering) return null;
  return (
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
      <button type="button" onClick={clear} className={`min-h-11 cursor-pointer px-1 ${textLink}`}>
        Clear all
      </button>
    </div>
  );
}

/** Only what this printing's listings can use, so one listing shows no controls. */
const Toolbar = memo(function Toolbar() {
  const { current } = useCardSelection();
  const { shops, filtering } = useCardShops();
  const reports = current?.shops ?? [];
  const listings = reports.reduce((sum, { lines }) => sum + lines.length, 0);
  if (listings < 2 && !filtering) return null;
  return (
    <div className="px-4 pt-1 md:px-6">
      <div className="-mx-3 flex flex-wrap items-center">
        <Filters />
        {reports.length > 1 && <SortMenu />}
      </div>
      <ChosenFilters />
      <p role="status" className="sr-only">
        {shops.length === 0 ? "No shops" : plural(shops.length, "shop")}
      </p>
    </div>
  );
});

const CONFIRM = "Contact the shop to confirm the current price.";

/** Mounts the Base UI Popover only while the player inspects this unknown price. */
function UnknownPrice({ confirmId }: { confirmId: string }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const skipClick = useRef(false);

  useEffect(
    () => () => {
      clearTimeout(hoverTimer.current);
      clearTimeout(closeTimer.current);
    },
    [],
  );

  const show = () => {
    clearTimeout(hoverTimer.current);
    clearTimeout(closeTimer.current);
    setMounted(true);
    setOpen(true);
  };
  const hide = () => {
    clearTimeout(hoverTimer.current);
    clearTimeout(closeTimer.current);
    setOpen(false);
  };
  const hideSoon = () => {
    clearTimeout(hoverTimer.current);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 100);
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-describedby={confirmId}
        aria-expanded={open}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch") return;
          clearTimeout(closeTimer.current);
          clearTimeout(hoverTimer.current);
          hoverTimer.current = setTimeout(show, 150);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "touch") return;
          hideSoon();
        }}
        onPointerDown={() => {
          if (!open) skipClick.current = false;
        }}
        onClick={() => {
          if (skipClick.current) {
            skipClick.current = false;
            return;
          }
          if (open) hide();
          else show();
        }}
        // Hover and tap open it already. This adds keyboard focus.
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) show();
        }}
        onBlur={hide}
        className="relative cursor-help text-content-tertiary underline decoration-dotted underline-offset-4 before:absolute before:-inset-y-2.5 before:end-0 before:-start-6"
      >
        <NoPrice />
      </button>
      {mounted && (
        <Popover.Root
          open={open}
          onOpenChange={(next, details) => {
            if (!next && details.reason === "outside-press") {
              const target = details.event?.target;
              if (target instanceof Node && trigger.current?.contains(target)) {
                skipClick.current = true;
              }
            }
            setOpen(next);
          }}
          onOpenChangeComplete={(next) => {
            if (!next) setMounted(false);
          }}
        >
          <Popover.Portal>
            <Popover.Positioner anchor={trigger} sideOffset={6} align="end">
              <Popover.Popup
                initialFocus={false}
                finalFocus={false}
                onPointerEnter={() => clearTimeout(closeTimer.current)}
                onPointerLeave={(event) => {
                  if (event.pointerType === "touch") return;
                  hideSoon();
                }}
                className={popup}
              >
                <Popover.Description className="max-w-64 px-3 py-2 text-label">
                  {CONFIRM}
                </Popover.Description>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
    </>
  );
}

function ListingPrice({ price, confirmId }: { price: string | null; confirmId: string }) {
  if (price !== null) return <span className="font-semibold tabular-nums">${price}</span>;
  return <UnknownPrice confirmId={confirmId} />;
}

/** False when one line above the shops says that all their stock is made up. */
const Tagged = createContext(true);

/** English goes without saying, as nearly every copy is. */
function Copies({ line }: { line: StockLine }) {
  const tagged = useContext(Tagged);
  const { condition, finish, language, quantity, madeUp } = line;
  return (
    <>
      {label("condition", condition)}, {finish}
      {language !== "en" && `, ${label("language", language)}`},{" "}
      {quantity === null ? "in stock" : plural(quantity, "copy", "copies")}
      {tagged && madeUp && (
        <span className="block text-label text-content-secondary">Made-up stock</span>
      )}
    </>
  );
}

function Listing({ line, confirmId }: { line: StockLine; confirmId: string }) {
  return (
    <li className="flex items-start justify-between gap-4 border-t border-border py-2">
      <p className="min-w-0">
        <Copies line={line} />
      </p>
      <ListingPrice price={line.shopPrice} confirmId={confirmId} />
    </li>
  );
}

function ShopListings({ lines, confirmId }: { lines: StockLine[]; confirmId: string }) {
  return (
    <ul>
      {lines.map((line) => (
        <Listing
          key={`${line.finish} ${line.condition} ${line.language}`}
          line={line}
          confirmId={confirmId}
        />
      ))}
    </ul>
  );
}

const contactLink = `inline-flex min-h-11 items-center ${textLink}`;

/** Holds its space from the start, so nothing moves when the contacts arrive. */
function ShopContacts({ slug, shop }: { slug: string; shop: string }) {
  const contact = useCardContacts()?.[slug];
  if (!contact) return <div className="h-11" />;
  const { phone, address } = contact;
  const directions = new URLSearchParams({ api: "1", destination: `${shop}, ${address}` });
  return (
    <div className="flex gap-x-4">
      <a
        href={`https://www.google.com/maps/dir/?${directions}`}
        target="_blank"
        rel="noreferrer"
        className={contactLink}
      >
        Directions<span className="sr-only"> to {shop} (new tab)</span>
      </a>
      {phone && (
        <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className={contactLink}>
          <span className="sr-only">Call {shop}, </span>
          {phone}
        </a>
      )}
    </div>
  );
}

const OPEN = { open: "Open now", closed: "Closed now", unknown: "Hours unknown" };

const ShopRow = memo(function ShopRow({
  shop,
  confirmId,
}: {
  shop: PrintingShop;
  confirmId: string;
}) {
  const { slug, name, distanceMiles, openNow, goPath, lines } = shop;
  const { count, range, unpriced } = summary(lines);
  // Cheapest first, with unknown prices last.
  const [first] = lines;
  const low = first?.shopPrice;
  const tagged = useContext(Tagged);
  return (
    <li className="border-b border-border pt-4 pb-1">
      <div className="flex items-baseline justify-between gap-4">
        {goPath ? (
          // A plain link, so nothing prefetches it. The API counts every visit as a click.
          <a
            href={goPath}
            className={`relative min-w-0 font-semibold before:absolute before:-inset-x-1 before:-inset-y-2.5 ${textLink}`}
          >
            {name}
          </a>
        ) : (
          <span className="min-w-0 font-semibold">{name}</span>
        )}
        {low ? (
          <span className="flex shrink-0 items-baseline gap-3">
            {range !== `$${low}` && <span className="text-label text-content-secondary">from</span>}
            {/* The amber hangs into the margin, so the digits line up with the other prices. */}
            <span className="-me-2 bg-accent px-2 pt-px pb-0.5 font-title text-title text-content-on-accent tabular-nums selection:bg-surface-inverse selection:text-content-inverse">
              ${low}
            </span>
          </span>
        ) : (
          <UnknownPrice confirmId={confirmId} />
        )}
      </div>
      {lines.length === 1 && first ? (
        <p>
          <Copies line={first} />
        </p>
      ) : (
        <>
          <Fold title={unpriced ? `${count}, ${unpriced}` : count}>
            <ShopListings lines={lines} confirmId={confirmId} />
          </Fold>
          {tagged && lines.some(({ madeUp }) => madeUp) && (
            <p className="text-label text-content-secondary peer-open:hidden">
              Includes made-up stock
            </p>
          )}
        </>
      )}
      <div className="flex justify-between gap-x-4 text-label text-content-secondary tabular-nums max-md:flex-col md:items-center">
        <p>
          {distanceMiles !== undefined && `${distanceMiles.toFixed(1)} mi away. `}
          <span className={openNow === "open" ? "font-semibold text-content-open" : ""}>
            {OPEN[openNow]}
          </span>
          , reported {age(reported(shop))}
        </p>
        <ShopContacts slug={slug} shop={name} />
      </div>
    </li>
  );
});

const ShopList = memo(function ShopList() {
  const { shops } = useCardShops();
  const confirmId = useId();
  return (
    <>
      <span id={confirmId} hidden>
        {CONFIRM}
      </span>
      <ul className="px-4 md:px-6">
        {shops.map((shop) => (
          <ShopRow key={shop.slug} shop={shop} confirmId={confirmId} />
        ))}
      </ul>
    </>
  );
});

function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="grid justify-items-start gap-3 px-4 py-5 md:px-6">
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
      return undefined;
  }
}

/** Nothing to list. Says why, and offers the quickest way on. */
function Nobody() {
  const { current, printings, printing, onPrintingChange } = useCardSelection();
  const { clear } = useCardShops();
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

export const Shops = memo(function Shops() {
  const { current, status, message, onRetry } = useCardSelection();
  const { shops } = useCardShops();
  const lines = current?.shops.flatMap((shop) => shop.lines) ?? [];
  const allMadeUp = lines.length > 0 && lines.every(({ madeUp }) => madeUp);
  return (
    <section aria-label="Shops" className="min-w-0">
      {/* First, and in the shops' price column, so it reads as a comparison. */}
      <div className="mx-4 border-b border-border py-3 empty:hidden md:mx-6">
        <MarketPrices />
      </div>
      {current ? (
        <>
          <Toolbar />
          {allMadeUp && (
            <p className="px-4 pt-3 text-label text-content-secondary md:px-6">
              All of this stock is made up for testing.
            </p>
          )}
          <Tagged value={!allMadeUp}>{shops.length > 0 ? <ShopList /> : <Nobody />}</Tagged>
          {/* Worth saying only when some stock is unknown. */}
          {current.coverage.status !== "all-reported" && (
            <p className="px-4 py-4 text-label text-content-secondary md:px-6">
              {coverageNote(current.coverage)}
            </p>
          )}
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
});
