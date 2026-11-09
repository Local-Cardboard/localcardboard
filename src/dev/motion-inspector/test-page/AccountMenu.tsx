import { useEffect, useRef, useState } from "react";

const ITEMS = ["Profile", "Settings", "Billing", "Sign out"];

export function AccountMenu() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const state = open ? "open" : "closed";

  return (
    <div className="account" ref={rootRef}>
      <button
        type="button"
        className="account-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Account
      </button>
      {/* Always mounted so the close transition can play. */}
      <div
        className="menu"
        role="menu"
        aria-label="Account menu"
        data-account-menu
        data-state={state}
        inert={!open}
      >
        {ITEMS.map((item) => (
          <button
            key={item}
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => setOpen(false)}
          >
            {item}
          </button>
        ))}
      </div>
    </div>
  );
}
