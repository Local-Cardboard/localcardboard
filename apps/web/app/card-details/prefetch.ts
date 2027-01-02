import { request } from "../request";
import type { CardReply } from "./load";

export type CardDetailsParams = {
  card: string;
  mode: "live" | "mock";
  printing?: string;
  cursor?: string;
  size?: string;
};

function cardDetailsPath(params: CardDetailsParams) {
  return `/card-details?${new URLSearchParams(params)}`;
}

export async function askCardDetails(
  params: CardDetailsParams,
  signal?: AbortSignal,
): Promise<CardReply> {
  try {
    const reply = await request<CardReply>(cardDetailsPath(params), signal);
    if (reply) return reply;
  } catch {
    // Also when the player moved on, and then nobody reads this.
  }
  return { status: "failed" };
}

type Pending = {
  path: string;
  stop: AbortController;
  promise: Promise<CardReply>;
  timer: ReturnType<typeof setTimeout>;
};

let pending: Pending | undefined;

function dropPending() {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.stop.abort();
  pending = undefined;
}

/**
 * Starts fetching `/card-details` immediately on tile click so it runs in parallel with modal
 * chunks and React rendering. Consumed once by `useCardDetails` if the path matches.
 */
export function prefetchCardDetails(href: string) {
  if (typeof location === "undefined" || typeof fetch !== "function") return;
  let url: URL;
  try {
    url = new URL(href, location.href);
  } catch {
    return;
  }
  const card = url.searchParams.get("card");
  if (!card) return;
  const printing = url.searchParams.get("printing") ?? undefined;
  const mode = url.searchParams.get("mode") === "mock" ? "mock" : "live";
  const params: CardDetailsParams = { card, mode, ...(printing && { printing }) };
  const path = cardDetailsPath(params);
  if (pending?.path === path) return;
  dropPending();
  const stop = new AbortController();
  const timer = setTimeout(() => {
    if (pending?.stop === stop) dropPending();
  }, 10_000);
  const promise = askCardDetails(params, stop.signal);
  pending = { path, stop, promise, timer };
}

/** Consumes an in-flight prefetch when it matches `params`, wiring abort cancellation to `signal`. */
export function takePrefetchedCardDetails(
  params: CardDetailsParams,
  signal: AbortSignal,
): Promise<CardReply> | undefined {
  if (!pending) return undefined;
  const path = cardDetailsPath(params);
  if (pending.path !== path) {
    dropPending();
    return undefined;
  }
  const entry = pending;
  pending = undefined;
  clearTimeout(entry.timer);
  const onAbort = () => entry.stop.abort();
  if (signal.aborted) {
    onAbort();
  } else {
    signal.addEventListener("abort", onAbort, { once: true });
    void entry.promise.finally(() => signal.removeEventListener("abort", onAbort));
  }
  return entry.promise;
}
