"use client";

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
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
type Shown = { cardKey: string; name: string };

async function ask(params: Record<string, string>, signal?: AbortSignal): Promise<CardReply> {
  try {
    const reply = await request<CardReply>(`/card-details?${new URLSearchParams(params)}`, signal);
    if (reply) return reply;
  } catch {
    // Also when the player moved on, and then nobody reads this.
  }
  return { status: "failed" };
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

/** Loads one card and whichever printing the player is on. Keeps replies only while it's open. */
function useCardDetails(card: string, first: string | undefined, mode: Mode, returns: number) {
  const [printing, setPrinting] = useState(first);
  const [found, setFound] = useState<ReadonlyMap<string, CardDetails>>(new Map());
  const [latest, setLatest] = useState<CardDetails>();
  const [printings, setPrintings] = useState<ModalPrinting[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<Exclude<CardReply, { status: "found" }>>();
  const [attempt, setAttempt] = useState(0);
  const paging = useRef(false);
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
  const fresh = useRef(new Set<string>());

  const current = printing ? found.get(printing) : undefined;
  const params = { card, mode, ...(printing && { printing }) };

  /** Asks for one printing's own details, without the list. */
  const askOne = (id: string, signal: AbortSignal) =>
    ask({ card, mode, printing: id, size: "1" }, signal);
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
      return at < 0 ? [own, ...list] : list.with(at, own);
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
  useEffect(() => {
    if (loaded) return;
    const stop = new AbortController();
    asking.current = stop;
    // Stepping quickly passes several printings. Ask only for the one it stops on.
    const timer = setTimeout(() => void load(stop.signal), attempt === 0 ? 0 : 80);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [printing, loaded, attempt]);

  /** Swaps in what changed while the player was away. If that can't load, the card stays as it is. */
  const refresh = useEffectEvent(async (id: string, signal: AbortSignal) => {
    const wanted = new URLSearchParams({ card, mode, printing: id });
    const reply = await requestAgain<CardReply>(`/card-details?${wanted}`, signal);
    if (signal.aborted || !reply || reply.status === "failed") return;
    fresh.current.add(id);
    if (reply.status === "found") {
      const { details } = reply;
      const byId = new Map(details.printings.map((p) => [p.scryfallId, p]));
      setPrintings((old) => old.map((one) => byId.get(one.scryfallId) ?? one));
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
    const reply = askOne(id, stop.signal);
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
    // Leaves out the chosen printing: if an import removed it, the API would refuse the page.
    const reply = await ask({ card, mode, cursor });
    paging.current = false;
    if (reply.status !== "found") return;
    setPrintings((old) => merge(old, reply.details.printings));
    setCursor(reply.details.nextCursor);
  };

  return {
    printing,
    printings,
    more: cursor !== null,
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

function Opened({ card, name, mode }: { card: string; name?: string; mode: Mode }) {
  const router = useRouter();
  const params = useSearchParams();
  const first = params.get("printing") ?? undefined;
  const returns = useReturns();
  const { choose, retry, ...shown } = useCardDetails(card, first, mode, returns);
  /** The result tile that opened this card, if one did. */
  const [tile] = useState<{ printing?: string; picture?: string }>(() => ({
    printing: first,
    picture: typeof history === "undefined" ? undefined : history.state?.picture,
  }));
  const [contacts, setContacts] = useState<Record<string, ShopContact>>({});

  useEffect(() => {
    const stop = new AbortController();
    request<Record<string, ShopContact>>(`/shop-contacts?mode=${mode}`, stop.signal)
      .then((found) => found && setContacts(found))
      // The modal leaves out the contacts it doesn't have.
      .catch(() => {});
    return () => stop.abort();
  }, [mode]);
  useEffect(() => {
    if (returns === 0) return;
    const stop = new AbortController();
    const address = `/shop-contacts?mode=${mode}`;
    void requestAgain<Record<string, ShopContact>>(address, stop.signal).then((found) => {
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
export function OpenCard({ cards, mode }: { cards: Shown[]; mode: Mode }) {
  // Null when the page renders outside Next, as in tests.
  const card = (useSearchParams() as URLSearchParams | null)?.get("card");
  if (!card) return null;
  const name = cards.find(({ cardKey }) => cardKey === card)?.name;
  return <Opened key={card} card={card} name={name} mode={mode} />;
}
