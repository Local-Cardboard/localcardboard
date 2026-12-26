import { useEffect, useState } from "react";

/** Requests still on their way. */
let waiting = 0;
/** Unresolved failures that could leave the page missing data if restored from bfcache. */
const lost = new Set<() => void>();
const lostByPath = new Map<string, Set<() => void>>();

function trackLost(path: string, signal?: AbortSignal) {
  let forPath = lostByPath.get(path);
  if (!forPath) {
    forPath = new Set();
    lostByPath.set(path, forPath);
  }
  const cleanup = () => {
    lost.delete(cleanup);
    forPath.delete(cleanup);
    if (forPath.size === 0) lostByPath.delete(path);
    signal?.removeEventListener("abort", cleanup);
  };
  lost.add(cleanup);
  forPath.add(cleanup);
  // Closing a modal, switching printings or retrying aborts the old request, so its failure is gone.
  signal?.addEventListener("abort", cleanup, { once: true });
}

function clearLost(path: string) {
  const forPath = lostByPath.get(path);
  if (!forPath) return;
  for (const cleanup of [...forPath]) cleanup();
}

if (typeof window !== "undefined") {
  // Safari drops requests when the player leaves. If it brings the page back, load what's missing.
  addEventListener("pageshow", ({ persisted }) => {
    if (persisted && (lost.size > 0 || waiting > 0)) location.reload();
  });
}

/** Asks our own site for JSON. Undefined if it refuses, and throws if the reply never comes. */
export async function request<T>(path: string, signal?: AbortSignal): Promise<T | undefined> {
  waiting++;
  try {
    const response = await fetch(path, { signal });
    if (!response.ok) return undefined;
    const data: T = await response.json();
    clearLost(path);
    return data;
  } catch (error) {
    if (!signal?.aborted) trackLost(path, signal);
    throw error;
  } finally {
    waiting--;
  }
}

/** How many times the player came back to this page after leaving it. */
export function useReturns() {
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    const count = () => setReturns((old) => old + 1);
    addEventListener("return", count);
    return () => removeEventListener("return", count);
  }, []);
  return returns;
}

/** Asks again for what the page already shows. If that fails, the page can keep what it has. */
export async function requestAgain<T>(path: string, signal: AbortSignal): Promise<T | undefined> {
  try {
    const response = await fetch(path, { signal });
    if (!response.ok) return undefined;
    const data: T = await response.json();
    clearLost(path);
    return data;
  } catch {
    // The page is still complete, so this never needs a reload.
  }
}
