import { useState } from "react";

const EXIT_MS = 300;

// CSS exit transition, then unmounted by setTimeout: the classic pattern that
// breaks when animations are slowed but timers aren't.
export function DismissNotice() {
  const [state, setState] = useState<"shown" | "closing" | "gone">("shown");

  const dismiss = () => {
    setState("closing");
    setTimeout(() => setState("gone"), EXIT_MS);
  };

  if (state === "gone") {
    return (
      <button type="button" className="button" onClick={() => setState("shown")}>
        Show notice again
      </button>
    );
  }

  return (
    <div className="notice" data-notice data-state={state}>
      <span>Your trial ends in 3 days.</span>
      <button type="button" className="button" onClick={dismiss} disabled={state === "closing"}>
        Dismiss
      </button>
    </div>
  );
}
