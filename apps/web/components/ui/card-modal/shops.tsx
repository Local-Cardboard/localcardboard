"use client";

import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import type { PrintingShop, StockCoverage, StockLine } from "@localcardboard/contracts";
import { memo, type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { Button } from "../button";
import { NoPrice } from "../shop-prices";
import { Fold, textLink } from "./card-info";
import { type ShopContact, useCardContacts, useCardSelection, useCardShops } from "./context";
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
import { area, Loading } from "./loading";
import { item, popup } from "./menu";
import { useDesktop } from "./use-media";

const rule = "not-first:border-t not-first:border-content-on-shops/14";

function FilterMenu({ name, title }: { name: FilterName; title: string }) {
  const { options, filters, toggle } = useCardShops();
  const desktop = useDesktop();
  const count = filters[name].length;
  if (options[name].length === 0) return null;
  return (
    <Menu.Root>
      {desktop ? (
        // The number takes the arrow's place, so four of these still fit on one line.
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
      ) : (
        <Menu.Trigger render={<Button variant="secondary" />}>
          {title}
          {count > 0 && <span className="ms-2 tabular-nums">({count})</span>}
        </Menu.Trigger>
      )}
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

/** The phone's own list of choices. */
function SortSelect() {
  const { sort, setSort } = useCardShops();
  const sorts = useSorts();
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-label text-content-tertiary">
        Sort
      </label>
      <div className="relative">
        <select
          id={id}
          value={sort}
          onChange={(event) => setSort(SORTS.find((one) => one === event.target.value) ?? "shop")}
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
  );
}

function SortMenu() {
  const { sort, setSort } = useCardShops();
  const sorts = useSorts();
  const name = `Sort, now by ${sorts[sort].toLowerCase()}`;
  return (
    <Menu.Root>
      <Menu.Trigger
        render={<Button variant="quiet" aria-label={name} title="Sort" className="ms-auto w-11" />}
      >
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

const Toolbar = memo(function Toolbar() {
  const { sort, shops } = useCardShops();
  const sorts = useSorts();
  const desktop = useDesktop();
  const count = shops.length === 0 ? "No shops" : plural(shops.length, "shop");
  if (desktop) {
    return (
      <div className="grid gap-1">
        <div className="-mx-3 flex flex-wrap items-center">
          <Filters />
          <SortMenu />
        </div>
        <ChosenFilters />
        <p className="text-label text-content-tertiary">
          <span role="status">{count}</span>
          {shops.length > 0 && `, by ${sorts[sort].toLowerCase()}`}
        </p>
      </div>
    );
  }
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Filters />
      </div>
      <div className="flex items-center justify-between gap-3">
        <p role="status">{count}</p>
        <SortSelect />
      </div>
      <ChosenFilters />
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
        className="relative cursor-help text-content-on-shops-secondary underline decoration-dotted underline-offset-4 before:absolute before:-inset-y-2.5 before:end-0 before:-start-6"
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

function Listing({
  line,
  confirmId,
  className = "",
}: {
  line: StockLine;
  confirmId: string;
  className?: string;
}) {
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
      <ListingPrice price={shopPrice} confirmId={confirmId} />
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
          className="border-t border-content-on-shops/14 pb-2"
        />
      ))}
    </ul>
  );
}

function ShopActionsMenu({
  id,
  shop,
  contact,
  anchor,
  open,
  onOpenChange,
  onOpenChangeComplete,
}: {
  id: string;
  shop: string;
  contact: ShopContact;
  anchor: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onOpenChange: (next: boolean, details: Menu.Root.ChangeEventDetails) => void;
  onOpenChangeComplete: (next: boolean) => void;
}) {
  const { phone, address } = contact;
  const directions = new URLSearchParams({ api: "1", destination: `${shop}, ${address}` });
  return (
    <Menu.Root open={open} onOpenChange={onOpenChange} onOpenChangeComplete={onOpenChangeComplete}>
      <Menu.Portal>
        <Menu.Positioner anchor={anchor} sideOffset={2} align="end">
          <Menu.Popup id={id} aria-label={`More for ${shop}`} finalFocus={anchor} className={popup}>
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

/** Mounts the Base UI Menu only when the player opens this shop's actions. */
const ShopActionsButton = memo(function ShopActionsButton({
  shop,
  contact,
}: {
  shop: string;
  contact: ShopContact;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const skipClick = useRef(false);
  const menuId = useId();

  const openMenu = () => {
    setMounted(true);
    setOpen(true);
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={`More for ${shop}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-popup-open={open ? "" : undefined}
        onPointerDown={() => {
          if (!open) skipClick.current = false;
        }}
        onClick={() => {
          if (skipClick.current) {
            skipClick.current = false;
            return;
          }
          if (open) setOpen(false);
          else openMenu();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openMenu();
          }
        }}
        className="-my-1 grid size-11 shrink-0 cursor-pointer place-content-center rounded-control text-label transition-colors duration-feedback ease-feedback hover:bg-content-on-shops/10 data-popup-open:bg-content-on-shops/10"
      >
        <span aria-hidden="true">•••</span>
      </button>
      {mounted && (
        <ShopActionsMenu
          id={menuId}
          shop={shop}
          contact={contact}
          anchor={trigger}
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
        />
      )}
    </>
  );
});

/** Holds its space from the start, so names don't move when the contacts arrive. */
function ShopActions({ slug, shop }: { slug: string; shop: string }) {
  const contacts = useCardContacts();
  const contact = contacts?.[slug];
  if (!contact) return <span className="size-11 shrink-0" />;
  return <ShopActionsButton shop={shop} contact={contact} />;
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
  return (
    <li className={`py-3 ps-4 pe-2 ${rule}`}>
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
        <ShopActions slug={slug} shop={name} />
      </div>
      {lines.length === 1 ? (
        <ul>
          <Listing line={lines[0]!} confirmId={confirmId} />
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
          <ShopListings lines={lines} confirmId={confirmId} />
        </Fold>
      )}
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
      <ul className={area}>
        {shops.map((shop) => (
          <ShopRow key={shop.slug} shop={shop} confirmId={confirmId} />
        ))}
      </ul>
    </>
  );
});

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
});
