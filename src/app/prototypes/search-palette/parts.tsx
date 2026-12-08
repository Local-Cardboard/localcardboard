"use client";

import * as React from "react";
import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon } from "lucide-react";
import { ButtonBase } from "@/components/ui/button";
import { Kbd, KbdGroup } from "@/components/ui/kbd";

const TAB_WIDTH_PX = 66;
const TAB_TRACK_PAD_PX = 2;

export function SlidingTabs<T extends string>({
  label,
  options,
  value,
  onChange,
  mode = "compact",
  kind,
  animate: animateAlways = false,
}: {
  label: string;
  options: readonly { id: T; label: React.ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  mode?: "compact" | "palette";
  kind?: string;
  animate?: boolean;
}) {
  const [animate, setAnimate] = React.useState(false);
  const tabRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const activeIndex = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  const pick = (id: T) => {
    if (id !== value) setAnimate(true);
    onChange(id);
  };
  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | undefined;
    if (e.key === "ArrowRight") nextIndex = (index + 1) % options.length;
    else if (e.key === "ArrowLeft") nextIndex = (index - 1 + options.length) % options.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = options.length - 1;
    const nextOption = nextIndex === undefined ? undefined : options[nextIndex];
    if (!nextOption) return;
    e.preventDefault();
    e.stopPropagation();
    pick(nextOption.id);
    tabRefs.current[nextIndex ?? 0]?.focus();
  };
  const palette = mode === "palette";
  return (
    <div
      role="tablist"
      aria-label={label}
      data-t-tabs=""
      data-tabs-mode={palette ? "palette" : undefined}
      style={
        palette
          ? ({ "--tab-count": options.length, "--tab-index": activeIndex } as React.CSSProperties)
          : undefined
      }
    >
      <span
        data-t-tabs-pill=""
        data-animate={animate || animateAlways ? "true" : undefined}
        style={
          palette
            ? undefined
            : { transform: `translateX(${TAB_TRACK_PAD_PX + activeIndex * TAB_WIDTH_PX}px)` }
        }
        aria-hidden="true"
      />
      {options.map((o, index) => (
        <ButtonBase
          key={o.id}
          ref={(el) => {
            tabRefs.current[index] = el;
          }}
          type="button"
          role="tab"
          tabIndex={value === o.id ? 0 : -1}
          aria-selected={value === o.id}
          data-t-tab=""
          data-tab-kind={kind}
          onMouseDown={(e) => e.preventDefault()}
          onKeyDown={(e) => onTabKeyDown(e, index)}
          onClick={() => pick(o.id)}
        >
          {o.label}
        </ButtonBase>
      ))}
    </div>
  );
}

const ARROWS = {
  left: [ArrowLeftIcon, "Left arrow"],
  up: [ArrowUpIcon, "Up arrow"],
  down: [ArrowDownIcon, "Down arrow"],
  right: [ArrowRightIcon, "Right arrow"],
} as const;

export function KeyHints({
  arrows,
  arrowsDo,
  keys,
}: {
  arrows: readonly (keyof typeof ARROWS)[];
  arrowsDo: string;
  keys: readonly (readonly [key: string, does: string])[];
}) {
  return (
    <div data-takeover="hints">
      <span className="flex items-center gap-2">
        <KbdGroup>
          {arrows.map((arrow) => {
            const [Icon, name] = ARROWS[arrow];
            return (
              <Kbd key={arrow} size="palette" aria-label={name}>
                <Icon />
              </Kbd>
            );
          })}
        </KbdGroup>
        <span>{arrowsDo}</span>
      </span>
      {keys.map(([key, does]) => (
        <span key={key} className="flex items-center gap-2">
          <Kbd size="palette">{key}</Kbd>
          <span>{does}</span>
        </span>
      ))}
    </div>
  );
}
