import { useId } from "react";

/**
 * The clear icon: a disc at half strength with a × cut out of it, so the bar
 * shows through the ×. Ronny kept "Faded" on Nov 13, 2026 (#235), from a
 * round of solid and see-through discs on /prototypes/clear: the solid disc
 * outweighed the card icon at the bar's other end.
 *
 * 16px, in the bar's icon gray. It holds still, so it is an SVG; the clear
 * button around it does the coming and going (search-bar.module.css).
 */
export function ClearIcon() {
  const cut = useId();
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: "none" }}>
      <mask id={cut}>
        <circle cx="8" cy="8" r="8" fill="white" />
        {/* 6px across, 1.5px lines with round ends. */}
        <path d="M5 5l6 6M11 5l-6 6" stroke="black" strokeWidth="1.5" strokeLinecap="round" />
      </mask>
      <circle cx="8" cy="8" r="8" fill="currentColor" fillOpacity="0.5" mask={`url(#${cut})`} />
    </svg>
  );
}
