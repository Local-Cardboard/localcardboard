"use client";

import { useState } from "react";

const modes = ["system", "light", "dark"];

export function ThemeSwitch() {
  const [mode, setMode] = useState("system");
  const choose = (next: string) => {
    setMode(next);
    if (next === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = next;
  };
  return (
    <div role="group" aria-label="Theme" className="flex gap-2">
      {modes.map((name) => (
        <button
          key={name}
          type="button"
          aria-pressed={mode === name}
          onClick={() => choose(name)}
          className="rounded-control border border-border-strong px-3 py-2 text-label capitalize aria-pressed:bg-accent aria-pressed:text-content-on-accent"
        >
          {name}
        </button>
      ))}
    </div>
  );
}
