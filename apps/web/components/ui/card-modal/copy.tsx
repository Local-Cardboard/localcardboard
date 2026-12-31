"use client";

import { Menu } from "@base-ui/react/menu";
import { memo, useEffect, useRef, useState } from "react";
import { Button } from "../button";
import { useCardSelection } from "./context";
import { Icon } from "./icon";
import { item, popup } from "./menu";

/** Keeps every label's width, so nothing moves when one replaces another. */
const swap = "grid *:invisible *:col-start-1 *:row-start-1 *:data-shown:visible";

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
    <span className={swap} aria-live="polite">
      <span data-shown={state === "idle" || undefined}>{children}</span>
      <span data-shown={state === "done" || undefined}>Copied</span>
      <span data-shown={state === "failed" || undefined}>Can’t copy</span>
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

function CopyItem({
  icon,
  label,
  text,
}: {
  icon: "copy" | "link";
  label: string;
  text: () => string;
}) {
  const { state, copy } = useCopy(text);
  return (
    // Stays open to say it worked.
    <Menu.Item onClick={copy} closeOnClick={false} className={item}>
      <Icon name={state === "done" ? "done" : icon} />
      <Label state={state}>{label}</Label>
    </Menu.Item>
  );
}

/** In the corner with Close, so it stays put however long the card's name is. */
export const CopyMenu = memo(function CopyMenu() {
  const { name, link } = useTexts();
  return (
    <Menu.Root>
      <Menu.Trigger
        render={<Button variant="quiet" aria-label="Copy" title="Copy" className="w-11" />}
      >
        <Icon name="copy" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="end">
          <Menu.Popup className={popup}>
            <CopyItem icon="copy" label="Copy name" text={name} />
            <CopyItem icon="link" label="Copy link" text={link} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
});
