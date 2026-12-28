"use client";

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { shownCardName } from "../components/ui/card-modal/card-link";
import type { CardDetails, ModalPrinting, ShopContact } from "../components/ui/card-modal/context";
import { SearchBar } from "../components/ui/search-bar";
import type { CardReply } from "./card-details/load";
import { request, requestAgain, useReturns } from "./request";

const CardModal = dynamic(() =>
  import("../components/ui/card-modal").then(
    (code) => code.CardModal,
    async (error: unknown) => {
      // After a new version of the site, the old chunk is gone. Reload once if the page answers.
      const reloaded =
        typeof performance !== "undefined" &&
        performance
          .getEntriesByType("navigation")
          .some((entry) => (entry as PerformanceNavigationTiming).type === "reload");
      if (
        typeof window !== "undefined" &&
        !reloaded &&
        (await fetch(location.href, { method: "HEAD", signal: AbortSignal.timeout(10_000) }).then(
          ({ ok }) => ok,
          () => false,
        ))
      ) {
        location.reload();
        return () => null;
      }
      throw error;
    },
  ),
);

type Mode = "live" | "mock";
type Contacts = Record<string, ShopContact>;

export type InitialCard = {
  card: string;
  printing?: string;
  mode: Mode;
  reply: Exclude<CardReply, { status: "failed" }>;
};

const CONTACTS_TTL_MS = 60_000;

let keptContacts:
  | { origin: string; mode: Mode; fetcher: typeof fetch; until: number; contacts: Contacts }
  | undefined;
let askingContacts:
  | {
      origin: string;
      mode: Mode;
      fetcher: typeof fetch;
      stop: AbortController;
      waiters: number;
      promise: Promise<Contacts | undefined>;
    }
  | undefined;

function currentOrigin() {
  return typeof location === "undefined" ? "" : location.origin;
}

function cachedContacts(mode: Mode): Contacts | undefined {
  if (typeof fetch === "undefined") return undefined;
  const origin = currentOrigin();
  if (
    keptContacts &&
    keptContacts.origin === origin &&
    keptContacts.mode === mode &&
    keptContacts.fetcher === fetch &&
    performance.now() < keptContacts.until
  ) {
    return keptContacts.contacts;
  }
  return undefined;
}

function keepContacts(mode: Mode, contacts: Contacts, startedAt = performance.now()) {
  if (typeof fetch === "undefined" || Object.keys(contacts).length === 0) return;
  keptContacts = {
    origin: currentOrigin(),
    mode,
    fetcher: fetch,
    until: startedAt + CONTACTS_TTL_MS,
    contacts,
  };
}

/** Shares one /shop-contacts fetch across concurrent opens and caches non-empty replies for 60s. */
async function fetchContacts(mode: Mode, signal: AbortSignal): Promise<Contacts | undefined> {
  const hit = cachedContacts(mode);
  if (hit) return hit;
  const origin = currentOrigin();
  let shared = askingContacts;
  if (!shared || shared.origin !== origin || shared.mode !== mode || shared.fetcher !== fetch) {
    const startedAt = performance.now();
    const stop = new AbortController();
    const promise = request<Contacts>(`/shop-contacts?mode=${mode}`, stop.signal)
      .then((found) => {
        if (found) keepContacts(mode, found, startedAt);
        return found;
      })
      .finally(() => {
        if (askingContacts === shared) askingContacts = undefined;
      });
    shared = { origin, mode, fetcher: fetch, stop, waiters: 0, promise };
    askingContacts = shared;
  }
  const entry = shared;
  entry.waiters++;
  const onAbort = () => {
    entry.waiters--;
    if (entry.waiters === 0) {
      entry.stop.abort();
      if (askingContacts === entry) askingContacts = undefined;
    }
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const found = await entry.promise;
    return signal.aborted ? undefined : found;
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (!signal.aborted) entry.waiters--;
  }
}

async function ask(params: Record<string, string>, signal?: AbortSignal): Promise<CardReply> {
  try {
    const reply = await request<CardReply>(`/card-details?${new URLSearchParams(params)}`, signal);
    if (reply) return reply;
  } catch {
    // Also when the player moved on, and then nobody reads this.
  }
  return { status: "failed" };
}

/** Speculative prefetch that never marks the page incomplete on bfcache restore if dropped. */
async function askQuiet(params: Record<string, string>, signal: AbortSignal): Promise<CardReply> {
  const reply = await requestAgain<CardReply>(
    `/card-details?${new URLSearchParams(params)}`,
    signal,
  );
  return reply ?? { status: "failed" };
}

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

/** Loads one card and whichever printing the player is on. Keeps replies only while it's open. */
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
  /** Which way the player last stepped through the list: 1, -1, or 0 before their first step. */
  const [way, setWay] = useState(0);
  /** Printings loaded before the player stepped to them (in a ref so arrival triggers no re-render). */
  const early = useRef(new Map<string, CardDetails>());
  /** Printings whose large card image has decoded, plus any in-flight low-priority picture preload. */
  const drawn = useRef(new Set<string>());
  const preload = useRef<{ src: string; image: HTMLImageElement }>(undefined);
  const coming = useRef<{ id: string; stop: AbortController; reply: Promise<CardReply> }>(
    undefined,
  );
  /** Printings that loaded since the player last came back to the page. */
  const fresh = useRef(new Set<string>(initialDetails ? [initialDetails.printing.scryfallId] : []));

  const current = printing ? found.get(printing) : undefined;
  const params = { card, mode, ...(printing && { printing }) };

  /** Asks for one printing's own details, without the list. */
  const askOne = (id: string, signal: AbortSignal, quiet = false) =>
    (quiet ? askQuiet : ask)({ card, mode, printing: id, size: "1" }, signal);
  const keep = (details: CardDetails) => {
    const id = details.printing.scryfallId;
    setFound((old) => new Map(old).set(id, details));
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
    // Once the list is here, another printing needs only its own details.
    const listed = printings.length > 0;
    // It can already be on its way. If that fails, ask again, as the player never saw it fail.
    const ahead = coming.current?.id === printing ? await coming.current?.reply : undefined;
    if (signal.aborted) return;
    const reply =
      ahead?.status === "found"
        ? ahead
        : await (listed && printing ? askOne(printing, signal) : ask(params, signal));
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
    // Stepping quickly passes several printings. Ask only for the one it stops on.
    const timer = setTimeout(() => void load(stop.signal), attempt === 0 ? 0 : 80);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [printing, loaded, resolvedInitial, attempt]);

  /** Swaps in what changed while the player was away. If that can't load, the card stays as it is. */
  const refresh = useEffectEvent(async (id: string, signal: AbortSignal) => {
    const wanted = new URLSearchParams({ card, mode, printing: id });
    const reply = await requestAgain<CardReply>(`/card-details?${wanted}`, signal);
    if (signal.aborted || !reply || reply.status === "failed") return;
    fresh.current.add(id);
    if (reply.status === "found") {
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
      // It's gone. Loading it again says so, and offers another.
      coming.current = undefined;
      early.current.delete(id);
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

  const placeOf = (id: string | undefined) =>
    printings.findIndex(({ scryfallId }) => scryfallId === id);
  const beside = loaded && way !== 0 ? printings[placeOf(printing) + way]?.scryfallId : undefined;
  const next = beside && !found.has(beside) ? beside : undefined;

  const stopPreload = () => {
    if (!preload.current) return;
    preload.current.image.src = "";
    preload.current = undefined;
  };
  /** Preloads the next printing's large card image imperatively once the current one is drawn. */
  const syncPreload = useEffectEvent(() => {
    const src =
      loaded && printing && beside && drawn.current.has(printing)
        ? early.current.get(beside)?.printing.images[0]?.urls.display
        : undefined;
    if (!src) {
      stopPreload();
      return;
    }
    if (preload.current?.src === src) return;
    stopPreload();
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (connection?.saveData) return;
    const img = new Image();
    img.fetchPriority = "low";
    img.src = src;
    preload.current = { src, image: img };
  });
  useEffect(() => {
    syncPreload();
  }, [loaded, printing, beside]);

  const onPictureDrawn = useEffectEvent((id: string) => {
    drawn.current.add(id);
    syncPreload();
  });

  /** Loads the next printing the way the player is stepping, so another step shows it at once. */
  const loadAhead = useEffectEvent(async (id: string) => {
    if (early.current.has(id)) return;
    const stop = new AbortController();
    const reply = askOne(id, stop.signal, true);
    coming.current = { id, stop, reply };
    const answer = await reply;
    if (answer.status !== "found") return;
    fresh.current.add(id);
    early.current.set(id, answer.details);
    syncPreload();
  });
  useEffect(() => {
    if (!next) return;
    // Stepping quickly passes printings that are already here. Don't ask for one beside each.
    const timer = setTimeout(() => void loadAhead(next), 80);
    return () => clearTimeout(timer);
  }, [next]);
  useEffect(
    () => () => {
      coming.current?.stop.abort();
      moreStop.current?.abort();
      stopPreload();
    },
    [],
  );

  const choose = (id: string | undefined) => {
    // The last request's reply could still arrive before React draws this choice, and undo it.
    asking.current?.abort();
    if (coming.current?.id !== id) coming.current?.stop.abort();
    const from = placeOf(printing);
    const to = placeOf(id);
    if (from >= 0 && to >= 0 && from !== to) setWay(Math.sign(to - from));
    setProblem(undefined);
    setPrinting(id);
    // Asks again even when this printing was already the chosen one.
    setAttempt((count) => count + 1);
    const kept = id && found.get(id);
    const ahead = id && early.current.get(id);
    if (kept) setLatest(kept);
    else if (ahead) keep(ahead);
  };
  const loadMore = async () => {
    if (!cursor || paging.current) return;
    paging.current = true;
    setMoreFailed(false);
    const stop = new AbortController();
    moreStop.current = stop;
    // Leaves out the chosen printing: if an import removed it, the API would refuse the page.
    const reply = await ask({ card, mode, cursor }, stop.signal);
    paging.current = false;
    if (moreStop.current === stop) moreStop.current = undefined;
    if (stop.signal.aborted) return;
    if (reply.status !== "found") {
      setMoreFailed(true);
      return;
    }
    setPrintings((old) => merge(old, reply.details.printings));
    setCursor(reply.details.nextCursor);
  };

  return {
    printing,
    printings,
    more: cursor !== null,
    moreFailed,
    onMore: () => void loadMore(),
    details: latest,
    onPictureDrawn,
    status: loaded ? ("ready" as const) : (problem?.status ?? ("loading" as const)),
    message: problem?.status === "failed" ? problem.message : undefined,
    name: problem?.status === "gone" ? problem.name : undefined,
    choose,
    retry: () => choose(printing),
  };
}

function Opened({
  card,
  name,
  mode,
  initialCard,
  initialContacts,
}: {
  card: string;
  name?: string;
  mode: Mode;
  initialCard?: InitialCard;
  initialContacts?: Contacts;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const first = params.get("printing") ?? undefined;
  const matchingInitial =
    initialCard &&
    initialCard.card === card &&
    initialCard.printing === first &&
    initialCard.mode === mode
      ? initialCard
      : undefined;
  const returns = useReturns();
  const { choose, retry, ...shown } = useCardDetails(card, first, mode, returns, matchingInitial);
  /** The result tile that opened this card, if one did. */
  const [tile] = useState<{ printing?: string; picture?: string }>(() => ({
    printing: first,
    picture: typeof history === "undefined" ? undefined : history.state?.picture,
  }));
  const [contacts, setContacts] = useState<Contacts>(() => {
    if (initialContacts && Object.keys(initialContacts).length > 0) return initialContacts;
    return cachedContacts(mode) ?? {};
  });

  useEffect(() => {
    if (initialContacts && Object.keys(initialContacts).length > 0) {
      keepContacts(mode, initialContacts);
    }
    const hit = cachedContacts(mode);
    if (hit) {
      setContacts(hit);
      return;
    }
    const stop = new AbortController();
    fetchContacts(mode, stop.signal)
      .then((found) => found && setContacts(found))
      // The modal leaves out the contacts it doesn't have.
      .catch(() => {});
    return () => stop.abort();
  }, [mode, initialContacts]);
  useEffect(() => {
    if (returns === 0) return;
    const stop = new AbortController();
    const startedAt = performance.now();
    const address = `/shop-contacts?mode=${mode}`;
    void requestAgain<Contacts>(address, stop.signal).then((found) => {
      // They come back empty when the site couldn't load them. Keep the ones here.
      if (found && Object.keys(found).length > 0) {
        keepContacts(mode, found, startedAt);
        setContacts(found);
      }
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

  return (
    <CardModal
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
  const card = (useSearchParams() as URLSearchParams | null)?.get("card");
  // Once the initial card closes, never reuse its SSR snapshot if the player opens it again later.
  const [freshInitial, setFreshInitial] = useState(true);
  useEffect(() => {
    if (!card && freshInitial) setFreshInitial(false);
  }, [card, freshInitial]);
  if (!card) return null;
  const name = shownCardName(card) ?? (initialCard?.card === card ? initialName : undefined);
  return (
    <Opened
      key={card}
      card={card}
      name={name}
      mode={mode}
      initialCard={freshInitial ? initialCard : undefined}
      initialContacts={freshInitial ? initialContacts : undefined}
    />
  );
}
