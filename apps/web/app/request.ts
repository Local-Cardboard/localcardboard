import { useEffect, useState } from "react";

/** Requests still on their way. */
let waiting = 0;
/** Whether one never got its reply. */
let lost = false;

if (typeof window !== "undefined") {
  // Safari drops requests when the player leaves. If it brings the page back, load what's missing.
  addEventListener("pageshow", ({ persisted }) => {
    if (persisted && (lost || waiting > 0)) location.reload();
  });
}

/** Asks our own site for JSON. Undefined if it refuses, and throws if the reply never comes. */
export async function request<T>(path: string, signal?: AbortSignal): Promise<T | undefined> {
  waiting++;
  try {
    const response = await fetch(path, { signal });
    return response.ok ? await response.json() : undefined;
  } catch (error) {
    if (!signal?.aborted) lost = true;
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
    if (response.ok) return await response.json();
  } catch {
    // The page is still complete, so this never needs a reload.
  }
}
