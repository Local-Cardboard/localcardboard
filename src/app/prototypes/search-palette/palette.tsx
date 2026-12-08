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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import type { Hours, ShopEntry, Weekday, WeeklyEventEntry } from "@/lib/shop-file";
import { KeyHints, SlidingTabs } from "./parts";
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

async function json<T>(request: Promise<Response>): Promise<T> {
  const response = await request;
  if (!response.ok) throw new Error(`${response.url} failed (${response.status})`);
  return response.json() as Promise<T>;
}

// One request per id at a time. A failed request leaves the cache, so the next call asks again.
function cached<T>(cache: Map<string, Promise<T>>, id: string, load: () => Promise<T>): Promise<T> {
  let found = cache.get(id);
  if (!found) {
    found = load().catch((err: unknown) => {
      cache.delete(id);
      throw err;
    });
    cache.set(id, found);
  }
  return found;
}

// The last id that loaded, with its value. An answer for an id that is no longer asked is dropped.
function useLoaded<T>(id: string | null, load: (id: string) => Promise<T>) {
  const [got, setGot] = React.useState<{ id: string; value: T }>();
  React.useEffect(() => {
    if (id === null) return;
    let live = true;
    load(id).then(
      (value) => {
        if (live) setGot({ id, value });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [id, load]);
  return got;
}

type Answer = { mode: "name" | "syntax"; names: Suggestion[]; confident: boolean; text: string };

const EMPTY_ANSWER: Answer = { mode: "name", names: [], confident: false, text: "" };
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
  return cached(printingsCache, id, async () => {
    const q = new URLSearchParams({ key: s.cardKey, face: s.face, distance });
    const data = await json<CardPrintingsResponse | null>(
      fetch(`/prototypes/search-palette/printings?${q}`),
    );
    printingsValueCache.set(id, { data, at: Date.now() });
    const top = pickDefaultPrinting(data);
    if (top?.image) new Image().src = top.image;
    for (const p of data?.printings.slice(0, 6) ?? []) {
      if (p.thumb) new Image().src = p.thumb;
    }
    return data;
  });
}

function ask(text: string): Promise<SuggestResponse> {
  return json<SuggestResponse>(fetch(`/api/suggest?q=${encodeURIComponent(text)}`));
}

async function loadAnswer(text: string): Promise<Answer> {
  const body = await ask(text);
  if (body.query !== text) throw new Error("Suggest answered another text");
  if (body.mode === "syntax") return { mode: "syntax", names: [], confident: false, text };
  return { mode: "name", names: body.names, confident: body.confident, text };
}

function useSuggest(text: string, distance: PaletteDistance): Answer {
  const got = useLoaded(text.trim() ? text : null, loadAnswer);
  const answer = text.trim() && got ? got.value : EMPTY_ANSWER;
  React.useEffect(() => {
    for (const s of answer.names.slice(0, 4)) void loadPrintings(s, distance).catch(() => {});
  }, [answer, distance]);
  return answer;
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

  const known = s && printingsValueCache.get(id);
  if (known) return { data: known.data, loading: false, failed: false, retry };
  const failed = Boolean(s) && settled?.id === id && settled.failed;
  return { data: undefined, loading: Boolean(s) && !failed, failed, retry };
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
type Found = SetItem | ShopItem;

type SetDetail = {
  code: string;
  symbol: string;
  cards: number;
  top: { name: string; image: string } | null;
} | null;
type ShopDetail = Pick<
  ShopEntry,
  "postalCode" | "website" | "timeZone" | "hours" | "weeklyEvents" | "scheduleCheckedOn"
> | null;

const detailCache = new Map<string, Promise<unknown>>();

function detailQuery(kind: "set" | "shop", key: string): string {
  return `${kind}=${encodeURIComponent(key)}`;
}

function loadDetail(query: string): Promise<unknown> {
  return cached(detailCache, query, async () => {
    const d = await json<unknown>(fetch(`/prototypes/search-palette/detail?${query}`));
    const image = (d as SetDetail)?.top?.image;
    if (image) new Image().src = image;
    return d;
  });
}

function useDetail<T>(kind: "set" | "shop", key: string): T | undefined {
  const id = detailQuery(kind, key);
  const got = useLoaded(id, loadDetail);
  return got?.id === id ? (got.value as T) : undefined;
}

async function loadFound(query: string): Promise<Found[]> {
  const items = await json<Found[]>(fetch(`/prototypes/search-palette/find?${query}`));
  const kind = query.startsWith("scope=sets&") ? "set" : "shop";
  for (const i of items.slice(0, 4)) void loadDetail(detailQuery(kind, i.key)).catch(() => {});
  return items;
}

const recommendedCache = new Map<string, Promise<unknown[]>>();

function loadRecommended(scope: string): Promise<unknown[]> {
  return cached(recommendedCache, scope, () =>
    json<unknown[]>(fetch(`/prototypes/search-palette/find?scope=${scope}&recommended=1`)),
  );
}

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

export function barTextOf(r: Recent): string {
  if (r.kind === "set") return `set:${r.set.code}`;
  if (r.kind === "shop") return `shop:${r.shop.key}`;
  return r.text;
}

const plainText = "min-w-0 truncate text-palette-row";
const note = "px-2 py-2 text-palette-body text-muted-foreground";
const trailingText = "ml-auto shrink-0 text-palette-body";
const paneText = "text-palette-body text-muted-foreground";
const paneCaption = "text-palette-caption text-muted-foreground";

const SCOPES: { id: Scope; label: string }[] = [
  { id: "cards", label: "Cards" },
  { id: "sets", label: "Sets" },
  { id: "shops", label: "Shops" },
];

const HINT: Record<Scope, string> = {
  cards: "Point at a name to see its card.",
  sets: "Point at a set to see it.",
  shops: "Point at a shop to see it.",
};

function dateOf(iso: string | null, options: Intl.DateTimeFormatOptions): string {
  return iso ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", options) : "";
}

type Shown = Exclude<Recent, { kind: "syntax" }>;

type Listed = { item: Shown; lead?: React.ReactNode; trailing?: React.ReactNode };

function SetSymbol({ src }: { src: string | undefined }) {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center">
      {src && (
        <>
          {/* oxlint-disable-next-line next-plugin/no-img-element */}
          <img src={src} alt="" className="max-h-4 max-w-4 object-contain" />
        </>
      )}
    </span>
  );
}

function ItemRow({
  item,
  value,
  lead,
  trailing,
  onSelect,
}: {
  item: Recent;
  value: string;
  lead?: React.ReactNode;
  trailing?: React.ReactNode;
  onSelect: () => void;
}) {
  return (
    <CommandRow value={value} onSelect={onSelect} data-takeover="row">
      {lead}
      {item.kind === "card" ? (
        <span data-takeover="card-name">{item.text}</span>
      ) : (
        <span className={plainText}>{item.text}</span>
      )}
      {trailing}
    </CommandRow>
  );
}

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
              {/* oxlint-disable-next-line next-plugin/no-img-element */}
              <img src={d.symbol} alt="" className="h-8 w-auto max-w-12 object-contain" />
            </>
          )}
        </div>
        <p data-takeover="set-title">{set.name}</p>
        <p className={cn(paneText, "tabular-nums")}>
          {set.code.toUpperCase()} ·{" "}
          {dateOf(set.released, { month: "short", day: "numeric", year: "numeric" })}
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

const DAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY_NAME: Record<Weekday, string> = {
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
  showing: Shown | undefined;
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

type TakeoverMotion = {
  openMs: number;
  dropDelayMs: number;
  settleMs: number;
  staggerMs: number;
  closeMs: number;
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
  if (raw.endsWith("s")) return parseFloat(raw) * 1000;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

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
    const WALL_H = 36;
    const m = readTakeoverMotion();
    const corner = readCssLength("--radius-5xl", 20).toFixed(2);
    const frames = {
      clip: [] as Keyframe[],
      shadowX: [] as Keyframe[],
      shadowY: [] as Keyframe[],
      header: [] as Keyframe[],
      rect: [] as Keyframe[],
      wall: [] as Keyframe[],
      adv: [] as Keyframe[],
      gooVis: [] as Keyframe[],
    };
    const addFrame = (
      offset: number,
      f: {
        l: number;
        r: number;
        b: number;
        headerX: number;
        rectX: number;
        advX: number;
        shadowOp: number;
        gooOp?: number;
      },
    ) => {
      const padL = Math.max(0, OVERSHOOT_PAD + f.l);
      const padR = Math.max(0, OVERSHOOT_PAD + f.r);
      frames.clip.push({
        offset,
        clipPath: `inset(0px ${padR.toFixed(2)}px ${f.b.toFixed(2)}px ${padL.toFixed(2)}px round ${corner}px)`,
      });
      frames.header.push({ offset, transform: `translateX(${f.headerX.toFixed(2)}px)` });
      const visibleW = Math.max(1, targetW - f.l - f.r);
      const visibleH = Math.max(1, totalH - f.b);
      frames.shadowX.push({
        offset,
        transform: `translateX(${f.l.toFixed(2)}px) scaleX(${(visibleW / targetW).toFixed(4)})`,
        opacity: f.shadowOp,
      });
      frames.shadowY.push({ offset, transform: `scaleY(${(visibleH / totalH).toFixed(4)})` });
      if (!g) return;
      frames.rect.push({ offset, transform: `translateX(${f.rectX.toFixed(2)}px)` });
      const wallSy = Math.max(0, Math.min(1, (visibleH - g.pillR * 2) / WALL_H));
      frames.wall.push({
        offset,
        transform: `translate(${f.rectX.toFixed(2)}px, ${g.pillR}px) scaleY(${wallSy.toFixed(4)})`,
      });
      frames.adv.push({ offset, transform: `translateX(${f.advX.toFixed(2)}px)` });
      if (f.gooOp !== undefined) frames.gooVis.push({ offset, opacity: f.gooOp });
    };

    let duration: number;
    if (open) {
      cancelAll();
      duration = m.dropDelayMs + m.openMs;
      const gooFadeEnd = m.settleMs - m.staggerMs / 2;
      for (const t of frameTimes(duration)) {
        const wp = m.spring(t / m.openMs);
        const l = l0 * (1 - wp);
        const r = r0 * (1 - wp);
        const baseAdvX = g ? -g.advTravelX * (1 - m.spring(t / m.settleMs)) : 0;
        addFrame(t / duration, {
          l,
          r,
          b: Math.max(0, b0 * (1 - m.ease((t - m.dropDelayMs) / m.openMs))),
          headerX: l,
          rectX: -r,
          advX: r < 0 ? Math.max(baseAdvX, -r) : baseAdvX,
          shadowOp: Math.min(1, t / m.settleMs),
          gooOp: Math.min(1, Math.max(0, (gooFadeEnd - t) / m.staggerMs)),
        });
      }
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
      duration = m.closeMs;
      for (const t of frameTimes(duration)) {
        const offset = t / duration;
        const p = m.ease(offset);
        addFrame(offset, {
          l: liveL + (l0 - liveL) * p,
          r: liveR + (r0 - liveR) * p,
          b: Math.max(0, liveB + (b0 - liveB) * p),
          headerX: liveHeaderX + (l0 - liveHeaderX) * p,
          rectX: liveRectX + (-r0 - liveRectX) * p,
          advX: g ? liveAdvX + (-g.advTravelX - liveAdvX) * p : 0,
          shadowOp: Math.max(0, liveShadowOp * (1 - offset)),
        });
      }
    }

    const timing: KeyframeAnimationOptions = { duration, fill: "forwards" };
    const clipAnim = clipEl.animate(frames.clip, timing);
    const run = [clipAnim];
    if (shadowXEl) run.push(shadowXEl.animate(frames.shadowX, timing));
    if (shadowYEl) run.push(shadowYEl.animate(frames.shadowY, timing));
    if (headerEl) run.push(headerEl.animate(frames.header, timing));
    if (g && gooSvgEl && gooRectEl && gooWallEl && gooCircleEl && advBtnEl) {
      gooSvgEl.style.opacity = "1";
      run.push(gooRectEl.animate(frames.rect, timing));
      run.push(gooWallEl.animate(frames.wall, timing));
      run.push(gooCircleEl.animate(frames.adv, timing));
      run.push(advBtnEl.animate(frames.adv, timing));
      if (open) run.push(gooSvgEl.animate(frames.gooVis, timing));
    }
    animsRef.current = run;
    if (open) {
      clipAnim.onfinish = () => {
        if (animsRef.current === run) {
          if (gooSvgEl) gooSvgEl.style.opacity = "0";
          cancelAll();
        }
      };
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
  const query = typed.trim().toLowerCase();
  const findId =
    scope !== "cards" && query ? `scope=${scope}&q=${encodeURIComponent(typed)}` : null;
  const foundGot = useLoaded(findId, loadFound);
  const found = findId && foundGot?.id.startsWith(`scope=${scope}&`) ? foundGot.value : [];
  const recommendedGot = useLoaded(scope === "cards" ? null : scope, loadRecommended);
  const recommended = recommendedGot?.id === scope ? recommendedGot.value : [];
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
  const unseen = ({ item }: Listed) => !inRecent.has(keyOf(item));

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

  const select = (r: Recent) => (r.kind === "card" ? openPrintings(r.card) : choose(r));

  const results: Listed[] = (
    scope === "cards"
      ? answer.names.map((card): Listed => ({ item: { kind: "card", text: card.name, card } }))
      : scope === "sets"
        ? (found as SetItem[]).map((set): Listed => ({
            item: { kind: "set", text: set.name, set },
            lead: <SetSymbol src={set.symbol} />,
            trailing: (
              <span className={cn(trailingText, "text-muted-foreground uppercase tabular-nums")}>
                {set.code}
              </span>
            ),
          }))
        : (found as ShopItem[]).map((shop): Listed => ({
            item: { kind: "shop", text: shop.name, shop },
            trailing: (
              <span className={cn(trailingText, "text-muted-foreground")}>{shop.place}</span>
            ),
          }))
  ).filter(unseen);
  const recommendations: Listed[] = query
    ? []
    : scope === "sets"
      ? (recommended as SetItem[])
          .map((set): Listed => ({
            item: { kind: "set", text: set.name, set },
            lead: <SetSymbol src={set.symbol} />,
            trailing: (
              <span className={cn(trailingText, "text-muted-foreground tabular-nums")}>
                {dateOf(set.released, { month: "short", year: "numeric" })}
              </span>
            ),
          }))
          .filter(unseen)
      : scope === "shops"
        ? byOpenNow(recommended as RecommendedShop[])
            .map(({ shop, state }): Listed => ({
              item: { kind: "shop", text: shop.name, shop },
              trailing: state && (
                <span
                  className={cn(
                    trailingText,
                    "tabular-nums",
                    state.open ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {state.short}
                </span>
              ),
            }))
            .filter(unseen)
            .slice(0, 5)
        : [];
  const rows = query ? results : recommendations;
  const syntaxRow =
    scope === "cards" &&
    answer.mode === "syntax" &&
    answer.text === typed &&
    !inRecent.has(`syntax:${query}`);
  const rowValues = [
    ...recentShown.map((_, i) => `recent:${i}`),
    ...(syntaxRow ? ["syntax"] : []),
    ...rows.map(({ item }) => keyOf(item)),
  ];
  const foundSettled = foundGot?.id === findId;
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
  } else if (foundSettled) {
    defaultSelected = rowValues[0] ?? "";
  }
  const current = selected && rowValues.includes(selected) ? selected : defaultSelected;
  const pickedRecent = current.startsWith("recent:")
    ? recentShown[Number(current.slice(7))]
    : undefined;
  const showing: Shown | undefined = pickedRecent
    ? pickedRecent.kind === "syntax"
      ? undefined
      : pickedRecent
    : rows.find(({ item }) => keyOf(item) === current)?.item;

  const previewCard = drillCard ?? (showing?.kind === "card" ? showing.card : undefined);
  const printingsState = useCardPrintings(previewCard, distance);
  const previewPrinting = pickDefaultPrinting(printingsState.data);

  if (drillCard) {
    const chooseCard = () => choose({ kind: "card", text: drillCard.name, card: drillCard });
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
        onConfirmPrinting={chooseCard}
        onViewAllPrintings={chooseCard}
      />
    );
  }

  const noneFound =
    scope === "cards"
      ? answer.mode === "name" && answer.text === typed && answer.names.length === 0
      : foundSettled && found.length === 0;
  const listedRow = ({ item, lead, trailing }: Listed) => (
    <ItemRow
      key={keyOf(item)}
      item={item}
      value={keyOf(item)}
      lead={lead}
      trailing={trailing}
      onSelect={() => select(item)}
    />
  );
  let searchResults: React.ReactNode = null;
  if (syntaxRow) {
    searchResults = (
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
  } else if (noneFound) {
    searchResults = <p className={note}>No {scope} found.</p>;
  } else if (results.length > 0) {
    searchResults = results.map(listedRow);
  }

  const placeholderText = `Search for a ${scope.slice(0, -1)}`;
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
              <div data-takeover="group-1">
                <SlidingTabs
                  label="Search for"
                  options={SCOPES}
                  value={scope}
                  onChange={handleScopeChange}
                  mode="palette"
                />
              </div>
              <CommandItems data-takeover="group-2">
                {recentShown.length > 0 && (
                  <CommandSection heading="Recently viewed" data-takeover="section">
                    {recentShown.map((r, i) => (
                      <ItemRow
                        key={keyOf(r)}
                        item={r}
                        value={`recent:${i}`}
                        lead={
                          <span data-takeover="recent-icon" aria-hidden="true">
                            <ClockIcon className="size-3.5" />
                          </span>
                        }
                        onSelect={() => select(r)}
                      />
                    ))}
                  </CommandSection>
                )}
                {recommendations.length > 0 && (
                  <CommandSection heading="Recommended" data-takeover="section">
                    {recommendations.map(listedRow)}
                  </CommandSection>
                )}
                {query
                  ? searchResults && (
                      <CommandSection heading="Search results" data-takeover="section">
                        {searchResults}
                      </CommandSection>
                    )
                  : recentShown.length === 0 &&
                    recommendations.length === 0 && (
                      <p className={note}>
                        {scope.charAt(0).toUpperCase() + scope.slice(1)} you search for show up
                        here.
                      </p>
                    )}
              </CommandItems>
            </div>
            <Pane showing={showing} scope={scope} printing={previewPrinting} />
          </div>
          <KeyHints
            arrows={["up", "down"]}
            arrowsDo="Move"
            keys={[
              ["Enter", "Open"],
              ["Esc", "Close"],
            ]}
          />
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
