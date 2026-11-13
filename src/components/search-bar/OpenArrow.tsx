/**
 * The open arrow at the end of the line under the bar: a chevron pointing
 * down at the ledger the line opens. Ronny kept "Turn" on Nov 13, 2026
 * (#235), over a chevron whose arms fold through flat and one cut out of the
 * clear button's disc (/prototypes/open-arrow).
 *
 * 16px, 8px across and 4px tall, in 1.5px lines with round ends, as the
 * clear icon's ×. It holds still, so it is an SVG; the line's arrow box
 * turns it over while the ledger is open (search-bar.module.css, .chevron).
 */
export function OpenArrow() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ display: "block" }}>
      {/* Centred on the box, so it turns over in place. */}
      <path
        d="M4 6l4 4 4-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
