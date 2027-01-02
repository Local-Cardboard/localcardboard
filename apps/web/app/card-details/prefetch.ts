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

const PREFETCH_TTL_MS = 10_000;

type Pending = {
  path: string;
  stop: AbortController;
  promise: Promise<CardReply>;
  timer: ReturnType<typeof setTimeout>;
  expiresAt: number;
  settled: boolean;
};

let pending: Pending | undefined;

/** Aborts and discards any unconsumed `/card-details` prefetch. */
export function clearPrefetchedCardDetails() {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.stop.abort();
  pending = undefined;
}

if (typeof window !== "undefined") {
  addEventListener("popstate", clearPrefetchedCardDetails);
  addEventListener("return", clearPrefetchedCardDetails);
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
  // Deduplicate only a still-in-flight request for the same path; never reuse a settled/stale one.
  if (pending?.path === path && !pending.settled && Date.now() < pending.expiresAt) return;
  clearPrefetchedCardDetails();
  const stop = new AbortController();
  const timer = setTimeout(() => {
    if (pending?.stop === stop) clearPrefetchedCardDetails();
  }, PREFETCH_TTL_MS);
  const promise = askCardDetails(params, stop.signal);
  const entry: Pending = {
    path,
    stop,
    promise,
    timer,
    expiresAt: Date.now() + PREFETCH_TTL_MS,
    settled: false,
  };
  pending = entry;
  // Keep `timer` running after settlement so an unconsumed settled reply expires on schedule.
  void promise.finally(() => {
    entry.settled = true;
  });
}

/** Consumes an in-flight prefetch when it matches `params`, wiring abort cancellation to `signal`. */
export function takePrefetchedCardDetails(
  params: CardDetailsParams,
  signal: AbortSignal,
): Promise<CardReply> | undefined {
  if (!pending) return undefined;
  const path = cardDetailsPath(params);
  if (pending.path !== path || Date.now() >= pending.expiresAt) {
    clearPrefetchedCardDetails();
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
    // Detach only on successful settlement; keep abort wired on failure so closing the failed modal
    // aborts `entry.stop` and clears `lostByPath` in `request.ts`.
    void entry.promise.then((reply) => {
      if (reply.status !== "failed") signal.removeEventListener("abort", onAbort);
    });
  }
  return entry.promise;
}
