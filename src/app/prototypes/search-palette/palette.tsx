"use client";

// Home screen prototype's search palette: unified expanding bar with C2 horizontal-only
// spring bounce, smooth ease-out vertical drop, transitions-pro gooey Advanced button
// morph, small-group staggered entrance with smooth fade-out, and transitions-dev clear
// dissolve and sliding scope tabs.
import * as React from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ClockIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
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
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import type { Hours, ShopEntry, Weekday, WeeklyEventEntry } from "@/lib/shop-file";
import type { CardPrintingOption, CardPrintingsResponse, PaletteDistance } from "./printings-types";
import {
  FoilShimmer,
  isFoilOnly,
  PrintingHeader,
  PrintingsDrillIn,
  pickDefaultPrinting,
  ShimmerWarpFilter,
} from "./printings-view";

type Scope = "cards" | "sets" | "shops";
export type Anchor = { top: number; left: number; width: number; height: number };

type Answer = { mode: "name" | "syntax"; names: Suggestion[]; confident: boolean; text: string };

const EMPTY_ANSWER: Answer = { mode: "name", names: [], confident: false, text: "" };
// Stock and shop prices change, so a card's printings are asked for again once they are five
// minutes old. The old answer shows until the new one arrives.
const PRINTINGS_LIFETIME_MS = 5 * 60_000;
const printingsCache = new Map<string, Promise<CardPrintingsResponse | null>>();
const printingsValueCache = new Map<string, { data: CardPrintingsResponse | null; at: number }>();

function printingsKey(s: Suggestion, distance: PaletteDistance): string {
  return `${s.cardKey}|${s.face}|${distance}`;
}

function loadPrintings(
  s: Suggestion,
  distance: PaletteDistance,
): Promise<CardPrintingsResponse | null> {
  const id = printingsKey(s, distance);
  const known = printingsValueCache.get(id);
  if (known && Date.now() - known.at > PRINTINGS_LIFETIME_MS) printingsCache.delete(id);
  let found = printingsCache.get(id);
  if (!found) {
    const q = new URLSearchParams({ key: s.cardKey, face: s.face, distance });
    found = fetch(`/prototypes/search-palette/printings?${q}`)
      .then((r) => {
        if (!r.ok) throw new Error(`Card printings failed (${r.status})`);
        return r.json() as Promise<CardPrintingsResponse | null>;
      })
      .then((data) => {
        printingsValueCache.set(id, { data, at: Date.now() });
        const top = pickDefaultPrinting(data);
        if (top?.image) new Image().src = top.image;
        if (data) {
          for (const p of data.printings.slice(0, 6)) {
            if (p.thumb) new Image().src = p.thumb;
          }
        }
        return data;
      })
      .catch((err) => {
        printingsCache.delete(id);
        throw err;
      });
    printingsCache.set(id, found);
  }
  return found;
}

async function ask(text: string): Promise<SuggestResponse> {
  const response = await fetch(`/api/suggest?q=${encodeURIComponent(text)}`);
  if (!response.ok) throw new Error(`Suggest failed (${response.status})`);
  return response.json() as Promise<SuggestResponse>;
}

// Keep previous names on show between keystrokes so the list and card do not blink out.
function useSuggest(text: string, distance: PaletteDistance): Answer {
  const [answer, setAnswer] = React.useState<Answer>(EMPTY_ANSWER);
  const trimmed = text.trim();
  React.useEffect(() => {
    if (!trimmed) return;
    let live = true;
    void ask(text)
      .then((body) => {
        if (!live || body.query !== text) return;
        const names = body.mode === "name" ? body.names : [];
        const confident = body.mode === "name" ? body.confident : false;
        names.slice(0, 4).forEach((s) => void loadPrintings(s, distance).catch(() => {}));
        setAnswer({ mode: body.mode, names, confident, text });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [text, trimmed, distance]);
  return trimmed ? answer : EMPTY_ANSWER;
}

type CardPrintingsState = {
  data: CardPrintingsResponse | null | undefined;
  loading: boolean;
  failed: boolean;
  retry: () => void;
};

function useCardPrintings(
  s: Suggestion | undefined,
  distance: PaletteDistance,
): CardPrintingsState {
  const id = s ? printingsKey(s, distance) : "";
  const [attempt, setAttempt] = React.useState(0);
  const [settled, setSettled] = React.useState<{ id: string; failed: boolean } | null>(null);

  React.useEffect(() => {
    if (!s) return;
    let live = true;
    loadPrintings(s, distance).then(
      () => {
        if (live) setSettled({ id, failed: false });
      },
      () => {
        if (live) setSettled({ id, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [s, distance, id, attempt]);

  const retry = React.useCallback(() => {
    setSettled(null);
    setAttempt((n) => n + 1);
  }, []);

  if (!s) return { data: undefined, loading: false, failed: false, retry };
  const known = printingsValueCache.get(id);
  if (known) return { data: known.data, loading: false, failed: false, retry };
  if (settled?.id === id && settled.failed) {
    return { data: undefined, loading: false, failed: true, retry };
  }
  return { data: undefined, loading: true, failed: false, retry };
}

type SetItem = {
  key: string;
  name: string;
  code: string;
  released: string | null;
  cards: number | null;
  symbol?: string;
};
type ShopItem = { key: string; name: string; street: string; place: string; phone?: string };

type SetDetail = {
  code: string;
  symbol: string;
  cards: number;
  top: { name: string; image: string } | null;
} | null;
type Day = Weekday;
type ShopDetail = Pick<
  ShopEntry,
  "postalCode" | "website" | "timeZone" | "hours" | "weeklyEvents" | "scheduleCheckedOn"
> | null;

const detailCache = new Map<string, Promise<unknown>>();

function loadDetail(kind: "set" | "shop", key: string): Promise<unknown> {
  const id = `${kind}:${key}`;
  let found = detailCache.get(id);
  if (!found) {
    found = fetch(`/prototypes/search-palette/detail?${kind}=${encodeURIComponent(key)}`)
      .then((r) => {
        if (!r.ok) throw new Error(`Detail preview failed (${r.status})`);
        return r.json() as Promise<unknown>;
      })
      .then((d) => {
        const image = (d as SetDetail)?.top?.image;
        if (image) new Image().src = image;
        return d;
      })
      .catch((err) => {
        detailCache.delete(id);
        throw err;
      });
    detailCache.set(id, found);
  }
  return found;
}

function useDetail<T>(kind: "set" | "shop", key: string): T | undefined {
  const id = `${kind}:${key}`;
  const [got, setGot] = React.useState<{ id: string; value: T }>();
  React.useEffect(() => {
    let live = true;
    void loadDetail(kind, key)
      .then((value) => live && setGot({ id, value: value as T }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [kind, key, id]);
  return got && got.id === id ? got.value : undefined;
}

type FoundState = { scope: Scope; text: string; items: (SetItem | ShopItem)[] };
const EMPTY_FOUND: FoundState = { scope: "cards", text: "", items: [] };

// Sets or shops for typed text from the prototype lookup route.
function useFind(scope: Scope, text: string): FoundState {
  const [found, setFound] = React.useState<FoundState>(EMPTY_FOUND);
  const trimmed = text.trim();
  React.useEffect(() => {
    if (scope === "cards" || !trimmed) return;
    let live = true;
    void fetch(`/prototypes/search-palette/find?scope=${scope}&q=${encodeURIComponent(text)}`)
      .then((r) => {
        if (!r.ok) throw new Error(`Find failed (${r.status})`);
        return r.json() as Promise<(SetItem | ShopItem)[]>;
      })
      .then((items) => {
        items
          .slice(0, 4)
          .forEach(
            (i) => void loadDetail(scope === "sets" ? "set" : "shop", i.key).catch(() => {}),
          );
        if (live) setFound({ scope, text, items });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [scope, text, trimmed]);
  return scope === "cards" || !trimmed || found.scope !== scope ? EMPTY_FOUND : found;
}

const recommendedCache = new Map<Scope, Promise<unknown[]>>();

function loadRecommended(scope: Scope): Promise<unknown[]> {
  let found = recommendedCache.get(scope);
  if (!found) {
    found = fetch(`/prototypes/search-palette/find?scope=${scope}&recommended=1`)
      .then((r) => {
        if (!r.ok) throw new Error(`Recommendations failed (${r.status})`);
        return r.json() as Promise<unknown[]>;
      })
      .catch((err) => {
        recommendedCache.delete(scope);
        throw err;
      });
    recommendedCache.set(scope, found);
  }
  return found;
}

function useRecommended(scope: Scope): unknown[] {
  const [got, setGot] = React.useState<{ scope: Scope; items: unknown[] }>();
  React.useEffect(() => {
    if (scope === "cards") return;
    let live = true;
    void loadRecommended(scope)
      .then((items) => live && setGot({ scope, items }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [scope]);
  return got && got.scope === scope ? got.items : [];
}

// Recently viewed picks kept in localStorage; ?recent=none starts empty.
export type Recent =
  | { kind: "card"; text: string; card: Suggestion }
  | { kind: "syntax"; text: string }
  | { kind: "set"; text: string; set: SetItem }
  | { kind: "shop"; text: string; shop: ShopItem };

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

const RECENT_KEY = "lcb-prototype-recently-viewed";
const EMPTY_RECENT: Recent[] = [];
const recentListeners = new Set<() => void>();
let recentCacheRaw: string | null | undefined;
let recentCacheParsed: Recent[] = EMPTY_RECENT;
let recentSeedStarted = false;
let recentMutated = false;

function notifyRecentListeners() {
  for (const listener of recentListeners) listener();
}

function writeRecent(next: Recent[]) {
  recentMutated = true;
  const raw = JSON.stringify(next);
  recentCacheRaw = raw;
  recentCacheParsed = next;
  try {
    localStorage.setItem(RECENT_KEY, raw);
  } catch (error) {
    // Storage unavailable; in-memory cache still holds the list.
    if (!(error instanceof DOMException) && !(error instanceof ReferenceError)) throw error;
  }
  notifyRecentListeners();
}

function getRecentSnapshot(): Recent[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (raw === recentCacheRaw) return recentCacheParsed;
    recentCacheRaw = raw;
    recentCacheParsed = raw !== null ? (JSON.parse(raw) as Recent[]) : EMPTY_RECENT;
    return recentCacheParsed;
  } catch {
    return recentCacheParsed;
  }
}

function getServerRecentSnapshot(): Recent[] {
  return EMPTY_RECENT;
}

function subscribeRecent(onStoreChange: () => void) {
  recentListeners.add(onStoreChange);
  const onStorage = (e: StorageEvent) => {
    if (e.key === RECENT_KEY) onStoreChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    recentListeners.delete(onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function useRecentlyViewed() {
  const recent = React.useSyncExternalStore(
    subscribeRecent,
    getRecentSnapshot,
    getServerRecentSnapshot,
  );

  React.useEffect(() => {
    if (new URLSearchParams(location.search).get("recent") === "none") {
      writeRecent([]);
      return;
    }
    try {
      if (localStorage.getItem(RECENT_KEY) !== null) return;
    } catch {
      return;
    }
    if (recentSeedStarted) return;
    recentSeedStarted = true;
    void Promise.all(["Lightning Bolt", "Sol Ring"].map(ask))
      .then((answers) => {
        if (recentMutated || new URLSearchParams(location.search).get("recent") === "none") return;
        try {
          if (localStorage.getItem(RECENT_KEY) !== null) return;
        } catch {
          return;
        }
        const cards = answers.flatMap((a) =>
          a.mode === "name" && a.names[0]
            ? [{ kind: "card" as const, text: a.names[0].name, card: a.names[0] }]
            : [],
        );
        const middle: Recent[] = [
          { kind: "syntax", text: "t:goblin c:r" },
          {
            kind: "set",
            text: "Modern Horizons 2",
            set: {
              key: "mh2",
              name: "Modern Horizons 2",
              code: "mh2",
              released: "2021-06-18",
              cards: 492,
            },
          },
        ];
        const shop: Recent = {
          kind: "shop",
          text: "Board Wipe",
          shop: {
            key: "board-wipe-owasso",
            name: "Board Wipe",
            street: "12656 E 86th Pl N",
            place: "Owasso, OK",
            phone: "(918) 376-4369",
          },
        };
        writeRecent([...cards.slice(0, 1), ...middle, ...cards.slice(1, 2), shop]);
      })
      .catch(() => {});
  }, []);

  const add = React.useCallback((r: Recent) => {
    const now = getRecentSnapshot();
    const next = [r, ...now.filter((o) => keyOf(o) !== keyOf(r))].slice(0, 24);
    writeRecent(next);
  }, []);

  return { recent, add };
}

// What a pick writes into the bar: card name, typed syntax, or set:/shop: search word.
export function barTextOf(r: Recent): string {
  if (r.kind === "set") return `set:${r.set.code}`;
  if (r.kind === "shop") return `shop:${r.shop.key}`;
  return r.text;
}

function Hints() {
  return (
    <div data-takeover="hints">
      <span className="flex items-center gap-2">
        <KbdGroup>
          <Kbd size="palette" aria-label="Up arrow">
            <ArrowUpIcon />
          </Kbd>
          <Kbd size="palette" aria-label="Down arrow">
            <ArrowDownIcon />
          </Kbd>
        </KbdGroup>
        <span>Move</span>
      </span>
      <span className="flex items-center gap-2">
        <Kbd size="palette">Enter</Kbd>
        <span>Open</span>
      </span>
      <span className="flex items-center gap-2">
        <Kbd size="palette">Esc</Kbd>
        <span>Close</span>
      </span>
    </div>
  );
}

// Type roles (DESIGN.md, "Typography"): a set's or shop's name in a row, a message in the
// list, and a row's trailing detail.
const plainText = "min-w-0 truncate text-palette-row";
const note = "px-2 py-2 text-palette-body text-muted-foreground";
const trailing = "ml-auto shrink-0 text-palette-body";

const SCOPES: { id: Scope; label: string }[] = [
  { id: "cards", label: "Cards" },
  { id: "sets", label: "Sets" },
  { id: "shops", label: "Shops" },
];

// Sliding tabs (transitions.dev Tabs sliding) for small option sets: scope pills here,
// distance in the Home screen's search area. Fixed-geometry tracks let the thumb move
// via CSS transform with zero DOM reads or forced reflows on mount.
const TAB_WIDTH_PX = 66;
const TAB_TRACK_PAD_PX = 2;

export function SlidingTabs<T extends string>({
  label,
  options,
  value,
  onChange,
  mode = "compact",
}: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  mode?: "compact" | "palette";
}) {
  const [animate, setAnimate] = React.useState(false);
  const tabRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const activeIndex = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  const pick = (id: T) => {
    if (id !== value) setAnimate(true);
    onChange(id);
  };
  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (options.length === 0) return;
    let nextIndex: number | undefined;
    if (e.key === "ArrowRight") nextIndex = (index + 1) % options.length;
    else if (e.key === "ArrowLeft") nextIndex = (index - 1 + options.length) % options.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = options.length - 1;
    if (nextIndex === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const nextOption = options[nextIndex];
    if (!nextOption) return;
    pick(nextOption.id);
    tabRefs.current[nextIndex]?.focus();
  };
  const trackStyle =
    mode === "palette"
      ? ({ "--tab-count": options.length, "--tab-index": activeIndex } as React.CSSProperties)
      : undefined;
  const pillStyle: React.CSSProperties | undefined =
    mode === "compact"
      ? { transform: `translateX(${TAB_TRACK_PAD_PX + activeIndex * TAB_WIDTH_PX}px)` }
      : undefined;
  return (
    <div
      role="tablist"
      aria-label={label}
      data-t-tabs=""
      data-tabs-mode={mode === "palette" ? "palette" : undefined}
      style={trackStyle}
    >
      <span
        data-t-tabs-pill=""
        data-animate={animate ? "true" : undefined}
        style={pillStyle}
        aria-hidden="true"
      />
      {options.map((o, index) => (
        <ButtonBase
          key={o.id}
          ref={(el) => {
            tabRefs.current[index] = el;
          }}
          type="button"
          role="tab"
          tabIndex={value === o.id ? 0 : -1}
          aria-selected={value === o.id}
          data-t-tab=""
          onMouseDown={(e) => e.preventDefault()}
          onKeyDown={(e) => onTabKeyDown(e, index)}
          onClick={() => pick(o.id)}
        >
          {o.label}
        </ButtonBase>
      ))}
    </div>
  );
}

function Pills({ scope, onScope }: { scope: Scope; onScope: (s: Scope) => void }) {
  return (
    <div data-takeover="group-1">
      <SlidingTabs
        label="Search for"
        options={SCOPES}
        value={scope}
        onChange={onScope}
        mode="palette"
      />
    </div>
  );
}

// A preview pane's metadata and address lines, and its glance details.
const paneText = "text-palette-body text-muted-foreground";
const paneCaption = "text-palette-caption text-muted-foreground";

const HINT: Record<Scope, string> = {
  cards: "Point at a name to see its card.",
  sets: "Point at a set to see it.",
  shops: "Point at a shop to see it.",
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

type Showing =
  | { kind: "card"; card: Suggestion }
  | { kind: "set"; set: SetItem }
  | { kind: "shop"; shop: ShopItem }
  | undefined;

function CardPane({
  card,
  printing,
}: {
  card: Suggestion;
  printing: CardPrintingOption | undefined;
}) {
  return (
    <aside data-takeover="pane" data-pane-kind="card">
      <PrintingHeader printing={printing} />
      <div data-takeover="card-preview-area">
        <div data-takeover="card-picture">
          {printing?.image && (
            <>
              {/* Original Scryfall image keeps artist and copyright line intact. */}
              {/* oxlint-disable-next-line next-plugin/no-img-element */}
              <img
                src={printing.image}
                alt={card.name}
                className="absolute inset-0 size-full object-contain"
              />
            </>
          )}
          {printing && isFoilOnly(printing) && <FoilShimmer />}
        </div>
      </div>
    </aside>
  );
}

function SetPane({ set }: { set: SetItem }) {
  const d = useDetail<SetDetail>("set", set.key);
  return (
    <aside data-takeover="pane" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="mb-2 flex h-8 items-center">
          {d?.symbol && (
            <>
              {/* Original Scryfall set symbol SVG. */}
              {/* oxlint-disable-next-line next-plugin/no-img-element */}
              <img src={d.symbol} alt="" className="h-8 w-auto max-w-12 object-contain" />
            </>
          )}
        </div>
        <p data-takeover="set-title">{set.name}</p>
        <p className={cn(paneText, "tabular-nums")}>
          {set.code.toUpperCase()} · {formatDay(set.released)}
        </p>
        <p className={cn(paneText, "tabular-nums")}>
          {d ? `${d.cards.toLocaleString("en-US")} cards` : " "}
        </p>
      </div>
      <div data-takeover="set-top-wrap">
        {d?.top && (
          <div data-takeover="top-card-column">
            <div data-takeover="card-picture">
              {/* Original Scryfall image keeps artist and copyright line intact. */}
              {/* oxlint-disable-next-line next-plugin/no-img-element */}
              <img
                src={d.top.image}
                alt={d.top.name}
                className="absolute inset-0 size-full object-contain"
              />
            </div>
            <p className={cn("truncate", paneCaption)}>Most played in Commander</p>
          </div>
        )}
      </div>
    </aside>
  );
}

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

const minutesOf = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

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

const EVENT_FORMAT_LABEL: Record<WeeklyEventEntry["format"], string> = {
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

function openLine(hours: Hours | undefined, now: number): OpenState | undefined {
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

type RecommendedShop = ShopItem & { hours?: Hours; timeZone: string };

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

function ShopPane({ shop }: { shop: ShopItem }) {
  const d = useDetail<ShopDetail>("shop", shop.key);
  const now = d ? weekMinute(d.timeZone) : 0;
  const status = d ? openLine(d.hours, now) : undefined;
  const events = (d?.weeklyEvents ?? [])
    .map((e) => ({
      ...e,
      label: e.name ?? EVENT_FORMAT_LABEL[e.format],
      at: DAYS.indexOf(e.day) * 1440 + minutesOf(e.startsAt),
    }))
    .sort((a, b) => ((a.at - now + WEEK) % WEEK) - ((b.at - now + WEEK) % WEEK));
  return (
    <aside data-takeover="pane" className="flex flex-col gap-4 overflow-hidden">
      <div className="flex flex-col gap-1">
        <p data-takeover="shop-title">{shop.name}</p>
        <p
          className={cn(
            "flex items-center gap-1.5 text-palette-body",
            status?.open ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {status && (
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                status.open ? "bg-foreground" : "bg-border-strong",
              )}
            />
          )}
          {status?.text ?? (d ? "Hours not listed" : " ")}
        </p>
      </div>
      <div className="flex flex-col gap-0.5">
        <p className={paneText}>{shop.street}</p>
        <p className={paneText}>
          {shop.place}
          {d ? ` ${d.postalCode}` : ""}
        </p>
        {shop.phone && <p className={cn(paneText, "tabular-nums")}>{shop.phone}</p>}
        {d && <p className={cn("truncate", paneText)}>{siteName(d.website)}</p>}
      </div>
      {events.length > 0 && (
        <div className="flex min-h-0 flex-col gap-2 border-t border-border pt-3">
          <p className="text-palette-label-sm text-muted-foreground">Weekly events</p>
          {events.slice(0, 3).map((e, i) => (
            <div key={`${e.day}-${e.startsAt}-${e.label}-${i}`} className="flex flex-col">
              <p data-takeover="event-title">{e.label}</p>
              <p className={cn(paneCaption, "tabular-nums")}>
                {dayWord(now, e.at)} · {clock(e.at)}
                {fee(e.feeCents)}
              </p>
            </div>
          ))}
          {events.length > 3 && <p className={paneCaption}>{events.length - 3} more each week</p>}
        </div>
      )}
    </aside>
  );
}

function Pane({
  showing,
  scope,
  printing,
}: {
  showing: Showing;
  scope: Scope;
  printing: CardPrintingOption | undefined;
}) {
  if (showing?.kind === "card") return <CardPane card={showing.card} printing={printing} />;
  if (showing?.kind === "set") return <SetPane set={showing.set} />;
  if (showing?.kind === "shop") return <ShopPane shop={showing.shop} />;
  return (
    <aside data-takeover="pane" className="flex items-center justify-center">
      <p data-takeover="pane-hint">{HINT[scope]}</p>
    </aside>
  );
}

const NOUN: Record<Scope, string> = { cards: "cards", sets: "sets", shops: "shops" };
const EMPTY: Record<Scope, string> = {
  cards: "Cards you search for show up here.",
  sets: "Sets you search for show up here.",
  shops: "Shops you search for show up here.",
};

type Viewport = { width: number; height: number };
const DEFAULT_VIEWPORT: Viewport = { width: 1280, height: 800 };
let cachedViewport: Viewport = DEFAULT_VIEWPORT;

function readViewportSnapshot(): Viewport {
  const vv = window.visualViewport;
  const width = window.innerWidth;
  const height = Math.min(window.innerHeight, vv ? Math.round(vv.height) : window.innerHeight);
  if (cachedViewport.width === width && cachedViewport.height === height) return cachedViewport;
  cachedViewport = { width, height };
  return cachedViewport;
}

function serverViewportSnapshot(): Viewport {
  return DEFAULT_VIEWPORT;
}

function subscribeViewport(onStoreChange: () => void) {
  window.addEventListener("resize", onStoreChange);
  window.visualViewport?.addEventListener("resize", onStoreChange);
  return () => {
    window.removeEventListener("resize", onStoreChange);
    window.visualViewport?.removeEventListener("resize", onStoreChange);
  };
}

function subscribeNoop() {
  return () => {};
}

function useViewport(active: boolean) {
  return React.useSyncExternalStore(
    active ? subscribeViewport : subscribeNoop,
    readViewportSnapshot,
    serverViewportSnapshot,
  );
}

// Evaluates cubic-bezier(x1, y1, x2, y2) at normalized time p in [0, 1] so WAAPI
// clip-path, horizontal bounce, header glide, and gooey Advanced button motion stay
// frame-locked on the compositor with zero layout.
function makeCubicBezier(x1: number, y1: number, x2: number, y2: number) {
  return (p: number): number => {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 18; i++) {
      const u = (lo + hi) / 2;
      const x = 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u;
      if (x < p) lo = u;
      else hi = u;
    }
    const u = (lo + hi) / 2;
    return 3 * (1 - u) * (1 - u) * u * y1 + 3 * (1 - u) * u * u * y2 + u * u * u;
  };
}

const OVERSHOOT_PAD = 6;

// WAAPI interpolates linearly between keyframes, so a stop every 8 ms traces the curves.
const FRAME_STEP_MS = 8;

function frameTimes(totalMs: number): number[] {
  const times: number[] = [];
  for (let t = 0; t < totalMs; t += FRAME_STEP_MS) times.push(t);
  times.push(totalMs);
  return times;
}

// The takeover's timing, read from the motion tokens (prototype.css, "Search takeover
// choreography") as each open or close starts, so CSS and the WAAPI clock share one source.
type TakeoverMotion = {
  // The bar widens over openMs; the body drops over openMs after dropDelayMs.
  openMs: number;
  dropDelayMs: number;
  // One stagger before the bar lands: the Advanced button lands and the shadow is full.
  settleMs: number;
  staggerMs: number;
  closeMs: number;
  // Open only: the subtle horizontal bounce. The close never overshoots.
  spring: (p: number) => number;
  ease: (p: number) => number;
};

function readTakeoverMotion(): TakeoverMotion {
  const openMs = readCssNum("--search-takeover-open-dur", 250);
  const staggerMs = readCssNum("--duration-stagger", 40);
  return {
    openMs,
    dropDelayMs: readCssNum("--search-takeover-drop-delay", 80),
    settleMs: openMs - staggerMs,
    staggerMs,
    closeMs: readCssNum("--search-takeover-close-total", 150),
    spring: readBezierVar("--search-takeover-spring", makeCubicBezier(0.34, 1.22, 0.64, 1)),
    ease: readBezierVar("--search-takeover-ease", makeCubicBezier(0.22, 1, 0.36, 1)),
  };
}

function readCssNum(name: string, fallback: number): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!raw) return fallback;
  if (raw.endsWith("ms")) return parseFloat(raw);
  if (raw.endsWith("s") && !raw.endsWith("ms")) return parseFloat(raw) * 1000;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

// A length token in px: rem resolves against the root font size. Before the document exists
// (server render), or for a calc() or var() value, the fallback stands in.
function readCssLength(name: string, fallback: number): number {
  if (typeof document === "undefined") return fallback;
  const root = getComputedStyle(document.documentElement);
  const raw = root.getPropertyValue(name).trim();
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return fallback;
  if (raw.endsWith("rem")) {
    const rootPx = parseFloat(root.fontSize);
    return Number.isFinite(rootPx) && rootPx > 0 ? n * rootPx : fallback;
  }
  return raw.endsWith("px") ? n : fallback;
}

function readBezierVar(name: string, fallback: (p: number) => number): (p: number) => number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const m = raw.match(
    /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/,
  );
  if (!m) return fallback;
  return makeCubicBezier(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]));
}

function parseClipInset(clipPath: string): { r: number; b: number; l: number } | null {
  const m = clipPath.match(/inset\(\s*([-\d.]+)px\s+([-\d.]+)px\s+([-\d.]+)px\s+([-\d.]+)px/);
  if (!m) return null;
  return { r: Number(m[2]), b: Number(m[3]), l: Number(m[4]) };
}

function readTranslateX(el: Element | null): number {
  if (!el) return 0;
  const t = getComputedStyle(el).transform;
  if (!t || t === "none") return 0;
  try {
    return new DOMMatrixReadOnly(t).m41;
  } catch {
    return 0;
  }
}

type GooMetrics = {
  barHeight: number;
  barWidth: number;
  targetWidth: number;
  pillR: number;
  pillRectW: number;
  advEndCx: number;
  advCy: number;
  advR: number;
  advTravelX: number;
  advBtnSize: number;
  filterX: number;
  filterW: number;
};

// Child of DialogPopup so refs are attached on the render Base UI mounts the portal.
// Synchronizes clip-path expansion (with C2 horizontal-only spring bounce inside the 6px
// bleed pad), smooth ease-out vertical drop, shadow, header glide, and the transitions-pro
// SVG gooey morph on one WAAPI clock.
function TakeoverStage({
  open,
  clipL,
  clipR,
  clipB,
  barHeight,
  targetWidth,
  goo,
  headerRef,
  onAdvancedClick,
  children,
}: {
  open: boolean;
  clipL: number;
  clipR: number;
  clipB: number;
  barHeight: number;
  targetWidth: number;
  goo: GooMetrics | null;
  headerRef: React.RefObject<HTMLDivElement | null>;
  onAdvancedClick?: () => void;
  children: React.ReactNode;
}) {
  const clipRef = React.useRef<HTMLDivElement>(null);
  const shadowXRef = React.useRef<HTMLDivElement>(null);
  const shadowYRef = React.useRef<HTMLDivElement>(null);
  const gooSvgRef = React.useRef<SVGSVGElement>(null);
  const gooRectRef = React.useRef<SVGRectElement>(null);
  const gooWallRef = React.useRef<SVGRectElement>(null);
  const gooCircleRef = React.useRef<SVGCircleElement>(null);
  const gooBlurRef = React.useRef<SVGFEGaussianBlurElement>(null);
  const gooMatrixRef = React.useRef<SVGFEColorMatrixElement>(null);
  const advBtnRef = React.useRef<HTMLButtonElement>(null);
  const animsRef = React.useRef<Animation[]>([]);
  const gooFilterId = `t-search-goo-${React.useId().replace(/:/g, "")}`;
  const geometryRef = React.useRef({ clipL, clipR, clipB, barHeight, targetWidth, goo });

  React.useLayoutEffect(() => {
    geometryRef.current = { clipL, clipR, clipB, barHeight, targetWidth, goo };
  }, [clipL, clipR, clipB, barHeight, targetWidth, goo]);

  const cancelAll = React.useCallback(() => {
    for (const a of animsRef.current) a.cancel();
    animsRef.current = [];
  }, []);

  React.useLayoutEffect(() => {
    const clipEl = clipRef.current;
    const shadowXEl = shadowXRef.current;
    const shadowYEl = shadowYRef.current;
    const headerEl = headerRef.current;
    if (!clipEl || typeof clipEl.animate !== "function") return;

    const gooSvgEl = gooSvgRef.current;
    const gooRectEl = gooRectRef.current;
    const gooWallEl = gooWallRef.current;
    const gooCircleEl = gooCircleRef.current;
    const advBtnEl = advBtnRef.current;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      cancelAll();
      if (gooSvgEl) gooSvgEl.style.opacity = "0";
      return;
    }

    if (gooBlurRef.current || gooMatrixRef.current) {
      const blur = readCssNum("--goo-blur", 6.2);
      const slope = readCssNum("--goo-contrast", 24);
      const intercept = -((slope * 11.2) / 24);
      gooBlurRef.current?.setAttribute("stdDeviation", String(blur));
      gooMatrixRef.current?.setAttribute(
        "values",
        `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${slope} ${intercept.toFixed(2)}`,
      );
    }

    const {
      clipL: l0,
      clipR: r0,
      clipB: b0,
      barHeight: barH,
      targetWidth: targetW,
      goo: g,
    } = geometryRef.current;
    const totalH = barH + b0;
    const run: Animation[] = [];
    const WALL_H = 36;
    const m = readTakeoverMotion();
    // The clip's corner follows --radius-5xl, the border layer's corner, at any root font size.
    const corner = readCssLength("--radius-5xl", 20).toFixed(2);

    if (open) {
      cancelAll();
      const openTotal = m.dropDelayMs + m.openMs;
      // The goo layer fades out over one stagger, half a stagger before the button lands.
      const gooFadeEnd = m.settleMs - m.staggerMs / 2;

      const clipFrames: Keyframe[] = [];
      const shadowXFrames: Keyframe[] = [];
      const shadowYFrames: Keyframe[] = [];
      const headerFrames: Keyframe[] = [];
      const rectFrames: Keyframe[] = [];
      const wallFrames: Keyframe[] = [];
      const advFrames: Keyframe[] = [];
      const gooVisFrames: Keyframe[] = [];

      for (const t of frameTimes(openTotal)) {
        const offset = t / openTotal;
        const wp = m.spring(t / m.openMs);
        const hp = m.ease((t - m.dropDelayMs) / m.openMs);
        const l = l0 * (1 - wp);
        const r = r0 * (1 - wp);
        const padL = Math.max(0, OVERSHOOT_PAD + l);
        const padR = Math.max(0, OVERSHOOT_PAD + r);
        const b = Math.max(0, b0 * (1 - hp));
        clipFrames.push({
          offset,
          clipPath: `inset(0px ${padR.toFixed(2)}px ${b.toFixed(2)}px ${padL.toFixed(2)}px round ${corner}px)`,
        });
        headerFrames.push({ offset, transform: `translateX(${l.toFixed(2)}px)` });

        const visibleW = Math.max(1, targetW - l - r);
        const visibleH = Math.max(1, totalH - b);
        const shadowOp = Math.min(1, t / m.settleMs);
        shadowXFrames.push({
          offset,
          transform: `translateX(${l.toFixed(2)}px) scaleX(${(visibleW / targetW).toFixed(4)})`,
          opacity: shadowOp,
        });
        shadowYFrames.push({
          offset,
          transform: `scaleY(${(visibleH / totalH).toFixed(4)})`,
        });

        if (g) {
          rectFrames.push({ offset, transform: `translateX(${(-r).toFixed(2)}px)` });
          const wallSy = Math.max(0, Math.min(1, (visibleH - g.pillR * 2) / WALL_H));
          wallFrames.push({
            offset,
            transform: `translate(${(-r).toFixed(2)}px, ${g.pillR}px) scaleY(${wallSy.toFixed(4)})`,
          });
          const ap = m.spring(t / m.settleMs);
          const baseAdvX = -g.advTravelX * (1 - ap);
          const advX = r < 0 ? Math.max(baseAdvX, -r) : baseAdvX;
          advFrames.push({ offset, transform: `translateX(${advX.toFixed(2)}px)` });
          const gooOpacity = Math.min(1, Math.max(0, (gooFadeEnd - t) / m.staggerMs));
          gooVisFrames.push({ offset, opacity: gooOpacity });
        }
      }

      const timing: KeyframeAnimationOptions = { duration: openTotal, fill: "forwards" };
      const clipAnim = clipEl.animate(clipFrames, timing);
      run.push(clipAnim);
      if (shadowXEl) run.push(shadowXEl.animate(shadowXFrames, timing));
      if (shadowYEl) run.push(shadowYEl.animate(shadowYFrames, timing));
      if (headerEl) run.push(headerEl.animate(headerFrames, timing));
      if (g && gooSvgEl && gooRectEl && gooWallEl && gooCircleEl && advBtnEl) {
        gooSvgEl.style.opacity = "1";
        run.push(gooRectEl.animate(rectFrames, timing));
        run.push(gooWallEl.animate(wallFrames, timing));
        run.push(gooCircleEl.animate(advFrames, timing));
        run.push(advBtnEl.animate(advFrames, timing));
        run.push(gooSvgEl.animate(gooVisFrames, timing));
      }

      animsRef.current = run;
      clipAnim.onfinish = () => {
        if (animsRef.current === run) {
          if (gooSvgEl) gooSvgEl.style.opacity = "0";
          cancelAll();
        }
      };
    } else {
      const parsed = parseClipInset(getComputedStyle(clipEl).clipPath);
      const liveL = parsed ? parsed.l - OVERSHOOT_PAD : 0;
      const liveR = parsed ? parsed.r - OVERSHOOT_PAD : 0;
      const liveB = parsed ? parsed.b : 0;
      const liveHeaderX = readTranslateX(headerEl);
      const liveAdvX = readTranslateX(advBtnEl);
      const liveRectX = readTranslateX(gooRectEl);
      const liveShadowOp = shadowXEl ? Number(getComputedStyle(shadowXEl).opacity) || 0 : 1;
      cancelAll();

      const clipFrames: Keyframe[] = [];
      const shadowXFrames: Keyframe[] = [];
      const shadowYFrames: Keyframe[] = [];
      const headerFrames: Keyframe[] = [];
      const rectFrames: Keyframe[] = [];
      const wallFrames: Keyframe[] = [];
      const advFrames: Keyframe[] = [];

      for (const t of frameTimes(m.closeMs)) {
        const offset = t / m.closeMs;
        const p = m.ease(offset);
        const l = liveL + (l0 - liveL) * p;
        const r = liveR + (r0 - liveR) * p;
        const padL = Math.max(0, OVERSHOOT_PAD + l);
        const padR = Math.max(0, OVERSHOOT_PAD + r);
        const b = Math.max(0, liveB + (b0 - liveB) * p);
        clipFrames.push({
          offset,
          clipPath: `inset(0px ${padR.toFixed(2)}px ${b.toFixed(2)}px ${padL.toFixed(2)}px round ${corner}px)`,
        });
        const hx = liveHeaderX + (l0 - liveHeaderX) * p;
        headerFrames.push({ offset, transform: `translateX(${hx.toFixed(2)}px)` });

        const visibleW = Math.max(1, targetW - l - r);
        const visibleH = Math.max(1, totalH - b);
        shadowXFrames.push({
          offset,
          transform: `translateX(${l.toFixed(2)}px) scaleX(${(visibleW / targetW).toFixed(4)})`,
          opacity: Math.max(0, liveShadowOp * (1 - offset)),
        });
        shadowYFrames.push({
          offset,
          transform: `scaleY(${(visibleH / totalH).toFixed(4)})`,
        });

        if (g) {
          const rx = liveRectX + (-r0 - liveRectX) * p;
          rectFrames.push({ offset, transform: `translateX(${rx.toFixed(2)}px)` });
          const wallSy = Math.max(0, Math.min(1, (visibleH - g.pillR * 2) / WALL_H));
          wallFrames.push({
            offset,
            transform: `translate(${rx.toFixed(2)}px, ${g.pillR}px) scaleY(${wallSy.toFixed(4)})`,
          });
          const ax = liveAdvX + (-g.advTravelX - liveAdvX) * p;
          advFrames.push({ offset, transform: `translateX(${ax.toFixed(2)}px)` });
        }
      }

      const timing: KeyframeAnimationOptions = { duration: m.closeMs, fill: "forwards" };
      run.push(clipEl.animate(clipFrames, timing));
      if (shadowXEl) run.push(shadowXEl.animate(shadowXFrames, timing));
      if (shadowYEl) run.push(shadowYEl.animate(shadowYFrames, timing));
      if (headerEl) run.push(headerEl.animate(headerFrames, timing));
      if (g && gooSvgEl && gooRectEl && gooWallEl && gooCircleEl && advBtnEl) {
        gooSvgEl.style.opacity = "1";
        run.push(gooRectEl.animate(rectFrames, timing));
        run.push(gooWallEl.animate(wallFrames, timing));
        run.push(gooCircleEl.animate(advFrames, timing));
        run.push(advBtnEl.animate(advFrames, timing));
      }
      animsRef.current = run;
    }
  }, [open, cancelAll, headerRef]);

  React.useEffect(() => cancelAll, [cancelAll]);

  const advStyle: React.CSSProperties | undefined = goo
    ? {
        left: `${goo.advEndCx - goo.advBtnSize / 2}px`,
        top: `${goo.advCy - goo.advBtnSize / 2}px`,
        width: `${goo.advBtnSize}px`,
        height: `${goo.advBtnSize}px`,
      }
    : undefined;

  return (
    <div data-takeover="stage">
      <div ref={shadowXRef} data-takeover="shadow-x" aria-hidden="true">
        <div ref={shadowYRef} data-takeover="shadow-y" />
      </div>
      {goo && (
        <svg
          ref={gooSvgRef}
          data-takeover="goo"
          viewBox={`0 0 ${goo.targetWidth} ${goo.barHeight}`}
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <filter
              id={gooFilterId}
              filterUnits="userSpaceOnUse"
              x={goo.filterX}
              y={-28}
              width={goo.filterW}
              height={goo.barHeight + 88}
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur
                ref={gooBlurRef}
                in="SourceGraphic"
                stdDeviation="6.2"
                result="blur"
              />
              <feColorMatrix
                ref={gooMatrixRef}
                in="blur"
                mode="matrix"
                values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -11.2"
                result="goo"
              />
              <feComposite in="SourceGraphic" in2="goo" operator="atop" result="shape" />
            </filter>
          </defs>
          <g filter={`url(#${gooFilterId})`} data-takeover="goo-shapes">
            <rect
              ref={gooRectRef}
              x={goo.targetWidth - goo.pillRectW}
              y={0}
              width={goo.pillRectW}
              height={goo.barHeight}
              rx={goo.pillR}
              ry={goo.pillR}
            />
            <rect
              ref={gooWallRef}
              x={goo.targetWidth - goo.pillRectW}
              y={0}
              width={goo.pillRectW}
              height={36}
            />
            <circle
              ref={gooCircleRef}
              data-takeover="goo-advanced"
              cx={goo.advEndCx}
              cy={goo.advCy}
              r={goo.advR}
            />
          </g>
        </svg>
      )}
      <div ref={clipRef} data-takeover="clip">
        {children}
      </div>
      {goo && onAdvancedClick && (
        <Tooltip>
          <TooltipTrigger
            ref={advBtnRef}
            type="button"
            aria-label="Advanced search"
            aria-haspopup="dialog"
            data-takeover="advanced"
            onClick={onAdvancedClick}
            style={advStyle}
          >
            <span data-takeover="advanced-icon">
              <SlidersHorizontalIcon className="size-4" />
            </span>
          </TooltipTrigger>
          <TooltipContent sideOffset={8}>Advanced search</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

// transitions-dev 13-input-clear-dissolve: runs the per-word glow streak, downward text
// fly-out, and downward placeholder entry on Clear; cancels immediately on typing.
function useClearDissolve({
  inputRef,
  wrapRef,
  mirrorRef,
  placeholderRef,
  glowRef,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  wrapRef: React.RefObject<HTMLDivElement | null>;
  mirrorRef: React.RefObject<HTMLDivElement | null>;
  placeholderRef: React.RefObject<HTMLDivElement | null>;
  glowRef: React.RefObject<HTMLDivElement | null>;
}) {
  const rafRef = React.useRef<number | null>(null);
  const canvasRef = React.useRef<CanvasRenderingContext2D | null>(null);
  const [clearedText, setClearedText] = React.useState("");

  const cancelDom = React.useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (wrapRef.current) delete wrapRef.current.dataset.clearing;
    if (mirrorRef.current) mirrorRef.current.style.cssText = "";
    if (placeholderRef.current) placeholderRef.current.style.cssText = "";
    if (glowRef.current) {
      glowRef.current.style.opacity = "0";
      glowRef.current.style.background = "";
    }
  }, [wrapRef, mirrorRef, placeholderRef, glowRef]);

  const stop = React.useCallback(() => {
    cancelDom();
    setClearedText("");
  }, [cancelDom]);

  const trigger = React.useCallback(
    (text: string) => {
      cancelDom();
      if (!text || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        setClearedText("");
        return;
      }
      const wrap = wrapRef.current;
      const input = inputRef.current;
      const mirror = mirrorRef.current;
      const phold = placeholderRef.current;
      const glow = glowRef.current;
      if (!wrap || !input || !mirror || !phold || !glow) return;

      const ctx =
        canvasRef.current ??
        (canvasRef.current = document.createElement("canvas").getContext("2d"));
      const total = readCssNum("--clear-dur", 850);
      const outDur = readCssNum("--clear-out-dur", 400);
      const inDur = readCssNum("--clear-in-dur", 400);
      const outFly = readCssNum("--clear-out-fly", 12);
      const inFly = readCssNum("--clear-in-fly", 12);
      const blur = readCssNum("--clear-blur", 2);
      const delay = readCssNum("--glow-delay", 40);
      const peakAt = readCssNum("--glow-peak-at", 0.16);
      const isDark = document.documentElement.classList.contains("dark");
      const gOp = isDark ? 0.85 : readCssNum("--glow-opacity", 0.42);
      const spread = readCssNum("--glow-spread", 1.5);
      const easeOut = readBezierVar("--clear-out-ease", makeCubicBezier(0.22, 1, 0.36, 1));
      const easeIn = readBezierVar("--clear-in-ease", makeCubicBezier(0.22, 1, 0.36, 1));

      if (ctx) {
        ctx.font = getComputedStyle(input).font;
        const rgb = isDark ? "255,255,255" : "0,0,0";
        const w = wrap.clientWidth || 280;
        const layers: string[] = [];
        let x = 0;
        for (const seg of text.split(/(\s+)/)) {
          const segW = ctx.measureText(seg).width;
          if (seg.trim()) {
            const cx = x + segW / 2;
            const hw = Math.max(segW * 0.45, 8) * spread;
            const bands: [number, number, number, number][] = [
              [0, 0.8, 7, 0.22],
              [hw * 0.45, 0.55, 8, 0.18],
              [-hw * 0.4, 0.65, 6, 0.16],
              [hw * 0.15, 0.9, 5, 0.14],
            ];
            for (const [dx, rwm, rh, a] of bands) {
              const lx = (((cx + dx) / w) * 100).toFixed(2);
              layers.push(
                `radial-gradient(ellipse ${Math.max(hw * rwm, 2).toFixed(1)}px ${rh}px at ${lx}% 100%, rgba(${rgb},${a}), transparent)`,
              );
            }
          }
          x += segW;
        }
        glow.style.background = layers.join(", ");
      }

      setClearedText(text.replace(/ /g, "\u00a0"));
      wrap.dataset.clearing = "true";
      glow.style.opacity = "0";
      phold.style.transform = `translateY(-${inFly}px)`;
      phold.style.opacity = "0.9";
      phold.style.filter = `blur(${blur}px)`;

      const t0 = performance.now();
      const tick = (now: number) => {
        const el = now - t0;
        const eo = easeOut(Math.min(1, el / outDur));
        mirror.style.transform = `translateY(${(eo * outFly).toFixed(1)}px)`;
        mirror.style.opacity = (1 - eo).toFixed(3);
        mirror.style.filter = `blur(${(eo * blur).toFixed(1)}px)`;

        const ei = easeIn(Math.min(1, el / inDur));
        phold.style.transform = `translateY(${(-inFly + ei * inFly).toFixed(1)}px)`;
        phold.style.opacity = (0.9 + ei * 0.1).toFixed(3);
        phold.style.filter = `blur(${(blur - ei * blur).toFixed(1)}px)`;

        let gVal = 0;
        if (el > delay) {
          const gp = Math.min(1, (el - delay) / Math.max(1, total - delay));
          gVal = gp < peakAt ? gp / peakAt : 1 - (gp - peakAt) / (1 - peakAt);
        }
        glow.style.opacity = (gVal * gOp).toFixed(3);

        if (el < total) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          stop();
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [cancelDom, stop, wrapRef, inputRef, mirrorRef, placeholderRef, glowRef],
  );

  React.useEffect(() => cancelDom, [cancelDom]);
  return { clearedText, trigger, stop, cancelDom };
}

function PaletteInner({
  open,
  initial,
  selectInitial,
  distance,
  recent,
  drillCard,
  onDrillCardChange,
  headerRef,
  goo,
  onOpenChange,
  onChoose,
}: {
  open: boolean;
  initial: string;
  selectInitial: boolean;
  distance: PaletteDistance;
  recent: Recent[];
  drillCard: Suggestion | null;
  onDrillCardChange: (card: Suggestion | null) => void;
  headerRef: React.RefObject<HTMLDivElement | null>;
  goo: GooMetrics | null;
  onOpenChange: (open: boolean) => void;
  onChoose: (r: Recent) => void;
}) {
  const [typed, setTyped] = React.useState(initial);
  const [scope, setScope] = React.useState<Scope>("cards");
  const [selected, setSelected] = React.useState("");
  const [noneTick, setNoneTick] = React.useState(0);
  const userNavRef = React.useRef(false);
  const input = React.useRef<HTMLInputElement>(null);
  const clearWrapRef = React.useRef<HTMLDivElement>(null);
  const clearMirrorRef = React.useRef<HTMLDivElement>(null);
  const clearPlaceholderRef = React.useRef<HTMLDivElement>(null);
  const clearGlowRef = React.useRef<HTMLDivElement>(null);

  const clearDissolve = useClearDissolve({
    inputRef: input,
    wrapRef: clearWrapRef,
    mirrorRef: clearMirrorRef,
    placeholderRef: clearPlaceholderRef,
    glowRef: clearGlowRef,
  });
  const cancelClearDom = clearDissolve.cancelDom;

  React.useEffect(() => {
    if (!open || drillCard) {
      cancelClearDom();
      return;
    }
    const id = requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      if (selectInitial) el.select();
      else el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(id);
  }, [open, drillCard, selectInitial, cancelClearDom]);

  const answer = useSuggest(scope === "cards" ? typed : "", distance);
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

  const choose = (r: Recent) => {
    setTyped(barTextOf(r));
    onChoose(r);
    onDrillCardChange(null);
    onOpenChange(false);
  };

  const openPrintings = (card: Suggestion) => {
    void loadPrintings(card, distance).catch(() => {});
    onDrillCardChange(card);
  };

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

  const previewCard = drillCard ?? (showing?.kind === "card" ? showing.card : undefined);
  const printingsState = useCardPrintings(previewCard, distance);
  const previewPrinting = pickDefaultPrinting(printingsState.data);

  if (drillCard) {
    return (
      <PrintingsDrillIn
        key={`${drillCard.cardKey}|${drillCard.face}|${distance}`}
        cardName={drillCard.name}
        data={printingsState.data}
        loading={printingsState.loading}
        failed={printingsState.failed}
        onRetry={printingsState.retry}
        distance={distance}
        headerRef={headerRef}
        hasAdvanced={Boolean(goo)}
        onBack={() => onDrillCardChange(null)}
        onConfirmPrinting={(_printing: CardPrintingOption) =>
          choose({ kind: "card", text: drillCard.name, card: drillCard })
        }
        onViewAllPrintings={() => choose({ kind: "card", text: drillCard.name, card: drillCard })}
      />
    );
  }

  let results: React.ReactNode = null;
  if (query) {
    if (scope === "cards") {
      if (syntaxRow) {
        results = (
          <CommandRow
            value="syntax"
            onSelect={() => choose({ kind: "syntax", text: typed })}
            data-takeover="row"
          >
            <span className={plainText}>
              <span className="text-muted-foreground">Search for </span>
              {typed}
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
            onSelect={() => openPrintings(s)}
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
          onSelect={() => choose({ kind: "set", text: s.name, set: s })}
          data-takeover="row"
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            {s.symbol && (
              <>
                {/* Original Scryfall set symbol SVG. */}
                {/* oxlint-disable-next-line next-plugin/no-img-element */}
                <img src={s.symbol} alt="" className="max-h-4 max-w-4 object-contain" />
              </>
            )}
          </span>
          <span className={plainText}>{s.name}</span>
          <span className={cn(trailing, "text-muted-foreground uppercase tabular-nums")}>
            {s.code}
          </span>
        </CommandRow>
      ));
    } else if (scope === "shops" && shops.length > 0) {
      results = shops.map((s) => (
        <CommandRow
          key={s.key}
          value={`shop:${s.key}`}
          onSelect={() => choose({ kind: "shop", text: s.name, shop: s })}
          data-takeover="row"
        >
          <span className={plainText}>{s.name}</span>
          <span className={cn(trailing, "text-muted-foreground")}>{s.place}</span>
        </CommandRow>
      ));
    }
  }

  const placeholderText = `Search for ${scope === "cards" ? "a card" : scope === "sets" ? "a set" : "a shop"}`;
  const handleClear = () => {
    if (!typed) return;
    const prev = typed;
    userNavRef.current = false;
    setSelected("");
    setTyped("");
    clearDissolve.trigger(prev);
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  };
  const handleScopeChange = (nextScope: Scope) => {
    userNavRef.current = false;
    setSelected("");
    setScope(nextScope);
  };
  const armUserNav = () => {
    userNavRef.current = true;
    setTimeout(() => {
      userNavRef.current = false;
    }, 0);
  };
  const keepInputFocus = (e: React.SyntheticEvent) => {
    if (document.activeElement === input.current) e.preventDefault();
  };
  const clearRight = OVERSHOOT_PAD + (goo ? goo.advBtnSize + 12 : 8);
  const clearWrapStyle: React.CSSProperties = { right: `${clearRight}px` };

  return (
    <>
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
          if ((e.target as Element | null)?.closest("[cmdk-item]")) {
            armUserNav();
          }
        }}
        loop
        className="relative z-10 flex size-full flex-col"
      >
        <div ref={headerRef} data-takeover="header" data-has-advanced={goo ? "true" : undefined}>
          <SearchIcon aria-hidden="true" className="size-4 shrink-0 opacity-50" />
          <div ref={clearWrapRef} data-t-clear="">
            <CommandField
              ref={input}
              autoFocus
              spellCheck={false}
              autoComplete="off"
              value={typed}
              onValueChange={(value) => {
                if (value) clearDissolve.stop();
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
                  choose({ kind: "syntax", text: typed.trim() });
                }
              }}
              placeholder={placeholderText}
              data-takeover="input"
            />
            <div
              ref={clearMirrorRef}
              data-t-clear-mirror=""
              className="text-palette-input"
              aria-hidden="true"
            >
              {clearDissolve.clearedText}
            </div>
            <div
              ref={clearPlaceholderRef}
              data-t-clear-placeholder=""
              className="text-palette-input"
              aria-hidden="true"
            >
              {placeholderText}
            </div>
            <div ref={clearGlowRef} data-t-clear-glow="" aria-hidden="true" />
          </div>
        </div>
        <div data-takeover="body">
          <div data-takeover="split">
            <div data-takeover="main-col">
              <Pills scope={scope} onScope={handleScopeChange} />
              <CommandItems data-takeover="group-2">
                {recentShown.length > 0 && (
                  <CommandSection heading="Recently viewed" data-takeover="section">
                    {recentShown.map((r, i) => (
                      <CommandRow
                        key={keyOf(r)}
                        value={`recent:${i}`}
                        onSelect={() => (r.kind === "card" ? openPrintings(r.card) : choose(r))}
                        data-takeover="row"
                      >
                        <span data-takeover="recent-icon" aria-hidden="true">
                          <ClockIcon className="size-3.5" />
                        </span>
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
                        onSelect={() => choose({ kind: "set", text: s.name, set: s })}
                        data-takeover="row"
                      >
                        <span className="flex size-4 shrink-0 items-center justify-center">
                          {s.symbol && (
                            <>
                              {/* Original Scryfall set symbol SVG. */}
                              {/* oxlint-disable-next-line next-plugin/no-img-element */}
                              <img
                                src={s.symbol}
                                alt=""
                                className="max-h-4 max-w-4 object-contain"
                              />
                            </>
                          )}
                        </span>
                        <span className={plainText}>{s.name}</span>
                        <span className={cn(trailing, "text-muted-foreground tabular-nums")}>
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
                        onSelect={() => choose({ kind: "shop", text: shop.name, shop })}
                        data-takeover="row"
                      >
                        <span className={plainText}>{shop.name}</span>
                        {state && (
                          <span
                            className={cn(
                              trailing,
                              "tabular-nums",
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
            <Pane showing={showing} scope={scope} printing={previewPrinting} />
          </div>
          <Hints />
        </div>
      </CommandRoot>
      <div
        data-takeover="clear-wrap"
        data-empty={typed.length === 0 ? "true" : "false"}
        style={clearWrapStyle}
      >
        <ButtonBase
          type="button"
          aria-label="Clear search"
          tabIndex={typed.length > 0 ? 0 : -1}
          aria-hidden={typed.length === 0}
          data-takeover="clear-btn"
          onPointerDown={keepInputFocus}
          onMouseDown={keepInputFocus}
          onClick={handleClear}
        >
          <XIcon className="size-4" />
        </ButtonBase>
        {goo && <span aria-hidden="true" className="h-4 w-px bg-border" />}
      </div>
    </>
  );
}

// Unified expanding search bar takeover: the resting pill expands horizontally with a
// subtle C2 bounce while the Advanced search button gooey-morphs into the trailing slot,
// the screen dims to 60% (no blur), and the results body drops down smoothly.
export function Palette({
  open,
  openKey,
  initial,
  selectInitial,
  distance = "25",
  anchor,
  advancedAnchor,
  recent,
  onOpenChange,
  onOpenChangeComplete,
  onChoose,
  onAdvanced,
}: {
  open: boolean;
  openKey: number;
  initial: string;
  selectInitial: boolean;
  distance?: PaletteDistance;
  anchor: Anchor | undefined;
  advancedAnchor?: Anchor;
  recent: Recent[];
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  onChoose: (r: Recent) => void;
  onAdvanced?: () => void;
}) {
  const headerRef = React.useRef<HTMLDivElement>(null);
  const [drillState, setDrillState] = React.useState<{
    openKey: number;
    card: Suggestion | null;
  }>({ openKey, card: null });
  const drillCard = drillState.openKey === openKey ? drillState.card : null;
  const setDrillCard = React.useCallback(
    (card: Suggestion | null) => setDrillState({ openKey, card }),
    [openKey],
  );
  const viewport = useViewport(open);

  // The open palette's size comes from --search-palette-width, --search-palette-height and
  // --search-palette-header-height (720 x 576, 48px header), so the detail pane's 324px leaves
  // the main column its 396px. Read once per open (openKey rises with each one) and kept while
  // closing, so the close animates from the size the palette opened at, at any root font size.
  const [paletteSize, setPaletteSize] = React.useState({
    openKey: -1,
    width: 720,
    height: 576,
    headerHeight: 48,
  });
  if (open && paletteSize.openKey !== openKey) {
    setPaletteSize({
      openKey,
      width: readCssLength("--search-palette-width", 720),
      height: readCssLength("--search-palette-height", 576),
      headerHeight: readCssLength("--search-palette-header-height", 48),
    });
  }
  const defaultWidth = Math.min(392, viewport.width - 16);
  const bar = anchor ?? {
    top: 8,
    left: (viewport.width - defaultWidth) / 2,
    width: defaultWidth,
    height: paletteSize.headerHeight,
  };
  const paletteWidth = paletteSize.width;
  const paletteHeight = paletteSize.height;
  const targetWidth = Math.min(paletteWidth, viewport.width - 16);
  const targetLeft = Math.round((viewport.width - targetWidth) / 2);
  const bodyHeight = Math.min(
    paletteHeight - bar.height,
    Math.max(200, viewport.height - bar.top - bar.height - 16),
  );
  const totalHeight = bar.height + bodyHeight;
  const clipL = Math.max(0, bar.left - targetLeft);
  const clipR = Math.max(0, targetWidth - clipL - bar.width);
  const barRightLocal = targetWidth - clipR;

  const goo: GooMetrics | null = React.useMemo(() => {
    if (!advancedAnchor || !onAdvanced) return null;
    const pillR = Math.min(20, bar.height / 2);
    const pillRectW = Math.min(bar.width, 140);
    const advR = Math.min(advancedAnchor.height / 2, bar.height / 2);
    const advStartCx = advancedAnchor.left - targetLeft + advancedAnchor.width / 2;
    const advCy = Math.max(
      advR,
      Math.min(bar.height - advR, advancedAnchor.top - bar.top + advancedAnchor.height / 2),
    );
    const advBtnSize = Math.max(32, bar.height - 8);
    const advEndCx = targetWidth - 8 - advBtnSize / 2;
    const filterX = Math.max(0, Math.floor(barRightLocal - pillRectW - 28));
    const filterW = Math.ceil(targetWidth - filterX + 36);
    return {
      barHeight: bar.height,
      barWidth: bar.width,
      targetWidth,
      pillR,
      pillRectW,
      advEndCx,
      advCy,
      advR,
      advTravelX: advEndCx - advStartCx,
      advBtnSize,
      filterX,
      filterW,
    };
  }, [
    advancedAnchor,
    onAdvanced,
    bar.height,
    bar.width,
    bar.top,
    targetLeft,
    targetWidth,
    barRightLocal,
  ]);

  const handleAdvancedClick = React.useCallback(() => {
    setDrillCard(null);
    onOpenChange(false);
    onAdvanced?.();
  }, [onOpenChange, onAdvanced, setDrillCard]);

  const sheetStyle = {
    "--bar-top": `${bar.top}px`,
    "--bar-h": `${bar.height}px`,
    "--target-left": `${targetLeft}px`,
    "--target-w": `${targetWidth}px`,
    "--total-h": `${totalHeight}px`,
    "--dx": `${bar.left - targetLeft}px`,
    "--sx": String(bar.width / targetWidth),
    "--sy": String(bar.height / totalHeight),
  } as React.CSSProperties;

  return (
    <Dialog
      open={open}
      onOpenChange={(next, eventDetails) => {
        if (!next && drillCard && eventDetails?.reason === "escape-key") {
          setDrillCard(null);
          return;
        }
        if (!next) setDrillCard(null);
        onOpenChange(next);
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <DialogPortal>
        <DialogBackdrop data-takeover="backdrop" />
        <DialogPopup aria-label="Search" data-takeover="popup" style={sheetStyle}>
          <DialogTitle className="sr-only">Search</DialogTitle>
          <ShimmerWarpFilter />
          <TakeoverStage
            open={open}
            clipL={clipL}
            clipR={clipR}
            clipB={bodyHeight}
            barHeight={bar.height}
            targetWidth={targetWidth}
            goo={goo}
            headerRef={headerRef}
            onAdvancedClick={goo ? handleAdvancedClick : undefined}
          >
            <span data-takeover="resting-tint" aria-hidden="true" />
            <span data-takeover="border" aria-hidden="true" />
            <PaletteInner
              key={openKey}
              open={open}
              initial={initial}
              selectInitial={selectInitial}
              distance={distance}
              recent={recent}
              drillCard={drillCard}
              onDrillCardChange={setDrillCard}
              headerRef={headerRef}
              goo={goo}
              onOpenChange={onOpenChange}
              onChoose={onChoose}
            />
          </TakeoverStage>
        </DialogPopup>
      </DialogPortal>
    </Dialog>
  );
}
