"use client";

import { Menu } from "@base-ui/react/menu";
import { memo, useEffect, useRef, useState } from "react";
import { useCardSelection } from "./context";

type Copied = "idle" | "done" | "failed";

function useCopy(text: () => string) {
  const [state, setState] = useState<Copied>("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text());
      setState("done");
    } catch {
      setState("failed");
    }
    timer.current = setTimeout(() => setState("idle"), 2000);
  };
  return { state, copy: () => void copy() };
}

function Label({ state, children }: { state: Copied; children: string }) {
  return (
    <span aria-live="polite">
      {state === "idle" ? children : state === "done" ? "Copied" : "Can’t copy"}
    </span>
  );
}

function useTexts() {
  const { details, link } = useCardSelection();
  return {
    name: () => details.card.name,
    link: () => new URL(link, location.origin).href,
  };
}

function CopyItem({ label, text }: { label: string; text: () => string }) {
  const { state, copy } = useCopy(text);
  return (
    // Stays open to say it worked.
    <Menu.Item onClick={copy} closeOnClick={false}>
      <Label state={state}>{label}</Label>
    </Menu.Item>
  );
}

export const CopyMenu = memo(function CopyMenu() {
  const { name, link } = useTexts();
  return (
    <Menu.Root>
      <Menu.Trigger>Copy</Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="end">
          <Menu.Popup data-popup="">
            <CopyItem label="Copy name" text={name} />
            <CopyItem label="Copy link" text={link} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
});
