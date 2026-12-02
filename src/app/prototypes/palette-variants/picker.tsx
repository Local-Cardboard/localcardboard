"use client";

// Verbatim prototype variant picker from PICKER.md (chrome, not a contestant).
import * as React from "react";
import { RotateCwIcon } from "lucide-react";
import { ButtonBase } from "@/components/ui/button";
import type { VariantId } from "./types";

export const VARIANT_OPTIONS: readonly { id: VariantId; label: string }[] = [
  { id: "ledger", label: "Ledger" },
  { id: "tabs", label: "Tabs" },
  { id: "wide", label: "Wide" },
  { id: "inspect", label: "Inspect" },
];

export function ProtoPicker({
  activeIndex,
  onSelect,
  onReplay,
}: {
  activeIndex: number;
  onSelect: (index: number) => void;
  onReplay: () => void;
}) {
  const pickerRef = React.useRef<HTMLElement>(null);
  const highlightRef = React.useRef<HTMLSpanElement>(null);
  const itemRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  const moveHighlight = React.useCallback(() => {
    const item = itemRefs.current[activeIndex];
    const highlight = highlightRef.current;
    if (!item || !highlight) return;
    highlight.style.width = `${item.offsetWidth}px`;
    highlight.style.transform = `translateX(${item.offsetLeft}px)`;
  }, [activeIndex]);

  React.useLayoutEffect(() => {
    moveHighlight();
  }, [moveHighlight]);

  React.useEffect(() => {
    window.addEventListener("resize", moveHighlight);
    return () => window.removeEventListener("resize", moveHighlight);
  }, [moveHighlight]);

  React.useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        pickerRef.current?.setAttribute("data-ready", "");
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, []);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const num = parseInt(e.key, 10);
      if (num >= 1 && num <= VARIANT_OPTIONS.length) {
        e.preventDefault();
        onSelect(num - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onSelect((activeIndex + 1) % VARIANT_OPTIONS.length);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        onSelect((activeIndex - 1 + VARIANT_OPTIONS.length) % VARIANT_OPTIONS.length);
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        onReplay();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [activeIndex, onSelect, onReplay]);

  return (
    /* oxlint-disable-next-line design-gaps/no-unknown-classes -- Verbatim picker chrome from PICKER.md */
    <nav ref={pickerRef} className="proto-picker" aria-label="Prototype variants">
      {/* oxlint-disable-next-line design-gaps/no-unknown-classes -- Verbatim picker chrome from PICKER.md */}
      <span ref={highlightRef} className="proto-picker-highlight" aria-hidden="true" />
      {VARIANT_OPTIONS.map((variant, index) => (
        <ButtonBase
          key={variant.id}
          ref={(el) => {
            itemRefs.current[index] = el;
          }}
          type="button"
          /* oxlint-disable-next-line design-gaps/no-unknown-classes, design-system/layout-only-classname -- Verbatim picker chrome from PICKER.md */
          className="proto-picker-item"
          data-active={index === activeIndex ? "" : undefined}
          aria-current={index === activeIndex ? "true" : undefined}
          onClick={() => onSelect(index)}
        >
          {variant.label}
        </ButtonBase>
      ))}
      {/* oxlint-disable-next-line design-gaps/no-unknown-classes -- Verbatim picker chrome from PICKER.md */}
      <span className="proto-picker-divider" aria-hidden="true" />
      <ButtonBase
        type="button"
        /* oxlint-disable-next-line design-gaps/no-unknown-classes, design-system/layout-only-classname -- Verbatim picker chrome from PICKER.md */
        className="proto-picker-item proto-picker-replay"
        aria-label="Replay animation (R)"
        onClick={onReplay}
      >
        <RotateCwIcon className="size-3.5" aria-hidden="true" />
      </ButtonBase>
    </nav>
  );
}
