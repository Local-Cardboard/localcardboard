"use client";

import * as React from "react";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import type {
  CardPrintingOption,
  CardPrintingsResponse,
  Distance,
  PrintingShopSummary,
  Scope,
  SetDetail,
  SetItem,
  ShopItem,
} from "./types";

const printingsCache = new Map<string, Promise<CardPrintingsResponse | null>>();
const printingsValueCache = new Map<string, CardPrintingsResponse | null>();

function cacheKey(cardKey: string, face: string, distance: Distance): string {
  return `${cardKey}|${face}|${distance}`;
}

export function seedCardPrintings(
  card: Suggestion | null,
  distance: Distance,
  data: CardPrintingsResponse | null,
) {
  if (!card || !data) return;
  const key = cacheKey(card.cardKey, card.face, distance);
  if (!printingsCache.has(key)) {
    printingsCache.set(key, Promise.resolve(data));
    printingsValueCache.set(key, data);
    if (typeof window !== "undefined") {
      for (const p of data.printings.slice(0, 9)) {
        if (p.thumb) new Image().src = p.thumb;
        else if (p.image) new Image().src = p.image;
      }
    }
  }
}

export function prefetchCardPrintings(
  card: Suggestion,
  distance: Distance,
): Promise<CardPrintingsResponse | null> {
  const key = cacheKey(card.cardKey, card.face, distance);
  let found = printingsCache.get(key);
  if (!found) {
    const params = new URLSearchParams({
      key: card.cardKey,
      face: card.face,
      distance,
    });
    found = fetch(`/prototypes/palette-variants/printings?${params}`)
      .then((response) => {
        if (!response.ok) throw new Error(`Printings failed (${response.status})`);
        return response.json() as Promise<CardPrintingsResponse | null>;
      })
      .then((data) => {
        printingsValueCache.set(key, data);
        if (data) {
          const rep = data.printings.find((p) => p.scryfallId === data.representativeId);
          if (rep?.image) new Image().src = rep.image;
          for (const p of data.printings.slice(0, 6)) {
            if (p.thumb) new Image().src = p.thumb;
          }
        }
        return data;
      })
      .catch((err) => {
        printingsCache.delete(key);
        throw err;
      });
    printingsCache.set(key, found);
  }
  return found;
}

type CardPrintingsRequest = {
  data: CardPrintingsResponse | null | undefined;
  loading: boolean;
  failed: boolean;
  retry: () => void;
};

export function useCardPrintings(
  card: Suggestion | undefined,
  distance: Distance,
): CardPrintingsRequest {
  const key = card ? cacheKey(card.cardKey, card.face, distance) : "";
  // Loaded data lives in printingsValueCache; this only records how the latest request ended.
  const [settled, setSettled] = React.useState<{ key: string; failed: boolean }>();
  const [attempt, setAttempt] = React.useState(0);
  const retry = React.useCallback(() => {
    setSettled(undefined);
    setAttempt((n) => n + 1);
  }, []);

  React.useEffect(() => {
    if (!card || printingsValueCache.has(key)) return;
    let live = true;
    prefetchCardPrintings(card, distance).then(
      () => {
        if (live) setSettled({ key, failed: false });
      },
      () => {
        if (live) setSettled({ key, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [card, distance, key, attempt]);

  if (!card) return { data: undefined, loading: false, failed: false, retry };
  if (printingsValueCache.has(key)) {
    return { data: printingsValueCache.get(key) ?? null, loading: false, failed: false, retry };
  }
  if (settled?.key === key && settled.failed) {
    return { data: undefined, loading: false, failed: true, retry };
  }
  return { data: undefined, loading: true, failed: false, retry };
}

export type SuggestAnswer = {
  mode: "name" | "syntax";
  names: Suggestion[];
  confident: boolean;
  text: string;
};

const EMPTY_ANSWER: SuggestAnswer = { mode: "name", names: [], confident: false, text: "" };

async function askSuggest(text: string): Promise<SuggestResponse> {
  const response = await fetch(`/api/suggest?q=${encodeURIComponent(text)}`);
  if (!response.ok) throw new Error(`Suggest failed (${response.status})`);
  return response.json() as Promise<SuggestResponse>;
}

export function useSuggest(
  text: string,
  distance: Distance,
  initialQuery: string,
  initialSuggestions: Suggestion[],
): SuggestAnswer {
  const [answer, setAnswer] = React.useState<SuggestAnswer>(() =>
    initialQuery && initialSuggestions.length > 0
      ? { mode: "name", names: initialSuggestions, confident: true, text: initialQuery }
      : EMPTY_ANSWER,
  );
  const trimmed = text.trim();
  const isSeededMatch = text === initialQuery && initialSuggestions.length > 0;

  React.useEffect(() => {
    if (!trimmed) return;
    if (isSeededMatch) {
      initialSuggestions
        .slice(0, 3)
        .forEach((suggestion) => void prefetchCardPrintings(suggestion, distance).catch(() => {}));
      return;
    }
    let live = true;
    void askSuggest(text)
      .then((body) => {
        if (!live || body.query !== text) return;
        const names = body.mode === "name" ? body.names : [];
        const confident = body.mode === "name" ? body.confident : false;
        names
          .slice(0, 3)
          .forEach(
            (suggestion) => void prefetchCardPrintings(suggestion, distance).catch(() => {}),
          );
        setAnswer({ mode: body.mode, names, confident, text });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [text, trimmed, distance, isSeededMatch, initialSuggestions]);

  if (!trimmed) return EMPTY_ANSWER;
  if (isSeededMatch) {
    return { mode: "name", names: initialSuggestions, confident: true, text: initialQuery };
  }
  return answer;
}

const detailCache = new Map<string, Promise<unknown>>();

function loadDetail(kind: "set" | "shop", key: string): Promise<unknown> {
  const id = `${kind}:${key}`;
  let found = detailCache.get(id);
  if (!found) {
    found = fetch(`/prototypes/search-palette/detail?${kind}=${encodeURIComponent(key)}`)
      .then((response) => {
        if (!response.ok) throw new Error(`Detail preview failed (${response.status})`);
        return response.json() as Promise<unknown>;
      })
      .then((detail) => {
        const image = (detail as SetDetail)?.top?.image;
        if (image) new Image().src = image;
        return detail;
      })
      .catch((err) => {
        detailCache.delete(id);
        throw err;
      });
    detailCache.set(id, found);
  }
  return found;
}

export function useDetail<T>(kind: "set" | "shop", key: string): T | undefined {
  const id = `${kind}:${key}`;
  const [got, setGot] = React.useState<{ id: string; value: T }>();
  React.useEffect(() => {
    let live = true;
    void loadDetail(kind, key)
      .then((value) => {
        if (live) setGot({ id, value: value as T });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [kind, key, id]);
  return got && got.id === id ? got.value : undefined;
}

type FoundState = { scope: Scope; text: string; items: (SetItem | ShopItem)[] };
const EMPTY_FOUND: FoundState = { scope: "cards", text: "", items: [] };

export function useFind(scope: Scope, text: string): FoundState {
  const [found, setFound] = React.useState<FoundState>(EMPTY_FOUND);
  const trimmed = text.trim();
  React.useEffect(() => {
    if (scope === "cards" || !trimmed) return;
    let live = true;
    void fetch(`/prototypes/search-palette/find?scope=${scope}&q=${encodeURIComponent(text)}`)
      .then((response) => {
        if (!response.ok) throw new Error(`Find failed (${response.status})`);
        return response.json() as Promise<(SetItem | ShopItem)[]>;
      })
      .then((items) => {
        items
          .slice(0, 4)
          .forEach(
            (item) => void loadDetail(scope === "sets" ? "set" : "shop", item.key).catch(() => {}),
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
      .then((response) => {
        if (!response.ok) throw new Error(`Recommendations failed (${response.status})`);
        return response.json() as Promise<unknown[]>;
      })
      .catch((err) => {
        recommendedCache.delete(scope);
        throw err;
      });
    recommendedCache.set(scope, found);
  }
  return found;
}

export function useRecommended(scope: Scope): unknown[] {
  const [got, setGot] = React.useState<{ scope: Scope; items: unknown[] }>();
  React.useEffect(() => {
    if (scope === "cards") return;
    let live = true;
    void loadRecommended(scope)
      .then((items) => {
        if (live) setGot({ scope, items });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [scope]);
  return got && got.scope === scope ? got.items : [];
}

export function representativeOf(data: CardPrintingsResponse): CardPrintingOption {
  return data.printings.find((p) => p.scryfallId === data.representativeId) ?? data.printings[0]!;
}

export function filterPrintings(
  printings: readonly CardPrintingOption[],
  query: string,
): CardPrintingOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...printings];
  return printings.filter(
    (p) =>
      p.setName.toLowerCase().includes(q) ||
      p.setCode.toLowerCase().includes(q) ||
      p.collectorNumber.toLowerCase().includes(q) ||
      p.artist.toLowerCase().includes(q),
  );
}

/** Moves a flat index across sectioned visual grids while respecting row breaks between sections. */
export function moveSectionedGridIndex(
  sectionLengths: readonly number[],
  currentIndex: number,
  direction: "left" | "right" | "up" | "down",
  cols: number,
): number {
  const total = sectionLengths.reduce((sum, n) => sum + n, 0);
  if (total === 0) return 0;
  const clamped = Math.max(0, Math.min(total - 1, currentIndex));

  if (direction === "left") return Math.max(0, clamped - 1);
  if (direction === "right") return Math.min(total - 1, clamped + 1);

  const offsets: number[] = [];
  let acc = 0;
  for (const len of sectionLengths) {
    offsets.push(acc);
    acc += len;
  }

  let sectionIdx = 0;
  for (let s = 0; s < sectionLengths.length; s += 1) {
    const start = offsets[s]!;
    const len = sectionLengths[s]!;
    if (len > 0 && clamped >= start && clamped < start + len) {
      sectionIdx = s;
      break;
    }
  }

  const start = offsets[sectionIdx]!;
  const len = sectionLengths[sectionIdx]!;
  const local = clamped - start;
  const col = local % cols;

  if (direction === "down") {
    if (local + cols < len) return start + local + cols;
    const rowEnd = Math.floor(local / cols) * cols + cols;
    if (rowEnd < len) return start + len - 1;
    for (let nextS = sectionIdx + 1; nextS < sectionLengths.length; nextS += 1) {
      const nextLen = sectionLengths[nextS]!;
      if (nextLen > 0) {
        return offsets[nextS]! + Math.min(col, nextLen - 1);
      }
    }
    return clamped;
  }

  if (local - cols >= 0) return start + local - cols;
  for (let prevS = sectionIdx - 1; prevS >= 0; prevS -= 1) {
    const prevLen = sectionLengths[prevS]!;
    if (prevLen > 0) {
      const lastRowStart = Math.floor((prevLen - 1) / cols) * cols;
      return offsets[prevS]! + Math.min(lastRowStart + col, prevLen - 1);
    }
  }
  return clamped;
}

const FINISH_LABELS: Record<string, string> = {
  nonfoil: "Nonfoil",
  foil: "Foil",
  etched: "Etched",
};

const CONDITION_SHORT: Record<string, string> = {
  near_mint: "NM",
  lightly_played: "LP",
  moderately_played: "MP",
  heavily_played: "HP",
  damaged: "DMG",
};

export function formatFinish(finish: string): string {
  return FINISH_LABELS[finish] ?? finish;
}

export function formatConditionShort(condition: string): string {
  return CONDITION_SHORT[condition] ?? condition;
}

export function formatCopies(copies: number | null): string {
  if (copies === null) return "In stock";
  return copies === 1 ? "1 copy" : `${copies} copies`;
}

export function formatShopPrice(shop: PrintingShopSummary): string {
  if (!shop.lowestPrice) return "No price";
  if (shop.highestPrice && shop.highestPrice !== shop.lowestPrice) {
    return `${shop.lowestPrice}+`;
  }
  return shop.lowestPrice;
}

export function formatReleaseYear(releasedAt: string): string {
  return releasedAt.slice(0, 4);
}

export function formatAreaPhrase(distance: Distance): string {
  if (distance === "any") return "listed shops";
  return `within ${distance} mi of Tulsa`;
}

export function formatShortArea(distance: Distance): string {
  if (distance === "any") return "Anywhere";
  return `Tulsa · ${distance} mi`;
}

export function shopNoun(count: number): string {
  return count === 1 ? "1 shop" : `${count} shops`;
}

export function slugifyCard(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function printingLabel(printing: CardPrintingOption): string {
  return `${printing.setCode.toUpperCase()} #${printing.collectorNumber}`;
}
