"use client";

import { useRouter, useSearchParams } from "next/navigation";
import {
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { shownCardName } from "../components/ui/card-modal/card-link";
import type { CardDetails, ModalPrinting, ShopContact } from "../components/ui/card-modal/context";
import { heroImageSource } from "../components/ui/card-modal/hero-image";
import { useModal } from "../components/ui/card-modal/load-content";
import { SearchBar } from "../components/ui/search-bar";
import {
  cancelSpeculativeCardDetails,
  type CardDetailsParams,
  cardDetailsPath,
  evictCardDetails,
  fetchCardDetails,
  fetchCardPrintings,
  peekCardDetails,
  storeCardDetails,
} from "./card-details/cache";
import type { CardReply } from "./card-details/load";
import { request, requestAgain, useReturns } from "./request";

type Mode = "live" | "mock";
type Contacts = Record<string, ShopContact>;

export type InitialCard = {
  card: string;
  printing?: string;
  mode: Mode;
  reply: Exclude<CardReply, { status: "failed" }>;
};

const summarize = ({ printing, shops }: CardDetails): ModalPrinting => ({
  scryfallId: printing.scryfallId,
  setCode: printing.setCode,
  setName: printing.setName,
  setSymbol: printing.setSymbol,
  collectorNumber: printing.collectorNumber,
  releasedAt: printing.releasedAt,
  language: printing.language,
  thumbnail: printing.images[0]?.urls.thumb ?? null,
  shopCount: shops.length,
});

const samePrinting = (a: ModalPrinting, b: ModalPrinting) =>
  a.scryfallId === b.scryfallId &&
  a.setCode === b.setCode &&
  a.setName === b.setName &&
  a.setSymbol === b.setSymbol &&
  a.collectorNumber === b.collectorNumber &&
  a.releasedAt === b.releasedAt &&
  a.language === b.language &&
  a.thumbnail === b.thumbnail &&
  a.shopCount === b.shopCount;

/** A search for a card, showing its printings. Without its printing, only the name is known. */
function searchFor(name: string, printing?: CardDetails["printing"]) {
  // A reversible printing's name repeats a face, such as Sol Ring // Sol Ring. The card's other
  // printings don't have that name, but they all have the front face's. An art card's name can
  // repeat a face too, but its front face's name is another card's.
  const faces = name.split(" // ");
  const reversible = printing
    ? printing.layout === "reversible_card"
    : new Set(faces).size < faces.length;
  const shared = reversible ? faces[0]! : name;
  // Search syntax has no escape, so a name with " in it needs ' around it.
  const quote = /["“”]/.test(shared) ? "'" : '"';
  // Search leaves extras out unless asked. For most other cards, asking would add art cards that share
  // their name. No format allows an extra, except old cards reprinted for collectors. None allows a
  // card from an Un-set or one not released yet either, so those ask too.
  const extra =
    !printing ||
    printing.setType === "memorabilia" ||
    Object.values(printing.legalities).every((status) => status === "not_legal");
  return `!${quote}${shared}${quote} unique:prints include:unstocked${extra ? " include:extras" : ""}`;
}

/** Adds a page of printings. Stock changes can move one between pages, so some repeat. */
const merge = (old: ModalPrinting[], page: ModalPrinting[]) => {
  const seen = new Set(old.map(({ scryfallId }) => scryfallId));
  return [...old, ...page.filter(({ scryfallId }) => !seen.has(scryfallId))];
};

function initialPrintings(initial: InitialCard | undefined, first: string | undefined) {
  if (!initial) return [];
  if (initial.reply.status === "found") {
    const { details } = initial.reply;
    const own = summarize(details);
    const list = details.printings;
    const at = list.findIndex(({ scryfallId }) => scryfallId === own.scryfallId);
    return at < 0 ? [own, ...list] : list.with(at, own);
  }
  if (initial.reply.status === "gone") {
    return initial.reply.printings.filter(({ scryfallId }) => scryfallId !== first);
  }
  return [];
}

/** Maximum number of printing details kept cached while one card modal is open. */
const MAX_FOUND = 32;

/** Loads one card and whichever printing the player is on. */
function useCardDetails(
  card: string,
  first: string | undefined,
  mode: Mode,
  returns: number,
  initial?: InitialCard,
) {
  const initialDetails = initial?.reply.status === "found" ? initial.reply.details : undefined;
  const initialProblem = initial && initial.reply.status !== "found" ? initial.reply : undefined;

  const [printing, setPrinting] = useState(() => initialDetails?.printing.scryfallId ?? first);
  const [found, setFound] = useState<ReadonlyMap<string, CardDetails>>(() =>
    initialDetails ? new Map([[initialDetails.printing.scryfallId, initialDetails]]) : new Map(),
  );
  const [latest, setLatest] = useState<CardDetails | undefined>(() => initialDetails);
  const [printings, setPrintings] = useState<ModalPrinting[]>(() =>
    initialPrintings(initial, first),
  );
  const [cursor, setCursor] = useState<string | null>(() =>
    initial?.reply.status === "found"
      ? initial.reply.details.nextCursor
      : initial?.reply.status === "gone"
        ? initial.reply.nextCursor
        : null,
  );
  const [problem, setProblem] = useState<Exclude<CardReply, { status: "found" }> | undefined>(
    () => initialProblem,
  );
  const [attempt, setAttempt] = useState(0);
  const [moreFailed, setMoreFailed] = useState(false);
  const paging = useRef(false);
  const moreStop = useRef<AbortController>(undefined);
  const asking = useRef<AbortController>(undefined);
  const bypassCacheRef = useRef(false);
  const stepCooldown = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stepDelay = useRef(0);
  /** Printings that loaded since the player last came back to the page. */
  const fresh = useRef(new Set<string>(initialDetails ? [initialDetails.printing.scryfallId] : []));

  const current = printing ? found.get(printing) : undefined;
  const params: CardDetailsParams = { card, mode, ...(printing && { printing }) };

  /** Asks for one printing's own details, without the list. */
  const askOne = (id: string, signal: AbortSignal, bypassCache: boolean) =>
    fetchCardDetails({ card, mode, printing: id, size: "1" }, { signal, bypassCache });
  const keep = (details: CardDetails) => {
    const id = details.printing.scryfallId;
    setFound((old) => {
      const next = new Map(old);
      next.delete(id);
      next.set(id, details);
      if (next.size > MAX_FOUND) {
        const oldest = next.keys().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      return next;
    });
    setLatest(details);
    const own = summarize(details);
    setPrintings((old) => {
      const list = old.length > 0 ? old : details.printings;
      const at = list.findIndex(({ scryfallId }) => scryfallId === id);
      // The selected printing can be on a later page. If it's here, its stock can have changed
      // since the list loaded.
      if (at < 0) return [own, ...list];
      return samePrinting(list[at]!, own) ? list : list.with(at, own);
    });
  };

  const load = useEffectEvent(async (signal: AbortSignal) => {
    const bypassCache = bypassCacheRef.current;
    bypassCacheRef.current = false;
    // Once the list is here, another printing needs only its own details.
    const listed = printings.length > 0;
    const reply = await (listed && printing
      ? askOne(printing, signal, bypassCache)
      : fetchCardDetails(params, { signal, bypassCache }));
    if (signal.aborted) return;
    if (reply.status !== "found") {
      if (reply.status === "gone") {
        // The modal offers the first printing in the list, so take out the one that is gone.
        setPrintings((old) =>
          merge(
            old.filter(({ scryfallId }) => scryfallId !== printing),
            reply.printings,
          ),
        );
        // A one-printing page would start the list over.
        if (!listed) setCursor(reply.nextCursor);
      }
      setProblem(reply);
      return;
    }
    const { details } = reply;
    fresh.current.add(details.printing.scryfallId);
    keep(details);
    setPrinting(details.printing.scryfallId);
    if (!listed) setCursor(details.nextCursor);
  });

  const loaded = current !== undefined;
  const resolvedInitial = problem !== undefined && attempt === 0 && initialProblem !== undefined;
  useEffect(() => {
    if (loaded || resolvedInitial) return;
    const stop = new AbortController();
    asking.current = stop;
    const delay = stepDelay.current;
    stepDelay.current = 0;
    if (delay === 0) {
      void load(stop.signal);
      return () => stop.abort();
    }
    // Stepping quickly passes several printings. Ask only for the one it stops on.
    const timer = setTimeout(() => void load(stop.signal), delay);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [printing, loaded, resolvedInitial, attempt]);

  /** Swaps in what changed while the player was away. If that can't load, the card stays as it is. */
  const refresh = useEffectEvent(async (id: string, signal: AbortSignal) => {
    const refreshParams: CardDetailsParams = { card, mode, printing: id };
    const reply = await requestAgain<CardReply>(cardDetailsPath(refreshParams), signal);
    if (signal.aborted || !reply || reply.status === "failed") return;
    fresh.current.add(id);
    if (reply.status === "found") {
      storeCardDetails(refreshParams, reply);
      const { details } = reply;
      const byId = new Map(details.printings.map((p) => [p.scryfallId, p]));
      setPrintings((old) => {
        let changed = false;
        const next = old.map((one) => {
          const updated = byId.get(one.scryfallId);
          if (!updated || samePrinting(one, updated)) return one;
          changed = true;
          return updated;
        });
        return changed ? next : old;
      });
      keep(details);
    } else {
      evictCardDetails(refreshParams);
      // It's gone. Loading it again says so, and offers another.
      setLatest(undefined);
      setFound((old) => new Map([...old].filter(([one]) => one !== id)));
    }
  });
  useEffect(() => fresh.current.clear(), [returns]);
  useEffect(() => {
    if (returns === 0 || !loaded || !printing || fresh.current.has(printing)) return;
    const stop = new AbortController();
    asking.current = stop;
    // Stepping back through printings from before asks only for the one it stops on.
    const timer = setTimeout(() => void refresh(printing, stop.signal), 80);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [returns, printing, loaded]);

  useEffect(
    () => () => {
      moreStop.current?.abort();
      clearTimeout(stepCooldown.current);
    },
    [],
  );

  const choose = (id: string | undefined, immediate = false) => {
    bypassCacheRef.current = false;
    // The last request's reply could still arrive before React draws this choice, and undo it.
    asking.current?.abort();
    // Ask immediately on the first click or "Try again"; debounce only rapid consecutive steps.
    const rapid = !immediate && stepCooldown.current !== undefined;
    clearTimeout(stepCooldown.current);
    stepCooldown.current = immediate
      ? undefined
      : setTimeout(() => {
          stepCooldown.current = undefined;
        }, 80);
    stepDelay.current = rapid ? 80 : 0;
    setProblem(undefined);
    setPrinting(id);
    // Asks again even when this printing was already the chosen one.
    setAttempt((count) => count + 1);
    const kept = id && found.get(id);
    if (kept) setLatest(kept);
  };
  const loadMore = async () => {
    if (!cursor || paging.current) return;
    paging.current = true;
    setMoreFailed(false);
    // Abort any prior failed pagination controller so request.ts clears its tracked failure.
    moreStop.current?.abort();
    const stop = new AbortController();
    moreStop.current = stop;
    // Leaves out the chosen printing: if an import removed it, the API would refuse the page.
    const reply = await fetchCardPrintings({ card, mode, cursor }, { signal: stop.signal });
    paging.current = false;
    if (stop.signal.aborted) {
      if (moreStop.current === stop) moreStop.current = undefined;
      return;
    }
    if (reply.status !== "printings" && reply.status !== "found") {
      // Keep stop until a retry or modal unmount aborts it and clears lostByPath in request.ts.
      setMoreFailed(true);
      return;
    }
    if (moreStop.current === stop) moreStop.current = undefined;
    const next = reply.status === "printings" ? reply : reply.details;
    setPrintings((old) => merge(old, next.printings));
    setCursor(next.nextCursor);
  };

  return {
    printing,
    printings,
    more: cursor !== null,
    moreFailed,
    onMore: () => void loadMore(),
    details: latest,
    status: loaded ? ("ready" as const) : (problem?.status ?? ("loading" as const)),
    message: problem?.status === "failed" ? problem.message : undefined,
    name: problem?.status === "gone" ? problem.name : undefined,
    choose: (id: string) => choose(id),
    retry: () => {
      choose(printing, true);
      bypassCacheRef.current = true;
    },
  };
}

/**
 * SSR hero view for a shared card link so the browser paints the card image immediately before
 * Base UI's client portal mounts. Mirrors `<CardModal>`'s header, mana cost, and printing row
 * geometry for a zero-shift atomic handoff, and confines keyboard focus while mounted on client.
 */
function InitialCardHero({ details, onClose }: { details: CardDetails; onClose?: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const dismissed = useRef(false);

  const dismiss = () => {
    if (dismissed.current || !onClose) return;
    dismissed.current = true;
    const previous = previousFocusRef.current;
    if (previous && previous.isConnected !== false) previous.focus();
    onClose();
  };
  const dismissEvent = useEffectEvent(dismiss);
  const hasClose = Boolean(onClose);

  useEffect(() => {
    if (!hasClose) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        dismissEvent();
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        closeRef.current?.focus();
      }
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [hasClose]);

  const front = details.printing.images[0];
  const frontHero = front ? heroImageSource(front.urls) : undefined;
  if (!front || !frontHero?.src) return null;

  const [frontFace] = details.faces;
  const cost =
    frontFace && details.printing.images.length > 1
      ? frontFace.manaCost
      : details.card.manaCost || frontFace?.manaCost;
  const manaGlyphs = cost ? (cost.match(/\{[^}]+\}/g) ?? [cost]) : [];

  const own = summarize(details);
  const hasOwn = details.printings.some(({ scryfallId }) => scryfallId === own.scryfallId);
  const printingCount = hasOwn ? details.printings.length : details.printings.length + 1;
  const multiPrinting = printingCount > 1 || details.nextCursor !== null;
  const setLabel = details.printing.setName ?? details.printing.setCode.toUpperCase();
  const printingText = (
    <>
      {details.printing.setSymbol && <span data-ssr-symbol="" aria-hidden="true" />}
      <span>
        <span>{setLabel} </span>
        <span>
          {details.printing.setCode.toUpperCase()} {details.printing.collectorNumber}
        </span>
      </span>
    </>
  );

  return (
    <div data-ssr-card="">
      <div data-backdrop="" />
      <div
        data-viewport=""
        onClick={(event) => {
          if (event.target === event.currentTarget) dismiss();
        }}
      >
        <div role="dialog" aria-modal="true" aria-label={details.card.name} data-card-ready="">
          <header>
            <div>
              <h2>{details.card.name}</h2>
              {manaGlyphs.length > 0 && (
                <p aria-hidden="true">
                  {manaGlyphs.map((_, index) => (
                    <span key={index} data-ssr-mana="" />
                  ))}
                </p>
              )}
            </div>
            <button type="button" disabled aria-hidden="true">
              Copy
            </button>
            <button ref={closeRef} type="button" onClick={dismiss}>
              Close
            </button>
          </header>
          <div data-card-body="">
            {multiPrinting ? (
              <button type="button" disabled aria-hidden="true">
                {printingText}{" "}
                <span>
                  {printingCount}
                  {details.nextCursor !== null ? "+" : ""} printings
                </span>
              </button>
            ) : (
              <div aria-hidden="true">{printingText}</div>
            )}
            <span data-picture="">
              <img
                src={frontHero.src}
                srcSet={frontHero.srcSet}
                fetchPriority="high"
                alt={front.name}
                draggable={false}
              />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Shown if the modal shell chunk itself couldn't load offline, avoiding a page error boundary. */
function OfflineModalFallback({
  name,
  retrying,
  onRetry,
  onClose,
}: {
  name?: string;
  retrying: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const title = name ? `${name} didn’t load` : "This card didn’t load";
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const dismissed = useRef(false);

  const dismiss = () => {
    if (dismissed.current) return;
    dismissed.current = true;
    onClose();
  };

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog) {
      if (typeof dialog.showModal === "function") {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
    }
    closeRef.current?.focus();
    return () => {
      if (dialog && typeof dialog.close === "function" && dialog.open) dialog.close();
      if (previous && previous.isConnected !== false) previous.focus();
    };
  }, []);

  useLayoutEffect(() => {
    if (retrying && document.activeElement !== closeRef.current) {
      closeRef.current?.focus();
    }
  }, [retrying]);

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = [closeRef.current, retrying ? null : retryRef.current].filter(
      (el): el is HTMLButtonElement => el !== null,
    );
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables.at(-1)!;
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !focusables.includes(active as HTMLButtonElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !focusables.includes(active as HTMLButtonElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      data-offline-dialog=""
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div>
        <header>
          <div>
            <h2 id={titleId}>{title}</h2>
          </div>
          <button ref={closeRef} type="button" onClick={dismiss}>
            Close
          </button>
        </header>
        <div>
          <p>The connection may have dropped. Your search is still here.</p>
          <button
            ref={retryRef}
            type="button"
            disabled={retrying}
            aria-busy={retrying || undefined}
            onClick={() => {
              if (!retrying) onRetry();
            }}
          >
            {retrying ? "Trying again…" : "Try again"}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function Opened({
  card,
  name,
  mode,
  hydrated,
  initialCard,
  initialContacts,
}: {
  card: string;
  name?: string;
  mode: Mode;
  hydrated: boolean;
  initialCard?: InitialCard;
  initialContacts?: Contacts;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const first = params.get("printing") ?? undefined;
  const initialSelected =
    initialCard?.reply.status === "found"
      ? initialCard.reply.details.printing.scryfallId
      : undefined;
  const matchingInitial =
    initialCard &&
    initialCard.card === card &&
    initialCard.mode === mode &&
    (initialCard.printing === first || (initialSelected !== undefined && first === initialSelected))
      ? initialCard
      : undefined;
  // Read the short-lived client cache synchronously so settled hovers and re-opens paint at once.
  const [cachedInitial] = useState<InitialCard | undefined>(() => {
    if (matchingInitial) return undefined;
    const hit = peekCardDetails({ card, mode, printing: first });
    return hit ? { card, printing: first, mode, reply: hit } : undefined;
  });
  const initialDetails =
    matchingInitial?.reply.status === "found" ? matchingInitial.reply.details : undefined;
  const initialHero = initialDetails?.printing.images[0]
    ? heroImageSource(initialDetails.printing.images[0].urls)
    : undefined;
  const hasSsrHero = Boolean(initialHero?.src);
  const {
    Modal,
    failed: modalFailed,
    retrying: modalRetrying,
    retry: retryModal,
  } = useModal({ hydrated, waitForContent: hasSsrHero });
  const returns = useReturns();
  const { choose, retry, ...shown } = useCardDetails(
    card,
    first,
    mode,
    returns,
    matchingInitial ?? cachedInitial,
  );
  /** The result tile that opened this card, if one did. */
  const [tile] = useState<{ printing?: string; picture?: string }>(() => ({
    printing: first,
    picture: typeof history === "undefined" ? undefined : history.state?.picture,
  }));
  const [contacts, setContacts] = useState<Contacts>(initialContacts ?? {});

  useEffect(() => {
    if (initialContacts && Object.keys(initialContacts).length > 0) return;
    const stop = new AbortController();
    // The browser keeps the reply for as long as the server says, so nothing else keeps it here.
    request<Contacts>(`/shop-contacts?mode=${mode}`, stop.signal)
      .then((found) => found && setContacts(found))
      // The modal leaves out the contacts it doesn't have.
      .catch(() => {});
    return () => stop.abort();
  }, [mode, initialContacts]);
  useEffect(() => {
    if (returns === 0) return;
    const stop = new AbortController();
    const address = `/shop-contacts?mode=${mode}`;
    void requestAgain<Contacts>(address, stop.signal).then((found) => {
      // They come back empty when the site couldn't load them. Keep the ones here.
      if (found && Object.keys(found).length > 0) setContacts(found);
    });
    return () => stop.abort();
  }, [mode, returns]);

  // Keep the address on the selected printing. Browsers limit how often it can change, and a held
  // arrow key would pass that, so wait for a pause.
  const { printing } = shown;
  useEffect(() => {
    if (!printing) return;
    const timer = setTimeout(() => {
      const url = new URL(location.href);
      // The player may have just gone back.
      if (url.searchParams.get("card") !== card || url.searchParams.get("printing") === printing)
        return;
      url.searchParams.set("printing", printing);
      // The result tile pictured the printing the address named before.
      history.replaceState({ ...history.state, picture: undefined }, "", url);
    }, 150);
    return () => clearTimeout(timer);
  }, [card, printing]);

  const link = new URLSearchParams({ card, ...(printing && { printing }) });
  if (mode === "mock") link.set("mode", mode);

  const close = () => {
    if (history.state?.fromResults) {
      history.back();
      return;
    }
    // Opened from a link, so there are no results to go back to. Show the card's printings.
    const next = new URLSearchParams(location.search);
    next.delete("card");
    next.delete("printing");
    const { details } = shown;
    const known = details?.card.name ?? shown.name;
    if (!next.has("q") && known) {
      next.set("q", mode === "mock" ? known : searchFor(known, details?.printing));
    }
    router.replace(`/?${next}`, { scroll: false });
  };

  if (!Modal) {
    if (modalFailed) {
      return (
        <OfflineModalFallback
          name={shown.name ?? name}
          retrying={modalRetrying}
          onRetry={() => {
            retryModal();
            retry();
          }}
          onClose={close}
        />
      );
    }
    if (hasSsrHero && initialDetails) {
      return <InitialCardHero details={initialDetails} onClose={close} />;
    }
    const preloadUrls = shown.details?.printing.images[0]?.urls;
    const preloadHero = preloadUrls ? heroImageSource(preloadUrls) : undefined;
    return preloadHero?.src ? (
      <link
        rel="preload"
        as="image"
        href={preloadHero.srcSet ? undefined : preloadHero.src}
        imageSrcSet={preloadHero.srcSet}
        fetchPriority="high"
      />
    ) : null;
  }

  return (
    <Modal
      {...shown}
      name={shown.name ?? name}
      picture={printing === tile.printing ? tile.picture : undefined}
      contacts={contacts}
      link={`/?${link}`}
      search={<SearchBar action="/" query={shown.name} keep={{ mode }} />}
      onPrintingChange={choose}
      onRetry={retry}
      onClose={close}
    />
  );
}

/** Opens the card modal while the page's address names a card. */
export function OpenCard({
  mode,
  initialName,
  initialCard,
  initialContacts,
}: {
  mode: Mode;
  initialName?: string;
  initialCard?: InitialCard;
  initialContacts?: Contacts;
}) {
  // Null when the page renders outside Next, as in tests.
  const searchParams = useSearchParams() as URLSearchParams | null;
  const card = searchParams?.get("card");
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setHydrated(true);
  }, []);
  // Once the initial card closes, never reuse its SSR snapshot if the player opens it again later.
  const [freshInitial, setFreshInitial] = useState(true);
  const hadCard = useRef(Boolean(card));
  useEffect(() => {
    if (!card) {
      if (hadCard.current) cancelSpeculativeCardDetails();
      if (freshInitial) setFreshInitial(false);
    }
    hadCard.current = Boolean(card);
  }, [card, freshInitial]);
  if (!searchParams) {
    return initialCard?.reply.status === "found" ? (
      <InitialCardHero details={initialCard.reply.details} />
    ) : null;
  }
  if (!card) return null;
  const name = shownCardName(card) ?? (initialCard?.card === card ? initialName : undefined);
  return (
    <Opened
      key={card}
      card={card}
      name={name}
      mode={mode}
      hydrated={hydrated}
      initialCard={freshInitial ? initialCard : undefined}
      initialContacts={freshInitial ? initialContacts : undefined}
    />
  );
}
