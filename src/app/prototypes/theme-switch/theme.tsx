"use client";

// Theme switch for the Home screen prototype (Ronny, Nov 27, 2026). Follows the device
// scheme until the player switches; D switches too (Modern Web Guidance dark-mode-toggle).
import * as React from "react";
import { flushSync } from "react-dom";
import { MoonIcon, SunIcon } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type Scheme = "light" | "dark";

const KEY = "lcb-prototype-color-scheme";
const storageListeners = new Set<() => void>();
let storedChoice: Scheme | null | undefined;

function readStored(): Scheme | null {
  if (storedChoice !== undefined) return storedChoice;
  try {
    const v = localStorage.getItem(KEY);
    storedChoice = v === "light" || v === "dark" ? v : null;
  } catch {
    storedChoice = null;
  }
  return storedChoice;
}

function writeStored(v: Scheme | null) {
  storedChoice = v;
  try {
    if (v) localStorage.setItem(KEY, v);
    else localStorage.removeItem(KEY);
  } catch (error) {
    // Site data blocked: keep the choice in memory for this session.
    if (!(error instanceof DOMException) && !(error instanceof ReferenceError)) throw error;
  }
  for (const listener of storageListeners) listener();
}

function subscribeStorage(onStoreChange: () => void) {
  storageListeners.add(onStoreChange);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      storedChoice = e.newValue === "light" || e.newValue === "dark" ? e.newValue : null;
      onStoreChange();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    storageListeners.delete(onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

function subscribeDeviceScheme(onStoreChange: () => void) {
  const media = matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", onStoreChange);
  return () => media.removeEventListener("change", onStoreChange);
}

function readDeviceScheme(): Scheme {
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function serverNull(): Scheme | null {
  return null;
}

function serverLight(): Scheme {
  return "light";
}

// The page's scheme: the stored choice, else the device's. Applied as the .dark class
// globals.css keys its dark colours on, holding transitions for one frame on flip.
export function useScheme() {
  const stored = React.useSyncExternalStore(subscribeStorage, readStored, serverNull);
  const device = React.useSyncExternalStore(subscribeDeviceScheme, readDeviceScheme, serverLight);
  const shown: Scheme = stored ?? device;

  React.useLayoutEffect(() => {
    const hold = document.createElement("style");
    hold.textContent = "*:not([data-t-icon]),*::before,*::after{transition:none!important}";
    document.head.appendChild(hold);
    document.documentElement.classList.toggle("dark", shown === "dark");
    document.documentElement.style.colorScheme = shown;
    void getComputedStyle(document.body).backgroundColor;
    requestAnimationFrame(() => hold.remove());
  }, [shown]);

  React.useEffect(() => {
    return () => {
      document.documentElement.classList.remove("dark");
      document.documentElement.style.colorScheme = "";
    };
  }, []);

  const flip = React.useCallback(() => {
    const target: Scheme = shown === "dark" ? "light" : "dark";
    const next = target === device ? null : target;
    writeStored(next);
  }, [shown, device]);

  return { shown, flip };
}

// Cross-fades the page through a view transition when supported and motion is allowed.
export function fade(change: () => void) {
  if (
    !("startViewTransition" in document) ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    change();
    return;
  }
  const root = document.documentElement;
  root.dataset.themeFading = "true";
  const t = document.startViewTransition(() => flushSync(change));
  void t.finished.finally(() => {
    delete root.dataset.themeFading;
  });
}

// transitions.dev Toggle + Icon swap for dark mode.
export function ThemeSwitch({
  shown,
  flips,
  onFlip,
}: {
  shown: Scheme;
  flips: number;
  onFlip: () => void;
}) {
  const on = shown === "dark";
  return (
    <div className="flex items-center gap-2.5">
      <label
        htmlFor="theme-switch"
        className="cursor-pointer text-xs text-muted-foreground select-none"
      >
        Dark mode
      </label>
      <Tooltip>
        <TooltipTrigger
          id="theme-switch"
          role="switch"
          aria-checked={on}
          data-t-toggle=""
          data-on={on}
          data-init={flips > 0 ? "true" : undefined}
          onClick={onFlip}
        >
          <span data-t-toggle-thumb="">
            <span data-t-icon-swap="" data-state={on ? "b" : "a"}>
              <SunIcon data-t-icon="a" className="size-2.5" />
              <MoonIcon data-t-icon="b" className="size-2.5" />
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent sideOffset={8}>
          Press <Kbd>D</Kbd>
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
