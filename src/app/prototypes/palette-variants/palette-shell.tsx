"use client";

import * as React from "react";
import { ClockIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ButtonBase } from "@/components/ui/button";
import {
  CommandField,
  CommandItems,
  CommandRoot,
  CommandRow,
  CommandSection,
} from "@/components/ui/command";
import {
  Dialog,
  DialogBackdrop,
  DialogPopup,
  DialogPortal,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Suggestion } from "@/lib/search/suggest-types";
import { SlidingTabs } from "../search-palette/palette";
import {
  prefetchCardPrintings,
  useCardPrintings,
  useDetail,
  useFind,
  useRecommended,
  useSuggest,
} from "./data";
import type {
  CardPrintingOption,
  CardPrintingsResponse,
  Day,
  Distance,
  InitialPaletteSeed,
  Recent,
  RecommendedShop,
  Scope,
  SetDetail,
  SetItem,
  ShopDetail,
  ShopItem,
  WeeklyEvent,
} from "./types";

const SCOPES: { id: Scope; label: string }[] = [
  { id: "cards", label: "Cards" },
  { id: "sets", label: "Sets" },
  { id: "shops", label: "Shops" },
];

const NOUN: Record<Scope, string> = { cards: "cards", sets: "sets", shops: "shops" };
const EMPTY: Record<Scope, string> = {
  cards: "Cards you search for show up here.",
  sets: "Sets you search for show up here.",
  shops: "Shops you search for show up here.",
};
const HINT: Record<Scope, string> = {
  cards: "Point at a name to see its card.",
  sets: "Point at a set to see it.",
  shops: "Point at a shop to see it.",
};

const plainText = "min-w-0 truncate text-sm";
const note = "px-3 py-2 text-sm text-muted-foreground";
const meta = "text-xs leading-4 text-muted-foreground";

const DAYS: Day[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY_NAME: Record<Day, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};
const WEEK = 7 * 1440;
const EVENT_FORMAT_LABEL: Record<WeeklyEvent["format"], string> = {
  commander: "Commander",
  cedh: "cEDH",
  standard: "Standard",
  pioneer: "Pioneer",
  modern: "Modern",
  legacy: "Legacy",
  vintage: "Vintage",
  pauper: "Pauper",
  draft: "Draft",
  sealed: "Sealed",
  other: "Event",
};

function monthOf(iso: string | null): string {
  if (!iso) return "";
  return new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
  });
}

function formatDay(iso: string | null): string {
  if (!iso) return "";
  return new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function minutesOf(hhmm: string): number {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function clock(at: number): string {
  const m = ((at % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${h % 12 || 12}${mm ? `:${String(mm).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}

function weekMinute(timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const part = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = Object.values(DAY_NAME).indexOf(part("weekday"));
  return day * 1440 + Number(part("hour")) * 60 + Number(part("minute"));
}

function dayWord(now: number, at: number): string {
  const today = Math.floor(now / 1440);
  const day = Math.floor((at % WEEK) / 1440);
  const ahead = (((at - now) % WEEK) + WEEK) % WEEK;
  if (day === today && ahead < 1440) return "Today";
  if (day === (today + 1) % 7 && ahead < 2 * 1440) return "Tomorrow";
  return DAY_NAME[DAYS[day] ?? "mon"];
}

type OpenState = { open: boolean; text: string; short: string; wait: number };

function openLine(hours: RecommendedShop["hours"], now: number): OpenState | undefined {
  if (!hours) return undefined;
  const spans = DAYS.flatMap((day, i) =>
    (hours[day] ?? []).map(([a, b]) => {
      const start = i * 1440 + minutesOf(a);
      let end = i * 1440 + minutesOf(b);
      if (end <= start) end += 1440;
      return { start, end };
    }),
  );
  for (const s of spans) {
    for (const shift of [0, -WEEK]) {
      if (now >= s.start + shift && now < s.end + shift) {
        return {
          open: true,
          text: `Open · closes ${clock(s.end)}`,
          short: `Open until ${clock(s.end)}`,
          wait: s.end + shift - now,
        };
      }
    }
  }
  const wait = (at: number) => (((at - now) % WEEK) + WEEK) % WEEK;
  const next = spans.map((s) => s.start).sort((a, b) => wait(a) - wait(b))[0];
  if (next === undefined) return { open: false, text: "Closed", short: "Closed", wait: WEEK };
  const word = dayWord(now, next);
  const when = word === "Today" ? "" : `${word === "Tomorrow" ? "tomorrow" : word} `;
  return {
    open: false,
    text: `Closed · opens ${when}${clock(next)}`,
    short: `Opens ${when}${clock(next)}`,
    wait: wait(next),
  };
}

function byOpenNow(
  shops: RecommendedShop[],
): { shop: RecommendedShop; state: OpenState | undefined }[] {
  const rankOf = (state: OpenState | undefined) => (!state ? 2 : state.open ? 0 : 1);
  return shops
    .map((shop) => ({ shop, state: openLine(shop.hours, weekMinute(shop.timeZone)) }))
    .sort((a, b) => {
      const rankDiff = rankOf(a.state) - rankOf(b.state);
      if (rankDiff !== 0) return rankDiff;
      if (!a.state || !b.state) return a.shop.name.localeCompare(b.shop.name);
      return a.state.open ? b.state.wait - a.state.wait : a.state.wait - b.state.wait;
    });
}

function fee(cents: number | undefined): string {
  if (cents === undefined) return "";
  if (cents === 0) return " · Free";
  return ` · $${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
}

function siteName(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return host.endsWith("facebook.com") ? "Facebook page" : host;
  } catch {
    return "";
  }
}

function SetPane({ set }: { set: SetItem }) {
  const detail = useDetail<SetDetail>("set", set.key);
  return (
    <aside data-pv="pane" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="mb-1 flex h-8 items-center">
          {detail?.symbol && (
            <>
              {/* Original Scryfall set symbol SVG. */}
              {/* oxlint-disable-next-line next-plugin/no-img-element */}
              <img
                src={detail.symbol}
                alt=""
                data-pv="set-symbol-lg"
                className="h-8 w-auto max-w-12 object-contain"
              />
            </>
          )}
        </div>
        <p data-takeover="set-title">{set.name}</p>
        <p className={cn(meta, "tabular-nums")}>
          {set.code.toUpperCase()} · {formatDay(set.released)}
        </p>
        <p className={cn(meta, "tabular-nums")}>
          {detail ? `${detail.cards.toLocaleString("en-US")} cards` : " "}
        </p>
      </div>
      {detail?.top && (
        <div className="flex flex-col gap-1.5">
          <div data-pv="card-frame">
            {/* Original Scryfall image keeps artist and copyright line intact. */}
            {/* oxlint-disable-next-line next-plugin/no-img-element */}
            <img
              src={detail.top.image}
              alt={detail.top.name}
              className="absolute inset-0 size-full object-contain"
            />
          </div>
          <p className={cn("truncate", meta)}>Most played in Commander</p>
        </div>
      )}
    </aside>
  );
}

function ShopPane({ shop }: { shop: ShopItem }) {
  const detail = useDetail<ShopDetail>("shop", shop.key);
  const now = detail ? weekMinute(detail.timeZone) : 0;
  const status = detail ? openLine(detail.hours, now) : undefined;
  const events = (detail?.weeklyEvents ?? [])
    .map((event) => ({
      ...event,
      label: event.name ?? EVENT_FORMAT_LABEL[event.format],
      at: DAYS.indexOf(event.day) * 1440 + minutesOf(event.startsAt),
    }))
    .sort((a, b) => ((a.at - now + WEEK) % WEEK) - ((b.at - now + WEEK) % WEEK));

  return (
    <aside data-pv="pane" className="flex flex-col gap-4 overflow-hidden">
      <div className="flex flex-col gap-1">
        <p data-takeover="shop-title">{shop.name}</p>
        <p
          className={cn(
            "flex items-center gap-1.5 text-xs leading-4",
            status?.open ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          {status && (
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                status.open ? "bg-success" : "bg-border-strong",
              )}
            />
          )}
          {status?.text ?? (detail ? "Hours not listed" : " ")}
        </p>
      </div>
      <div className="flex flex-col gap-0.5">
        <p className={meta}>{shop.street}</p>
        <p className={meta}>
          {shop.place}
          {detail ? ` ${detail.postalCode}` : ""}
        </p>
        {shop.phone && <p className={cn(meta, "tabular-nums")}>{shop.phone}</p>}
        {detail && <p className={cn("truncate", meta)}>{siteName(detail.website)}</p>}
      </div>
      {events.length > 0 && (
        <div className="flex min-h-0 flex-col gap-2 border-t border-border pt-3">
          <p className={meta}>Weekly events</p>
          {events.slice(0, 3).map((event, i) => (
            <div
              key={`${event.day}-${event.startsAt}-${event.label}-${i}`}
              className="flex flex-col"
            >
              <p data-takeover="event-title">{event.label}</p>
              <p className={cn(meta, "tabular-nums")}>
                {dayWord(now, event.at)} · {clock(event.at)}
                {fee(event.feeCents)}
              </p>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}

const SCOPE_OF: Record<Recent["kind"], Scope> = {
  card: "cards",
  syntax: "cards",
  set: "sets",
  shop: "shops",
};

function keyOf(r: Recent): string {
  if (r.kind === "card") return `card:${r.card.cardKey}`;
  if (r.kind === "set") return `set:${r.set.key}`;
  if (r.kind === "shop") return `shop:${r.shop.key}`;
  return `syntax:${r.text.trim().toLowerCase()}`;
}

function barTextOf(r: Recent): string {
  if (r.kind === "set") return `set:${r.set.code}`;
  if (r.kind === "shop") return `shop:${r.shop.key}`;
  return r.text;
}

export type HintItem = {
  keys: string[];
  label: string;
};

export type CardPaneContext = {
  card: Suggestion;
  data: CardPrintingsResponse | null | undefined;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  distance: Distance;
  openCard: (
    printing: CardPrintingOption | null,
    mode: "all-printings" | "specific-printing",
  ) => void;
};

type Showing =
  | { kind: "card"; card: Suggestion }
  | { kind: "set"; set: SetItem }
  | { kind: "shop"; shop: ShopItem }
  | undefined;

export function PaletteShell({
  open,
  seed,
  recent,
  distance,
  autoFocusInput,
  paneSize = "standard",
  hints,
  overrideHeader,
  overrideLeftBody,
  onPaletteKeyDown,
  onActiveCardChange,
  onOpenCardRow,
  onChooseOther,
  onAdvanced,
  onClose,
  renderCardPane,
}: {
  open: boolean;
  seed: InitialPaletteSeed;
  recent: Recent[];
  distance: Distance;
  autoFocusInput: boolean;
  paneSize?: "standard" | "wide";
  hints?: HintItem[];
  overrideHeader?: React.ReactNode;
  overrideLeftBody?: React.ReactNode;
  onPaletteKeyDown?: (
    e: React.KeyboardEvent<HTMLDivElement>,
    ctx: {
      card: Suggestion | undefined;
      data: CardPrintingsResponse | null | undefined;
      inputFocused: boolean;
    },
  ) => void;
  onActiveCardChange?: (
    card: Suggestion | undefined,
    data: CardPrintingsResponse | null | undefined,
  ) => void;
  onOpenCardRow: (card: Suggestion, data: CardPrintingsResponse | null) => void;
  onChooseOther: (r: Recent) => void;
  onAdvanced: () => void;
  onClose: () => void;
  renderCardPane: (ctx: CardPaneContext) => React.ReactNode;
}) {
  const [typed, setTyped] = React.useState(seed.query);
  const [scope, setScope] = React.useState<Scope>("cards");
  const [selected, setSelected] = React.useState("");
  const [noneTick, setNoneTick] = React.useState(0);
  const userNavRef = React.useRef(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const popupRef = React.useRef<HTMLDivElement>(null);
  const openingRef = React.useRef("");

  React.useEffect(() => {
    if (!open || !autoFocusInput) return;
    const id = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(id);
  }, [open, autoFocusInput]);

  React.useEffect(() => {
    if (!open) return;
    return () => {
      openingRef.current = "";
    };
  }, [open]);

  const answer = useSuggest(scope === "cards" ? typed : "", distance, seed.query, seed.suggestions);
  const found = useFind(scope, typed);
  const recommended = useRecommended(scope);
  const query = typed.trim().toLowerCase();

  const ours = recent.filter((r) => SCOPE_OF[r.kind] === scope);
  const recentShown = query
    ? ours
        .filter(
          (r) => r.text.toLowerCase().includes(query) || barTextOf(r).toLowerCase().includes(query),
        )
        .slice(0, 3)
    : ours.slice(0, 5);
  const inRecent = new Set(
    recentShown.flatMap((r) => [keyOf(r), `syntax:${barTextOf(r).toLowerCase()}`]),
  );

  const sets = (found.items as SetItem[]).filter((s) => !inRecent.has(`set:${s.key}`));
  const shops = (found.items as ShopItem[]).filter((s) => !inRecent.has(`shop:${s.key}`));
  const names = answer.names.filter((s) => !inRecent.has(`card:${s.cardKey}`));
  const syntaxRow =
    scope === "cards" &&
    answer.mode === "syntax" &&
    answer.text === typed &&
    !inRecent.has(`syntax:${query}`);
  const recSets =
    scope === "sets" && !query
      ? (recommended as SetItem[]).filter((s) => !inRecent.has(`set:${s.key}`))
      : [];
  const recShops =
    scope === "shops" && !query
      ? byOpenNow(recommended as RecommendedShop[])
          .filter((r) => !inRecent.has(`shop:${r.shop.key}`))
          .slice(0, 5)
      : [];
  const setRows = query ? sets : recSets;
  const shopRows: ShopItem[] = query ? shops : recShops.map((r) => r.shop);

  const rowValues = [
    ...recentShown.map((_, i) => `recent:${i}`),
    ...(scope === "cards"
      ? !query
        ? []
        : syntaxRow
          ? ["syntax"]
          : answer.mode === "syntax"
            ? []
            : names.map((s) => `card:${s.cardKey}`)
      : scope === "sets"
        ? setRows.map((s) => `set:${s.key}`)
        : shopRows.map((s) => `shop:${s.key}`)),
  ];

  let defaultSelected = "";
  if (!query) {
    defaultSelected = rowValues[0] ?? "";
  } else if (scope === "cards") {
    if (answer.text === typed) {
      if (answer.mode === "syntax") {
        defaultSelected = syntaxRow
          ? "syntax"
          : recentShown[0]?.kind === "syntax" && recentShown[0].text.trim().toLowerCase() === query
            ? "recent:0"
            : "";
      } else if (
        typed === seed.query &&
        recentShown[0]?.kind === "card" &&
        seed.highlightedCard &&
        recentShown[0].card.cardKey === seed.highlightedCard.cardKey
      ) {
        defaultSelected = "recent:0";
      } else if (answer.confident && answer.names[0]) {
        const topKey = answer.names[0].cardKey;
        const recentIdx = recentShown.findIndex(
          (r) => r.kind === "card" && r.card.cardKey === topKey,
        );
        defaultSelected = recentIdx >= 0 ? `recent:${recentIdx}` : `card:${topKey}`;
      }
    }
  } else if (found.text === typed) {
    defaultSelected = rowValues[0] ?? "";
  }

  const current = selected && rowValues.includes(selected) ? selected : defaultSelected;

  let showing: Showing;
  const pickedRecent = current.startsWith("recent:")
    ? recentShown[Number(current.slice(7))]
    : undefined;
  if (pickedRecent?.kind === "card") showing = { kind: "card", card: pickedRecent.card };
  else if (pickedRecent?.kind === "set") showing = { kind: "set", set: pickedRecent.set };
  else if (pickedRecent?.kind === "shop") showing = { kind: "shop", shop: pickedRecent.shop };
  else if (pickedRecent) showing = undefined;
  else if (scope === "cards") {
    const s = names.find((n) => `card:${n.cardKey}` === current);
    if (s) showing = { kind: "card", card: s };
  } else if (scope === "sets") {
    const s = setRows.find((x) => `set:${x.key}` === current);
    if (s) showing = { kind: "set", set: s };
  } else {
    const s = shopRows.find((x) => `shop:${x.key}` === current);
    if (s) showing = { kind: "shop", shop: s };
  }

  const activeCard = showing?.kind === "card" ? showing.card : undefined;
  const printings = useCardPrintings(activeCard, distance);
  const printingsData = printings.data;

  React.useEffect(() => {
    onActiveCardChange?.(activeCard, printingsData);
  }, [activeCard, printingsData, onActiveCardChange]);

  // The chosen row becomes the preview, so a pending or failed request shows there.
  const openCardRow = (value: string, card: Suggestion) => {
    setSelected(value);
    openingRef.current = card.cardKey;
    prefetchCardPrintings(card, distance).then(
      (data) => {
        if (openingRef.current !== card.cardKey) return;
        openingRef.current = "";
        onOpenCardRow(card, data);
      },
      () => {},
    );
  };

  const chooseNonCard = (r: Recent) => {
    onChooseOther(r);
    onClose();
  };

  const armUserNav = () => {
    userNavRef.current = true;
    setTimeout(() => {
      userNavRef.current = false;
    }, 0);
  };

  const handleClear = () => {
    if (!typed) return;
    userNavRef.current = false;
    setSelected("");
    setTyped("");
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  };

  const handleScopeChange = (nextScope: Scope) => {
    userNavRef.current = false;
    setSelected("");
    setScope(nextScope);
  };

  const keepInputFocus = (e: React.SyntheticEvent) => {
    if (document.activeElement === inputRef.current) e.preventDefault();
  };

  let results: React.ReactNode = null;
  if (query) {
    if (scope === "cards") {
      if (syntaxRow) {
        results = (
          <CommandRow
            value="syntax"
            onSelect={() => chooseNonCard({ kind: "syntax", text: typed })}
            data-takeover="row"
          >
            <span className={plainText}>
              Search for <span className="font-medium">{typed}</span>
            </span>
          </CommandRow>
        );
      } else if (answer.mode === "syntax") {
        results = null;
      } else if (answer.text === typed && answer.names.length === 0) {
        results = <p className={note}>No cards found.</p>;
      } else if (names.length > 0) {
        results = names.map((s) => (
          <CommandRow
            key={s.cardKey}
            value={`card:${s.cardKey}`}
            onSelect={() => openCardRow(`card:${s.cardKey}`, s)}
            data-takeover="row"
          >
            <span data-takeover="card-name">{s.name}</span>
          </CommandRow>
        ));
      }
    } else if (found.text === typed && found.items.length === 0) {
      results = <p className={note}>No {NOUN[scope]} found.</p>;
    } else if (scope === "sets" && sets.length > 0) {
      results = sets.map((s) => (
        <CommandRow
          key={s.key}
          value={`set:${s.key}`}
          onSelect={() => chooseNonCard({ kind: "set", text: s.name, set: s })}
          data-takeover="row"
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            {s.symbol && (
              <>
                {/* Original Scryfall set symbol SVG. */}
                {/* oxlint-disable-next-line next-plugin/no-img-element */}
                <img src={s.symbol} alt="" data-pv="set-symbol" />
              </>
            )}
          </span>
          <span className={plainText}>{s.name}</span>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground uppercase tabular-nums">
            {s.code}
          </span>
        </CommandRow>
      ));
    } else if (scope === "shops" && shops.length > 0) {
      results = shops.map((s) => (
        <CommandRow
          key={s.key}
          value={`shop:${s.key}`}
          onSelect={() => chooseNonCard({ kind: "shop", text: s.name, shop: s })}
          data-takeover="row"
        >
          <span className={plainText}>{s.name}</span>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{s.place}</span>
        </CommandRow>
      ));
    }
  }

  const defaultHints: HintItem[] = [
    { keys: ["↑", "↓"], label: "Move" },
    { keys: ["Enter"], label: "Open" },
    { keys: ["Esc"], label: "Close" },
  ];
  const shownHints = hints ?? defaultHints;
  const placeholderText = `Search for ${scope === "cards" ? "a card" : scope === "sets" ? "a set" : "a shop"}`;

  return (
    // trap-focus keeps the variant picker above the scrim clickable while the palette is open.
    <Dialog
      open={open}
      modal="trap-focus"
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPortal>
        <DialogBackdrop data-pv="scrim" />
        <DialogPopup
          ref={popupRef}
          initialFocus={autoFocusInput ? inputRef : popupRef}
          data-pv="palette"
          data-pane-size={paneSize}
          // A focused button keeps its own Enter: cmdk's root would cancel it to choose a row, and a
          // variant would open its highlighted printing. Printing tiles still open their printing.
          onKeyDownCapture={(e) => {
            if (
              e.key === "Enter" &&
              e.target instanceof HTMLButtonElement &&
              !e.target.closest('[data-pv="visual-tile"]')
            ) {
              e.stopPropagation();
            }
          }}
          onKeyDown={(e) => {
            onPaletteKeyDown?.(e, {
              card: activeCard,
              data: printingsData,
              inputFocused: document.activeElement === inputRef.current,
            });
          }}
        >
          <DialogTitle className="sr-only">Search palette</DialogTitle>
          <CommandRoot
            shouldFilter={false}
            value={current || `__none__:${noneTick}`}
            onValueChange={(next) => {
              if (!userNavRef.current) {
                if (!current) setNoneTick((n) => n + 1);
                return;
              }
              userNavRef.current = false;
              setSelected(next);
            }}
            onKeyDown={(e) => {
              if (overrideLeftBody) return;
              if (
                e.key === "ArrowDown" ||
                e.key === "ArrowUp" ||
                e.key === "Home" ||
                e.key === "End" ||
                (e.ctrlKey && (e.key === "n" || e.key === "j" || e.key === "p" || e.key === "k"))
              ) {
                armUserNav();
              }
            }}
            onPointerMoveCapture={(e) => {
              if (overrideLeftBody) return;
              if ((e.target as Element | null)?.closest("[cmdk-item]")) {
                armUserNav();
              }
            }}
            loop
            className="relative flex size-full flex-col"
          >
            {overrideHeader ?? (
              <div data-pv="header">
                <SearchIcon className="size-4 shrink-0 opacity-50" />
                <CommandField
                  ref={inputRef}
                  spellCheck={false}
                  autoComplete="off"
                  value={typed}
                  onValueChange={(value) => {
                    userNavRef.current = false;
                    setSelected("");
                    setTyped(value);
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.nativeEvent.isComposing &&
                      scope === "cards" &&
                      !current &&
                      query
                    ) {
                      e.preventDefault();
                      chooseNonCard({ kind: "syntax", text: typed.trim() });
                    }
                  }}
                  placeholder={placeholderText}
                  data-takeover="input"
                />
                <div data-pv="header-trailing">
                  {typed.length > 0 && (
                    <ButtonBase
                      type="button"
                      aria-label="Clear search"
                      data-pv="header-icon-btn"
                      onPointerDown={keepInputFocus}
                      onMouseDown={keepInputFocus}
                      onClick={handleClear}
                    >
                      <XIcon className="size-4" />
                    </ButtonBase>
                  )}
                  {typed.length > 0 && <span aria-hidden="true" className="h-4 w-px bg-border" />}
                  <Tooltip>
                    <TooltipTrigger
                      type="button"
                      aria-label="Advanced search"
                      data-pv="header-icon-btn"
                      onClick={onAdvanced}
                    >
                      <SlidersHorizontalIcon className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent sideOffset={8}>Advanced search</TooltipContent>
                  </Tooltip>
                </div>
              </div>
            )}

            <span data-pv="header-divider" aria-hidden="true" />

            <div className="flex min-h-0 flex-1">
              {overrideLeftBody ?? (
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="shrink-0 px-3 pt-3 pb-1">
                    <SlidingTabs
                      label="Search for"
                      options={SCOPES}
                      value={scope}
                      onChange={handleScopeChange}
                    />
                  </div>
                  <CommandItems data-pv="list">
                    {recentShown.length > 0 && (
                      <CommandSection heading="Recently viewed" data-takeover="section">
                        {recentShown.map((r, i) => (
                          <CommandRow
                            key={keyOf(r)}
                            value={`recent:${i}`}
                            onSelect={() => {
                              if (r.kind === "card") {
                                openCardRow(`recent:${i}`, r.card);
                              } else {
                                chooseNonCard(r);
                              }
                            }}
                            data-takeover="row"
                          >
                            <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            {r.kind === "card" ? (
                              <span data-takeover="card-name">{r.text}</span>
                            ) : (
                              <span className={plainText}>{r.text}</span>
                            )}
                          </CommandRow>
                        ))}
                      </CommandSection>
                    )}
                    {recSets.length > 0 && (
                      <CommandSection heading="Recommended" data-takeover="section">
                        {recSets.map((s) => (
                          <CommandRow
                            key={s.key}
                            value={`set:${s.key}`}
                            onSelect={() => chooseNonCard({ kind: "set", text: s.name, set: s })}
                            data-takeover="row"
                          >
                            <span className="flex size-4 shrink-0 items-center justify-center">
                              {s.symbol && (
                                <>
                                  {/* Original Scryfall set symbol SVG. */}
                                  {/* oxlint-disable-next-line next-plugin/no-img-element */}
                                  <img src={s.symbol} alt="" data-pv="set-symbol" />
                                </>
                              )}
                            </span>
                            <span className={plainText}>{s.name}</span>
                            <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                              {monthOf(s.released)}
                            </span>
                          </CommandRow>
                        ))}
                      </CommandSection>
                    )}
                    {recShops.length > 0 && (
                      <CommandSection heading="Recommended" data-takeover="section">
                        {recShops.map(({ shop, state }) => (
                          <CommandRow
                            key={shop.key}
                            value={`shop:${shop.key}`}
                            onSelect={() => chooseNonCard({ kind: "shop", text: shop.name, shop })}
                            data-takeover="row"
                          >
                            <span className={plainText}>{shop.name}</span>
                            {state && (
                              <span
                                className={cn(
                                  "ml-auto shrink-0 text-xs tabular-nums",
                                  state.open ? "text-foreground" : "text-muted-foreground",
                                )}
                              >
                                {state.short}
                              </span>
                            )}
                          </CommandRow>
                        ))}
                      </CommandSection>
                    )}
                    {query
                      ? results && (
                          <CommandSection heading="Search results" data-takeover="section">
                            {results}
                          </CommandSection>
                        )
                      : recentShown.length === 0 &&
                        recSets.length === 0 &&
                        recShops.length === 0 && <p className={note}>{EMPTY[scope]}</p>}
                  </CommandItems>
                </div>
              )}

              {showing?.kind === "card" ? (
                renderCardPane({
                  card: showing.card,
                  data: printingsData,
                  loading: printings.loading,
                  failed: printings.failed,
                  retry: printings.retry,
                  distance,
                  openCard: (printing, mode) => {
                    if (!printingsData) return;
                    onOpenCardRow(showing.card, {
                      ...printingsData,
                      representativeId:
                        mode === "specific-printing" && printing
                          ? printing.scryfallId
                          : printingsData.representativeId,
                    });
                  },
                })
              ) : showing?.kind === "set" ? (
                <SetPane set={showing.set} />
              ) : showing?.kind === "shop" ? (
                <ShopPane shop={showing.shop} />
              ) : (
                <aside data-pv="pane" className="flex items-center justify-center">
                  <p data-takeover="pane-hint">{HINT[scope]}</p>
                </aside>
              )}
            </div>

            <div data-pv="hints">
              {shownHints.map((hint, idx) => (
                <span key={`${hint.label}-${idx}`} className="flex items-center gap-1.5">
                  {hint.keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                  <span>{hint.label}</span>
                </span>
              ))}
            </div>
          </CommandRoot>
        </DialogPopup>
      </DialogPortal>
    </Dialog>
  );
}
