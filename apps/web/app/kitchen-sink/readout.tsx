"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";

// Every number on the page is measured from the element it describes, never typed.

function useReadout<T extends HTMLElement>(read: (element: T) => string) {
  const ref = useRef<T>(null);
  const [text, setText] = useState("");
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  useEffect(() => {
    const update = () => {
      if (ref.current) setText(latest.current(ref.current));
    };
    const theme = new MutationObserver(update);
    theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    const device = matchMedia("(prefers-color-scheme: dark)");
    device.addEventListener("change", update);
    window.addEventListener("resize", update);
    document.fonts.addEventListener("loadingdone", update);
    update();
    return () => {
      theme.disconnect();
      device.removeEventListener("change", update);
      window.removeEventListener("resize", update);
      document.fonts.removeEventListener("loadingdone", update);
    };
  }, []);
  return [ref, text] as const;
}

const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);

function hex(color: string) {
  const pairs = channels(color)
    .slice(0, 3)
    .map((channel) => channel.toString(16).padStart(2, "0"));
  return "#" + pairs.join("");
}

function luminance(color: string) {
  const [r = 0, g = 0, b = 0] = channels(color).map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(one: string, two: string) {
  const [dark = 0, light = 0] = [luminance(one), luminance(two)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

// The first painted background at or above an element.
function backdrop(element: HTMLElement | null): string {
  if (!element) return "rgb(255, 255, 255)";
  const color = getComputedStyle(element).backgroundColor;
  return channels(color)[3] === 0 ? backdrop(element.parentElement) : color;
}

export function TextSample({ className, children }: { className: string; children: ReactNode }) {
  const [ref, text] = useReadout<HTMLParagraphElement>((element) => {
    const value = ratio(getComputedStyle(element).color, backdrop(element));
    return `${value.toFixed(2)}:1${value < 4.5 ? " · under 4.5" : ""}`;
  });
  return (
    <div className="flex items-baseline justify-between gap-4">
      <p ref={ref} className={className}>
        {children}
      </p>
      <span className="shrink-0 text-label tabular-nums">{text}</span>
    </div>
  );
}

export function BorderSample({ className, name }: { className: string; name: string }) {
  const [ref, text] = useReadout<HTMLDivElement>((element) => {
    const value = ratio(getComputedStyle(element).borderTopColor, backdrop(element));
    return `${value.toFixed(2)}:1`;
  });
  return (
    <div ref={ref} className={`rounded-control border p-3 text-label ${className}`}>
      {name} <span className="tabular-nums">{text}</span>
    </div>
  );
}

export function Fill({ name }: { name: string }) {
  const [ref, text] = useReadout<HTMLParagraphElement>((element) => hex(backdrop(element)));
  return (
    <p ref={ref} className="text-label">
      {name} <span className="tabular-nums">{text}</span>
    </p>
  );
}

export function TypeSample({ className, children }: { className: string; children: ReactNode }) {
  const [ref, text] = useReadout<HTMLDivElement>((element) => {
    const style = getComputedStyle(element);
    const family = (style.fontFamily.split(",")[0] ?? "").replaceAll('"', "");
    const loaded = [...document.fonts].some(
      (face) => face.family.replaceAll('"', "") === family && face.status === "loaded",
    );
    const size = parseFloat(style.fontSize);
    const leading = (parseFloat(style.lineHeight) / size).toFixed(2);
    return `${family}${loaded ? "" : " (not loaded)"} · ${size.toFixed(0)}px · ${style.fontWeight} · ${leading}`;
  });
  return (
    <div className="grid gap-2 border-t border-border py-6">
      <p className="text-label text-content-tertiary tabular-nums">
        {className.split(" ").at(-1)} · {text}
      </p>
      <div ref={ref} className={className}>
        {children}
      </div>
    </div>
  );
}

export function ShapeSample({ className, name }: { className: string; name: string }) {
  const [ref, text] = useReadout<HTMLDivElement>(
    (element) => getComputedStyle(element).borderTopLeftRadius,
  );
  return (
    <div ref={ref} className={`grid h-32 place-content-center text-center text-label ${className}`}>
      {name}
      <span className="tabular-nums">{text}</span>
    </div>
  );
}

export function MotionSample({ name, still, moved, className }: Record<string, string>) {
  const [on, setOn] = useState(false);
  const [ref, text] = useReadout<HTMLDivElement>((element) => {
    const style = getComputedStyle(element);
    return `${style.transitionDuration} · ${style.transitionTimingFunction}`;
  });
  return (
    <div className="grid gap-4 p-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p>{name}</p>
          <p className="text-label text-content-tertiary tabular-nums">{text}</p>
        </div>
        <Button variant="secondary" onClick={() => setOn(!on)}>
          Play
        </Button>
      </div>
      <div ref={ref} className={`${className} ${on ? moved : still}`} />
    </div>
  );
}
