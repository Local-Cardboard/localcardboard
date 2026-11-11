import { useState } from "react";

// A text-size change and a text-weight change, each a CSS transition (#268).
// Chromium reports a transition on font-size, font-weight and font-variation-settings
// as `0px → 0px`, `400 → 400` and `normal → normal` (README.md, "Font properties").
// Not inside a `.section`: the checks count those.
export function TextTransitions() {
  const [small, setSmall] = useState(false);
  return (
    <div className="text-transitions" data-text-transitions>
      <button type="button" className="button" data-text-toggle onClick={() => setSmall((v) => !v)}>
        Change text
      </button>
      <p className="text-size" data-text-size data-small={small || undefined}>
        Size 20px to 16px
      </p>
      <p className="text-weight" data-text-weight data-small={small || undefined}>
        Weight 400 to 700
      </p>
      <p className="text-variable" data-text-variable data-small={small || undefined}>
        Variation 400 to 700
      </p>
    </div>
  );
}
