"use client";

import { useState } from "react";
import { Button } from "../../components/ui/button";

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
        <Button
          key={name}
          variant={mode === name ? "primary" : "secondary"}
          aria-pressed={mode === name}
          onClick={() => choose(name)}
        >
          {name[0]?.toUpperCase() + name.slice(1)}
        </Button>
      ))}
    </div>
  );
}
