"use client";

import type { CardFound, PrintingSummary } from "@localcardboard/contracts";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { CardModal } from "../components/ui/card-modal";
import type { ShopContact } from "../components/ui/card-modal/context";
import { SearchBar } from "../components/ui/search-bar";
import { listingsOf } from "./card-details/listings";
import type { CardReply } from "./card-details/load";

type Mode = "live" | "mock";
type Shown = { cardKey: string; name: string };

async function ask(params: Record<string, string>, signal?: AbortSignal): Promise<CardReply> {
  try {
    const response = await fetch(`/card-details?${new URLSearchParams(params)}`, { signal });
    if (response.ok) return await response.json();
  } catch {
    // Also when the player moved on, and then nobody reads this.
  }
  return { status: "failed" };
}

const summarize = ({ printing, shops }: CardFound): PrintingSummary => ({
  scryfallId: printing.scryfallId,
  setCode: printing.setCode,
  setName: printing.setName,
  setSymbol: printing.setSymbol,
  collectorNumber: printing.collectorNumber,
  releasedAt: printing.releasedAt,
  language: printing.language,
  thumbnail: printing.images[0]?.urls.thumb ?? null,
  shopCount: shops.length,
  listings: listingsOf(shops),
});

/** Adds a page of printings. Stock changes can move one between pages, so some repeat. */
const merge = (old: PrintingSummary[], page: PrintingSummary[]) => [
  ...old,
  ...page.filter((one) => !old.some(({ scryfallId }) => scryfallId === one.scryfallId)),
];

/** Loads one card and whichever printing the player is on. Keeps replies only while it's open. */
function useCardDetails(card: string, first: string | undefined, mode: Mode) {
  const [printing, setPrinting] = useState(first);
  const [found, setFound] = useState<Record<string, CardFound>>({});
  const [latest, setLatest] = useState<CardFound>();
  const [printings, setPrintings] = useState<PrintingSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<Exclude<CardReply, { status: "found" }>>();
  const [attempt, setAttempt] = useState(0);
  const paging = useRef(false);

  const current = printing ? found[printing] : undefined;
  const params = { card, mode, ...(printing && { printing }) };

  const load = useEffectEvent(async (signal: AbortSignal) => {
    // Once the list is here, another printing needs only its own details.
    const listed = printings.length > 0;
    const reply = await ask(listed ? { ...params, size: "1" } : params, signal);
    if (signal.aborted) return;
    if (reply.status !== "found") {
      if (reply.status === "gone") {
        setPrintings((old) => merge(old, reply.printings));
        // A one-printing page would start the list over.
        if (!listed) setCursor(reply.nextCursor);
      }
      setProblem(reply);
      return;
    }
    const { details } = reply;
    const id = details.printing.scryfallId;
    setFound((old) => ({ ...old, [id]: details }));
    setLatest(details);
    setPrinting(id);
    if (listed) return;
    // The selected printing can be on a later page.
    const onPage = details.printings.some(({ scryfallId }) => scryfallId === id);
    setPrintings(onPage ? details.printings : [summarize(details), ...details.printings]);
    setCursor(details.nextCursor);
  });

  const loaded = current !== undefined;
  useEffect(() => {
    if (loaded) return;
    const stop = new AbortController();
    // Stepping quickly passes several printings. Ask only for the one it stops on.
    const timer = setTimeout(() => void load(stop.signal), attempt === 0 && !printing ? 0 : 80);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [printing, loaded, attempt]);

  const choose = (id: string) => {
    setProblem(undefined);
    setPrinting(id);
    const kept = found[id];
    if (kept) setLatest(kept);
  };
  const loadMore = async () => {
    if (!cursor || paging.current) return;
    paging.current = true;
    const reply = await ask({ ...params, cursor });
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
    status: loaded ? ("ready" as const) : (problem?.status ?? ("loading" as const)),
    message: problem?.status === "failed" ? problem.message : undefined,
    name: problem?.status === "gone" ? problem.name : undefined,
    choose,
    retry: () => {
      setProblem(undefined);
      setAttempt((count) => count + 1);
    },
  };
}

function Opened({ card, name, mode }: { card: string; name?: string; mode: Mode }) {
  const router = useRouter();
  const params = useSearchParams();
  const { choose, retry, ...shown } = useCardDetails(
    card,
    params.get("printing") ?? undefined,
    mode,
  );
  const [contacts, setContacts] = useState<Record<string, ShopContact>>({});

  useEffect(() => {
    const stop = new AbortController();
    fetch(`/shop-contacts?mode=${mode}`, { signal: stop.signal })
      .then(async (response) => {
        if (response.ok) setContacts(await response.json());
      })
      // The modal leaves out the contacts it doesn't have.
      .catch(() => {});
    return () => stop.abort();
  }, [mode]);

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
      history.replaceState(history.state, "", url);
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
    const known = shown.details?.card.name ?? shown.name;
    if (!next.has("q") && known) {
      next.set("q", mode === "mock" ? known : `!"${known}" unique:prints include:unstocked`);
    }
    router.replace(`/?${next}`, { scroll: false });
  };

  return (
    <CardModal
      {...shown}
      name={shown.name ?? name}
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
