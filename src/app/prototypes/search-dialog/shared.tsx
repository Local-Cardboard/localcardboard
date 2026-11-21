// Throwaway search prototype (src/app/prototypes/search-dialog): name matching, the mobile home
// and search screens, and the two placeholder screens mobile and desktop share.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { ChevronLeftIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { cn } from "@/lib/utils";
import { CARDS, type Card } from "./cards";
import styles from "./motion.module.css";

// ── Matching ────────────────────────────────────────────────────────────────────────────────

// One suggestion: the card and where the typed letters sit in its name.
export type Match = { card: Card; start: number; end: number };

const WORD_BREAK = /[\s,/&'-]/;

// Prefix and word matches only, best first: the exact name, then names that start with the
// query as a whole word ("Light of Hope" for "light"), then names that start with it, then names
// with a later word that starts with it. Alphabetical within each rank.
export function suggest(query: string): Match[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const ranked: { match: Match; rank: number }[] = [];
  for (const card of CARDS) {
    const n = card.name.toLowerCase();
    let start = -1;
    for (let i = 0; i <= n.length - q.length; i++) {
      if ((i === 0 || WORD_BREAK.test(n[i - 1]!)) && n.startsWith(q, i)) {
        start = i;
        break;
      }
    }
    if (start < 0) continue;
    const end = start + q.length;
    const wholeWord = end === n.length || WORD_BREAK.test(n[end]!);
    const rank = n === q ? 0 : start === 0 ? (wholeWord ? 1 : 2) : 3;
    ranked.push({ match: { card, start, end }, rank });
  }
  return ranked
    .sort((a, b) => a.rank - b.rank || a.match.card.name.localeCompare(b.match.card.name))
    .map(({ match }) => match);
}

// The typed letters stay in normal weight; the rest of the name, the part the player didn't
// type, is bolder. One rule on mobile and desktop.
export function MatchedName({ match }: { match: Match }) {
  const { name } = match.card;
  return (
    <>
      <span className="font-semibold">{name.slice(0, match.start)}</span>
      <span className="font-normal">{name.slice(match.start, match.end)}</span>
      <span className="font-semibold">{name.slice(match.end)}</span>
    </>
  );
}

export const setLine = (card: Card) => `${card.setName} · ${card.setCode.toUpperCase()}`;

// Scryfall renders each image at several sizes; all are the whole card at 488 × 680.
export const imageAt = (card: Card, size: "small" | "normal") =>
  card.imageUrl.replace("/large/", `/${size}/`);

// A printed Magic card's corner radius, as a share of its width and height.
const CARD_CORNER = "rounded-[4.75%/3.4%]";

// Warm the browser cache so pictures are there by the time a keystroke or hover shows them.
const warmed = new Set<string>();
const loadedUrls = new Set<string>();

export function warm(urls: string[]) {
  for (const url of urls) {
    if (warmed.has(url)) continue;
    warmed.add(url);
    const img = new Image();
    img.onload = () => loadedUrls.add(url);
    img.src = url;
    if (img.complete && img.naturalWidth > 0) loadedUrls.add(url);
  }
}

// The whole card, uncropped at its own ratio: artist and copyright stay in the picture.
// Cached swaps render at opacity 1 with zero motion; uncached images hide stale art while
// loading and fade in over 150ms once decoded (the mobile top hit's appear at once).
export function CardThumb({
  card,
  width,
  size,
}: {
  card: Card;
  width: number | string;
  size: "small" | "normal";
}) {
  const src = imageAt(card, size);
  const imgRef = useRef<HTMLImageElement>(null);
  // Snapshot whether this URL was already warm at mount/src-change so a cold onLoad keeps
  // `cached: false` and plays the 150ms fade-in instead of snapping via data-cached.
  const [swap, setSwap] = useState(() => {
    const already = loadedUrls.has(src);
    return { src, cached: already, loaded: already };
  });
  if (swap.src !== src) {
    const already = loadedUrls.has(src);
    setSwap({ src, cached: already, loaded: already });
  }

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      loadedUrls.add(src);
      setSwap((prev) =>
        prev.src === src && !prev.loaded ? { src, cached: true, loaded: true } : prev,
      );
    }
  }, [src]);

  return (
    <span
      className={cn(
        "relative block shrink-0 bg-muted shadow-[0_0_0_1px_rgb(0_0_0/0.08)]",
        CARD_CORNER,
      )}
      style={{ width, aspectRatio: "488 / 680" }}
    >
      {/* eslint-disable-next-line next-plugin/no-img-element -- throwaway prototype; remote Scryfall CDN */}
      <img
        ref={imgRef}
        src={src}
        alt=""
        decoding="async"
        draggable={false}
        data-cached={swap.cached ? "" : undefined}
        data-loaded={swap.loaded ? "" : undefined}
        onLoad={() => {
          loadedUrls.add(src);
          setSwap((prev) => (prev.src === src ? { ...prev, loaded: true } : prev));
        }}
        className={cn(styles.cardImg, "absolute inset-0 size-full object-contain", CARD_CORNER)}
      />
    </span>
  );
}

// ── Suggestion rows ─────────────────────────────────────────────────────────────────────────

export type SuggestionListProps = {
  matches: Match[];
  onPick: (card: Card, byKey?: boolean) => void;
};

// A plain text row: the card name in Texturina, the typed part highlighted. 48px tall.
export function NameRow({
  match,
  index,
  onPick,
}: {
  match: Match;
  index: number;
  onPick: (card: Card, byKey?: boolean) => void;
}) {
  return (
    <li>
      <button
        type="button"
        data-suggestion={index}
        className={cn(styles.tappable, styles.row, "h-12 px-4")}
        onClick={(e) => onPick(match.card, e.detail === 0)}
      >
        <span data-name className={cn(styles.rowContent, "truncate font-heading text-base")}>
          <MatchedName match={match} />
        </span>
      </button>
    </li>
  );
}

// ── Home screen ─────────────────────────────────────────────────────────────────────────────

const STEPS = [
  ["Search for a card", "Type any card's name, from Lightning Bolt to the newest set."],
  [
    "See which shops have it",
    "Each shop near you that has the card in stock, with its printings and shop prices.",
  ],
  ["Go and get it", "Head to the shop, or reserve copies there when the shop offers that."],
];

export function HomeScreen({
  onOpenSearch,
  barRef,
  inert,
}: {
  onOpenSearch: (byKey?: boolean) => void;
  barRef: Ref<HTMLButtonElement>;
  inert: boolean;
}) {
  const keeper = useRef<HTMLInputElement>(null);
  return (
    <div inert={inert} className="mx-auto min-h-dvh w-full max-w-[430px] bg-background sm:border-x">
      <header className="flex items-center px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-3">
        <span className="font-heading text-lg">Local Cardboard</span>
        <span className="ml-auto text-sm text-muted-foreground">Tulsa</span>
      </header>
      <section className="px-4 pt-10 pb-8">
        <h1 className="font-heading text-3xl leading-tight text-balance">
          Find a card at a shop near you
        </h1>
        <p className="mt-3 text-sm text-pretty text-muted-foreground">
          Local Cardboard shows which game shops in Tulsa have a Magic card in stock, then sends you
          to the shop.
        </p>
        <Button
          ref={barRef}
          variant="outline"
          data-demo="bar"
          onClick={(e) => {
            // iOS raises the keyboard only for a focus inside the tap itself; the search field
            // takes the focus over from this input once the search screen mounts.
            keeper.current?.focus({ preventScroll: true });
            onOpenSearch(e.detail === 0);
          }}
          className={cn(
            styles.tappable,
            styles.press,
            "mt-6 h-12 w-full justify-start gap-3 rounded-xl px-4 text-base font-normal",
          )}
        >
          <SearchIcon className="size-5 shrink-0 text-muted-foreground" />
          <span className="text-muted-foreground">Search for a card</span>
        </Button>
      </section>
      <section className="space-y-3 px-4 pb-36">
        {STEPS.map(([title, text], i) => (
          <div key={title} className="rounded-xl border p-4">
            <p className="text-xs text-muted-foreground">Step {i + 1}</p>
            <h2 className="mt-0.5 font-heading text-lg">{title}</h2>
            <p className="mt-1 text-sm text-pretty text-muted-foreground">{text}</p>
          </div>
        ))}
      </section>
      <input
        ref={keeper}
        aria-hidden
        tabIndex={-1}
        className="pointer-events-none fixed top-0 left-0 size-px text-base opacity-0"
      />
    </div>
  );
}

// ── Layers ──────────────────────────────────────────────────────────────────────────────────

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function focusablesIn(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => !el.closest("[inert]") && el.getClientRects().length > 0,
  );
}

// A full-height screen over the one below it. Stays mounted through its exit by awaiting its real
// Web Animations (so slow-motion playback in the Motion Inspector never clips it), and turns
// straight back if reopened mid-exit. Keyboard-driven navigation sets `instant` to skip motion.
export function Layer({
  show,
  motion,
  inert,
  covered,
  instant,
  autoFocusOnShow,
  onExited,
  label,
  children,
}: {
  show: boolean;
  motion: "rise" | "push";
  inert?: boolean;
  covered?: boolean;
  instant?: boolean;
  autoFocusOnShow?: boolean;
  onExited?: () => void;
  label: string;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(show);
  if (show && !mounted) setMounted(true);

  const [prevCovered, setPrevCovered] = useState(Boolean(covered));
  const [uncovering, setUncovering] = useState(false);
  if (Boolean(covered) !== prevCovered) {
    setPrevCovered(Boolean(covered));
    if (prevCovered && !covered && show && !instant) setUncovering(true);
    else if (covered || !show || instant) setUncovering(false);
  } else if (uncovering && (!show || instant)) {
    setUncovering(false);
  }

  const ref = useRef<HTMLDivElement>(null);
  const onExitedRef = useRef(onExited);
  useLayoutEffect(() => {
    onExitedRef.current = onExited;
  });

  useEffect(() => {
    if (!uncovering) return;
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      const anims = el.getAnimations({ subtree: false }).filter((a) => a.playState !== "finished");
      if (anims.length === 0) {
        setUncovering(false);
        return;
      }
      void Promise.allSettled(anims.map((a) => a.finished)).then(() => {
        if (!cancelled) setUncovering(false);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [uncovering]);

  useEffect(() => {
    if (show || !mounted) return;
    const finish = () => {
      setMounted(false);
      setUncovering(false);
      onExitedRef.current?.();
    };
    if (instant) {
      finish();
      return;
    }
    const el = ref.current;
    if (!el) {
      finish();
      return;
    }
    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      const anims = el.getAnimations({ subtree: false }).filter((a) => a.playState !== "finished");
      if (anims.length === 0) {
        finish();
        return;
      }
      void Promise.allSettled(anims.map((a) => a.finished)).then(() => {
        if (!cancelled) finish();
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [show, mounted, instant]);

  // Focus incoming destination screens (Card page, Results) when activated.
  useLayoutEffect(() => {
    if (autoFocusOnShow && show && !inert) {
      ref.current?.focus({ preventScroll: true });
    }
  }, [autoFocusOnShow, show, inert]);

  if (!mounted) return null;
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      inert={inert || !show}
      data-covered={covered && show ? "" : undefined}
      data-uncovering={uncovering && !covered && show ? "" : undefined}
      data-instant={instant ? "" : undefined}
      data-closing={show ? undefined : ""}
      onKeyDown={(e) => {
        if (e.key !== "Tab" || !show || inert) return;
        const root = ref.current;
        if (!root) return;
        const items = focusablesIn(root);
        if (items.length === 0) {
          e.preventDefault();
          root.focus({ preventScroll: true });
          return;
        }
        const first = items[0]!;
        const last = items[items.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || active === root || !root.contains(active)) {
            e.preventDefault();
            // The last item is often a suggestion below the fold: let the focus scroll it into view.
            last.focus();
          }
        } else if (!active || active === last || !root.contains(active)) {
          e.preventDefault();
          first.focus({ preventScroll: true });
        }
      }}
      className={cn(
        styles.layer,
        motion === "rise" ? styles.rise : styles.push,
        show ? "pointer-events-auto" : "pointer-events-none",
        "absolute inset-0 flex h-dvh flex-col bg-background outline-none",
      )}
    >
      {children}
    </div>
  );
}

// ── Search screen ───────────────────────────────────────────────────────────────────────────

export function SearchScreenBody({
  fieldRef,
  active,
  query,
  onQueryChange,
  onSubmit,
  onCancel,
  onStopDemo,
  matches,
  count,
  children,
}: {
  fieldRef: RefObject<HTMLInputElement | null>;
  active: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  onSubmit: (byKey?: boolean) => void;
  onCancel: (byKey?: boolean) => void;
  onStopDemo?: () => void;
  matches: Match[];
  count: number;
  children: ReactNode;
}) {
  const q = query.trim();
  const bodyRef = useRef<HTMLDivElement>(null);
  const touchStartY = useRef<number | null>(null);

  // Focus whenever the search screen becomes active, including re-tapping mid-exit.
  useLayoutEffect(() => {
    if (active) fieldRef.current?.focus({ preventScroll: true });
  }, [active, fieldRef]);

  // Reset the scroll position on every query change so the top match is never stranded off-screen.
  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [query]);

  const clear = () => {
    onQueryChange("");
    fieldRef.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <header className="flex shrink-0 items-center gap-1 border-b bg-background pt-[max(0.5rem,env(safe-area-inset-top))] pr-1 pb-2 pl-3">
        <form
          role="search"
          className="min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            // Form submission is keyboard-initiated (Enter / Search key), so Results opens
            // without motion rather than sliding in on a key press.
            if (q) onSubmit(true);
          }}
        >
          <InputGroup className="h-11 rounded-xl border-transparent bg-muted transition-none">
            <InputGroupAddon>
              <SearchIcon className="size-5" />
            </InputGroupAddon>
            <InputGroupInput
              ref={fieldRef}
              type="search"
              aria-label="Card name"
              placeholder="Search for a card"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              className={cn(styles.searchInput, "text-base transition-none md:text-base")}
            />
            {query && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-sm"
                  aria-label="Clear search"
                  onClick={clear}
                  className={cn(styles.tappable, styles.press, styles.hit44)}
                >
                  <XIcon />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
        </form>
        <Button
          variant="ghost"
          data-demo="cancel"
          onClick={(e) => onCancel(e.detail === 0)}
          className={cn(styles.tappable, styles.press, "h-11 px-3 text-base")}
        >
          Cancel
        </Button>
        {onStopDemo && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-demo-stop=""
            onClick={() => {
              fieldRef.current?.focus({ preventScroll: true });
              onStopDemo();
            }}
            className={cn(
              styles.tappable,
              styles.press,
              "sr-only focus:not-sr-only focus:h-11 focus:px-3 focus:text-sm",
            )}
          >
            Stop demo
          </Button>
        )}
      </header>
      <div
        ref={bodyRef}
        className={styles.screenBody}
        // Only blur on an intentional vertical drag (>10px) so tap jitter doesn't drop the keyboard.
        onTouchStart={(e) => {
          touchStartY.current = e.touches[0]?.clientY ?? null;
        }}
        onTouchMove={(e) => {
          if (document.activeElement !== fieldRef.current || touchStartY.current === null) return;
          const y = e.touches[0]?.clientY;
          if (y !== undefined && Math.abs(y - touchStartY.current) > 10) {
            touchStartY.current = null;
            fieldRef.current?.blur();
          }
        }}
        onTouchEnd={() => {
          touchStartY.current = null;
        }}
      >
        <p className="sr-only" aria-live="polite">
          {q &&
            (matches.length === 0
              ? "No cards found"
              : `${Math.min(matches.length, count)} suggestions`)}
        </p>
        {!q ? (
          <BlankState />
        ) : matches.length === 0 ? (
          <NoCardsFound query={q} onClear={clear} />
        ) : (
          children
        )}
      </div>
    </>
  );
}

function BlankState() {
  return (
    <div className="px-4 pt-6">
      <h2 className="font-heading text-lg">Search for a card</h2>
      <p className="mt-1 max-w-[34ch] text-sm text-pretty text-muted-foreground">
        Type the start of a card’s name. Press Search to see every card that matches.
      </p>
    </div>
  );
}

function NoCardsFound({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <Empty className="justify-start border-0 pt-14">
      <EmptyHeader>
        <EmptyTitle className="font-heading text-lg font-normal">No cards found</EmptyTitle>
        <EmptyDescription className="text-pretty">
          No card name starts with “{query}”. Check the spelling, or type fewer letters.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button
          variant="outline"
          onClick={onClear}
          className={cn(styles.tappable, styles.press, "h-11 px-4 text-base")}
        >
          Clear search
        </Button>
      </EmptyContent>
    </Empty>
  );
}

// ── Placeholder screens ─────────────────────────────────────────────────────────────────────

export function PlaceholderScreen({
  title,
  subtitle,
  note,
  onBack,
  onStopDemo,
}: {
  title: string;
  subtitle?: string;
  note: string;
  onBack: (byKey?: boolean) => void;
  onStopDemo?: () => void;
}) {
  const backRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <header className="flex shrink-0 items-center border-b pt-[max(0.5rem,env(safe-area-inset-top))] pr-3 pb-2 pl-1">
        <Button
          ref={backRef}
          variant="ghost"
          data-demo="back"
          onClick={(e) => onBack(e.detail === 0)}
          className={cn(styles.tappable, styles.press, "h-11 gap-0.5 pr-3 pl-1.5 text-base")}
        >
          <ChevronLeftIcon className="size-6" />
          Back
        </Button>
        {onStopDemo && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-demo-stop=""
            onClick={() => {
              backRef.current?.focus({ preventScroll: true });
              onStopDemo();
            }}
            className={cn(
              styles.tappable,
              styles.press,
              "ml-auto h-11 px-3 text-sm text-muted-foreground",
            )}
          >
            Stop demo
          </Button>
        )}
      </header>
      <div className={cn(styles.screenBody, "px-4 pt-6")}>
        <h1 className="font-heading text-2xl leading-tight text-balance">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
        <div className="mt-6 grid min-h-48 place-items-center rounded-xl border border-dashed p-6 text-center text-sm text-pretty text-muted-foreground">
          {note}
        </div>
      </div>
    </>
  );
}
