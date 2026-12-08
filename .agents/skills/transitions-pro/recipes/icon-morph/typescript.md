# Icon morph — TypeScript / React (Pro)

`<IconMorph>` — the ghost icon button with a morphing icon, typed. The morph is
pure CSS (clip paths, bar transforms, stroke dashes); the component owns the
toggle and the one measurement the CSS cannot do for itself, the length of each
drawn stroke. Pair it with the CSS variant's styles and tokens (identical class
names).

```tsx
import { useEffect, useId, useRef, useState } from "react";
import type { ButtonHTMLAttributes } from "react";

export type IconMorphPreset = "play" | "menu" | "mic" | "arrow";

export interface IconMorphProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> {
  /** Which icon pair to render. */
  preset?: IconMorphPreset;
  /** Start in the morphed state (playing, open, muted, arrow). */
  defaultOn?: boolean;
  /** Called with the new state on every click. */
  onChange?: (on: boolean) => void;
}

const LABELS: Record<IconMorphPreset, [string, string]> = {
  play: ["Play", "Pause"],
  menu: ["Open menu", "Close menu"],
  mic: ["Mute microphone", "Unmute microphone"],
  arrow: ["Expand to arrow", "Collapse to chevron"],
};

export function IconMorph({
  preset = "play",
  defaultOn = false,
  onChange,
  className,
  ...props
}: IconMorphProps) {
  const [on, setOn] = useState<boolean>(defaultOn);
  const ref = useRef<HTMLButtonElement>(null);

  // Each drawn stroke needs its own length, in px: --len feeds a calc(),
  // and a unitless value makes the declaration invalid, which renders
  // the stroke drawn instead of hidden.
  useEffect(() => {
    ref.current
      ?.querySelectorAll<SVGPathElement>("[data-draw]")
      .forEach((path) => {
        path.style.setProperty("--len", path.getTotalLength().toFixed(2) + "px");
      });
  }, [preset]);

  const toggle = () => {
    const next = !on;
    setOn(next);
    onChange?.(next);
  };

  return (
    <button
      type="button"
      ref={ref}
      className={"t-morph" + (className ? " " + className : "")}
      data-on={on}
      aria-pressed={on}
      aria-label={LABELS[preset][on ? 1 : 0]}
      onClick={toggle}
      {...props}
    >
      <span className="t-morph-ic" aria-hidden="true">
        {preset === "play" && <span className="t-morph-play"><i /><i /></span>}
        {preset === "menu" && <span className="t-morph-menu"><i /><i /></span>}
        {preset === "mic" && <MicIcon />}
        {preset === "arrow" && (
          <svg viewBox="0 0 16 16">
            <path className="t-morph-arrow-shaft" data-draw d="M10.25 8H3.5" />
            <path className="t-morph-arrow-head" d="M6.75 4.5 10.25 8l-3.5 3.5" />
          </svg>
        )}
      </span>
    </button>
  );
}

// The mask id has to be unique per instance: a duplicate makes every mic
// on the page share the first one's mask, so slashes cut the wrong icons.
function MicIcon() {
  const id: string = useId();
  return (
    <svg viewBox="1.333 1.333 13.333 13.333">
      <defs>
        <mask id={id}>
          <rect width="16" height="16" fill="#fff" />
          <path className="t-morph-mic-cut" data-draw d="M3.4 3.4 12.6 12.6" />
        </mask>
      </defs>
      <g mask={`url(#${id})`}>
        <path
          className="t-morph-mic-cap"
          d="M8 2.25A1.75 1.75 0 0 1 9.75 4v3.5a1.75 1.75 0 0 1-3.5 0V4A1.75 1.75 0 0 1 8 2.25Z"
        />
        <path d="M11.5 7.5a3.5 3.5 0 0 1-7 0" />
        <path d="M8 11.25v2.25" />
      </g>
      <path className="t-morph-mic-slash" data-draw d="M3.4 3.4 12.6 12.6" />
    </svg>
  );
}
```

## Usage

```tsx
<IconMorph preset="play" onChange={(playing: boolean) => (playing ? audio.play() : audio.pause())} />
<IconMorph preset="menu" defaultOn={navOpen} onChange={setNavOpen} />
<IconMorph preset="mic" onChange={setMuted} />
```

Controlled instead: drop the internal state and drive `data-on` yourself. The CSS
only reads that attribute, so nothing else changes.

```tsx
<button
  type="button"
  className="t-morph"
  data-on={playing}
  aria-pressed={playing}
  onClick={() => setPlaying((p: boolean) => !p)}
>
  {/* …icon markup… */}
</button>
```
