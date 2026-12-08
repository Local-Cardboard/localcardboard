# Icon morph (Pro)

## When to use

A ghost icon button whose icon changes meaning on click: play to pause, menu to
close, mic to muted, chevron to arrow. The icon **morphs in place** rather than
cross-fading to a second icon, so the control reads as one object changing state
instead of two icons trading places. Reach for **icon swap** instead when the two
icons are unrelated (sun to moon, grid to list): a morph between unrelated shapes
is noise.

Every preset here is geometry the browser can interpolate: bars sliding and
rotating, four-point clip paths unfolding, strokes drawing themselves. None of it
uses SVG `d:` interpolation, which is Chromium-only and snaps everywhere else.

## HTML usage

```html
<!-- Play / pause: two halves of the triangle unfold into bars -->
<button class="t-morph" data-on="false" aria-pressed="false" aria-label="Play">
  <span class="t-morph-ic" aria-hidden="true">
    <span class="t-morph-play"><i></i><i></i></span>
  </span>
</button>

<!-- Menu / close: two bars meet in the middle and cross -->
<button class="t-morph" data-on="false" aria-pressed="false" aria-label="Open menu">
  <span class="t-morph-ic" aria-hidden="true">
    <span class="t-morph-menu"><i></i><i></i></span>
  </span>
</button>

<!-- Microphone: the slash draws across and cuts a gap through the body -->
<button class="t-morph" data-on="false" aria-pressed="false" aria-label="Mute microphone">
  <span class="t-morph-ic" aria-hidden="true">
    <svg viewBox="1.333 1.333 13.333 13.333">
      <defs>
        <!-- One mask per instance: suffix the id if you render several -->
        <mask id="t-morph-mic-cut">
          <rect width="16" height="16" fill="#fff" />
          <path class="t-morph-mic-cut" data-draw d="M3.4 3.4 12.6 12.6" />
        </mask>
      </defs>
      <g mask="url(#t-morph-mic-cut)">
        <path class="t-morph-mic-cap" d="M8 2.25A1.75 1.75 0 0 1 9.75 4v3.5a1.75 1.75 0 0 1-3.5 0V4A1.75 1.75 0 0 1 8 2.25Z" />
        <path d="M11.5 7.5a3.5 3.5 0 0 1-7 0" />
        <path d="M8 11.25v2.25" />
      </g>
      <path class="t-morph-mic-slash" data-draw d="M3.4 3.4 12.6 12.6" />
    </svg>
  </span>
</button>

<!-- Chevron / arrow: the shaft draws out and the head steps aside -->
<button class="t-morph" data-on="false" aria-pressed="false" aria-label="Expand to arrow">
  <span class="t-morph-ic" aria-hidden="true">
    <svg viewBox="0 0 16 16">
      <path class="t-morph-arrow-shaft" data-draw d="M10.25 8H3.5" />
      <path class="t-morph-arrow-head" d="M6.75 4.5 10.25 8l-3.5 3.5" />
    </svg>
  </span>
</button>
```

Toggle `data-on` on the button. Every preset reads the same attribute, so one
handler drives all of them, and `aria-pressed` should move with it.

Drawn strokes (`data-draw`) need their own length in `--len`; the script below
measures each path and writes it, in px. A unitless value breaks the `calc()`
that parks the dash past the end of the path, and the stroke renders drawn.

## Tunable variables

| Variable | Default | Notes |
| --- | --- | --- |
| `--morph-dur` | `320ms` | the morph itself |
| `--morph-ease` | `cubic-bezier(0.22, 1, 0.36, 1)` | one curve for every preset |
| `--morph-stagger` | `50ms` | menu only: closing slides before it unrotates |
| `--morph-size` | `32px` | button |
| `--morph-icon` | `16px` | icon box |
| `--morph-stroke` | `1.5px` | stroke weight |
| `--morph-press` | `0.94` | scale while held |
| `--morph-hover-dur` | `140ms` | tint and colour on hover |
| `--morph-ink` | `#6d6d6d` | resting icon colour |
| `--morph-ink-strong` | `#0d0d0d` | hovered icon colour |
| `--morph-hover-bg` | `rgba(0, 0, 0, 0.05)` | hover tint |

```css
:root {
  --morph-dur: 320ms;
  --morph-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --morph-stagger: 50ms;
  --morph-size: 32px;
  --morph-icon: 16px;
  --morph-stroke: 1.5px;
  --morph-press: 0.94;
  --morph-hover-dur: 140ms;
  --morph-ink: #6d6d6d;
  --morph-ink-strong: #0d0d0d;
  --morph-hover-bg: rgba(0, 0, 0, 0.05);
}
```

## CSS

```css
.t-morph {
  appearance: none;
  border: 0;
  padding: 0;
  width: var(--morph-size);
  height: var(--morph-size);
  display: grid;
  place-items: center;
  border-radius: 60px;
  background: transparent;
  color: var(--morph-ink);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition:
    background var(--morph-hover-dur) ease,
    color var(--morph-hover-dur) ease,
    transform var(--morph-hover-dur) ease;
}
.t-morph:hover { background: var(--morph-hover-bg); color: var(--morph-ink-strong); }
/* The press belongs to the button, not the icon: the morph keeps its
   own clock and is not nudged by the tap. */
.t-morph:active { transform: scale(var(--morph-press)); }
.t-morph:focus-visible { outline: 2px solid var(--morph-ink-strong); outline-offset: 2px; }

.t-morph-ic {
  position: relative;
  display: block;
  width: var(--morph-icon);
  height: var(--morph-icon);
}
.t-morph-ic svg { display: block; width: 100%; height: 100%; overflow: visible; }
.t-morph-ic svg path {
  fill: none;
  stroke: currentColor;
  stroke-width: var(--morph-stroke);
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* ── Play / pause ───────────────────────────────────────────
   The triangle is cut in half down the middle and each half is clipped
   out of its own box. Both clip paths are twelve-point polygons, three
   points to a corner: an arc approximation where the corner is rounded
   and three coincident points where it is not. Matching point order is
   what lets them interpolate, so the halves unfold into bars instead of
   cross-fading. The inner edge stays sharp, so the halves meet as one
   triangle. */
.t-morph-play { position: absolute; inset: 0; }
.t-morph-play i {
  position: absolute;
  top: 12.5%;
  height: 75%;
  background: currentColor;
  transition: clip-path var(--morph-dur) var(--morph-ease);
}
.t-morph-play i:nth-child(1) {
  left: 21.875%;
  width: 32.8125%;
  clip-path: polygon(0.00% 14.36%, 9.49% 7.15%, 28.50% 7.12%, 100.00% 25.00%, 100.00% 25.00%, 100.00% 25.00%, 100.00% 75.00%, 100.00% 75.00%, 100.00% 75.00%, 28.50% 92.88%, 9.49% 92.85%, 0.00% 85.64%);
}
.t-morph-play i:nth-child(2) {
  left: 54.6875%;
  width: 32.8125%;
  clip-path: polygon(0.00% 25.00%, 0.00% 25.00%, 0.00% 25.00%, 91.73% 47.93%, 93.15% 48.29%, 100.00% 50.00%, 100.00% 50.00%, 93.15% 51.71%, 91.73% 52.07%, 0.00% 75.00%, 0.00% 75.00%, 0.00% 75.00%);
}
.t-morph[data-on="true"] .t-morph-play i:nth-child(1) {
  clip-path: polygon(14.29% 8.33%, 19.86% 2.44%, 33.33% 0.00%, 52.38% 0.00%, 65.85% 2.44%, 71.43% 8.33%, 71.43% 91.67%, 65.85% 97.56%, 52.38% 100.00%, 33.33% 100.00%, 19.86% 97.56%, 14.29% 91.67%);
}
.t-morph[data-on="true"] .t-morph-play i:nth-child(2) {
  clip-path: polygon(19.05% 8.33%, 24.63% 2.44%, 38.10% 0.00%, 57.14% 0.00%, 70.61% 2.44%, 76.19% 8.33%, 76.19% 91.67%, 70.61% 97.56%, 57.14% 100.00%, 38.10% 100.00%, 24.63% 97.56%, 19.05% 91.67%);
}

/* ── Menu / close ───────────────────────────────────────────
   The bars slide to the centre line and rotate into the X. Closing
   delays the rotation so the lines separate before they straighten;
   opening does both at once so the X assembles as they meet. */
.t-morph-menu { position: absolute; inset: 0; }
.t-morph-menu i {
  position: absolute;
  left: 6.25%;
  right: 6.25%;
  height: var(--morph-stroke);
  border-radius: 2px;
  background: currentColor;
  transform-origin: center;
  transition:
    top var(--morph-dur) var(--morph-ease),
    transform var(--morph-dur) var(--morph-ease) var(--morph-stagger);
}
.t-morph-menu i:nth-child(1) { top: 31.25%; }
.t-morph-menu i:nth-child(2) { top: 59.375%; }
.t-morph[data-on="true"] .t-morph-menu i {
  top: calc(50% - var(--morph-stroke) / 2);
  transition:
    top var(--morph-dur) var(--morph-ease),
    transform var(--morph-dur) var(--morph-ease);
}
.t-morph[data-on="true"] .t-morph-menu i:nth-child(1) { transform: rotate(45deg); }
.t-morph[data-on="true"] .t-morph-menu i:nth-child(2) { transform: rotate(-45deg); }

/* ── Microphone on / off ────────────────────────────────────
   Filled capsule, so the mic carries the same weight as the play
   triangle. A second copy of the slash rides inside a mask and cuts a
   gap through the mic as it travels: on a filled icon a bare line reads
   as lying on top of the body rather than through it. */
.t-morph-ic svg path.t-morph-mic-cap { fill: currentColor; stroke: none; }
.t-morph-mic-slash,
.t-morph-mic-cut {
  /* One dash as long as the path, then a gap long enough that the
     pattern never comes round again: with a single-value dasharray the
     gap equals the dash, so an offset pushed past the end wraps and
     repaints a stub at the far end. */
  stroke-dasharray: var(--len, 14px) 999px;
  /* A round cap on an empty dash is still drawn: at an offset of exactly
     --len both strokes leave a dot behind (and the mask's copy bites a
     notch out of the mic). Parking them one cap further along retires
     the cap with the dash. */
  stroke-dashoffset: calc(var(--len, 14px) + var(--morph-stroke) + 1.7px);
  transition: stroke-dashoffset var(--morph-dur) var(--morph-ease);
}
.t-morph-ic svg path.t-morph-mic-cut {
  stroke: #000;
  stroke-width: calc(var(--morph-stroke) + 1.7px);
  stroke-linecap: round;
  fill: none;
}
.t-morph[data-on="true"] .t-morph-mic-slash,
.t-morph[data-on="true"] .t-morph-mic-cut { stroke-dashoffset: 0; }

/* ── Chevron / arrow ────────────────────────────────────────
   The shaft draws out from under the head, which steps aside to make
   room, so the chevron grows into an arrow in one move. */
.t-morph-arrow-head {
  transform: translateX(0);
  transition: transform var(--morph-dur) var(--morph-ease);
}
.t-morph-arrow-shaft {
  stroke-dasharray: var(--len, 8px) 999px;
  stroke-dashoffset: calc(var(--len, 8px) + var(--morph-stroke) + 1px);
  transition: stroke-dashoffset var(--morph-dur) var(--morph-ease);
}
.t-morph[data-on="true"] .t-morph-arrow-head { transform: translateX(1.25px); }
.t-morph[data-on="true"] .t-morph-arrow-shaft { stroke-dashoffset: 0; }

@media (prefers-reduced-motion: reduce) {
  .t-morph,
  .t-morph-play i,
  .t-morph-menu i,
  .t-morph-mic-slash,
  .t-morph-mic-cut,
  .t-morph-arrow-head,
  .t-morph-arrow-shaft { transition: none !important; }
}
```

The `@media (prefers-reduced-motion: reduce)` guard at the bottom of the snippet
is required — keep it. Each icon still reaches both states; only the travel
between them is dropped.

## JavaScript

```js
// One handler for every preset: the button owns a single data-on and
// the CSS decides what that means for its icon. Drawn strokes are
// calibrated to their own measured length, so a dash always retracts
// exactly to the start of its path whatever geometry a preset uses.
document.querySelectorAll(".t-morph").forEach((btn) => {
  btn.querySelectorAll("[data-draw]").forEach((path) => {
    // The unit matters: --len feeds a calc(), and a bare number makes
    // the whole declaration invalid, which renders the stroke drawn.
    path.style.setProperty("--len", path.getTotalLength().toFixed(2) + "px");
  });
  btn.addEventListener("click", () => {
    const on = btn.getAttribute("data-on") === "true";
    btn.setAttribute("data-on", on ? "false" : "true");
    btn.setAttribute("aria-pressed", on ? "false" : "true");
  });
});
```

## Notes

The mask id must be unique per mic on the page: a duplicate id makes every copy
share the first one's mask, so slashes cut through the wrong icons.

The play/pause polygons are generated, not hand-written. Both states carry twelve
points in the same order, which is the only reason they interpolate; editing one
state's point count without the other turns the morph into a jump.
