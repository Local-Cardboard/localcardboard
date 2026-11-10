// Lapse-style bar: a dark pill with gray stroke icons, instant tooltips, and a
// width morph between idle, recording and the timeline.
export const PANEL_CSS = `
:host { all: initial; }

.panel {
  --bg: #161616;
  --icon: rgb(255 255 255 / 0.5);
  --icon-hover: rgb(255 255 255 / 0.95);
  --hover: rgb(255 255 255 / 0.08);
  --accent: rgb(147 197 253);
  --accent-bg: rgb(96 165 250 / 0.16);
  --ring: rgb(96 165 250);
  --record: #e5484d;
  --marker: #f5b400;
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);

  /* Anchored with CSS so iOS Safari's moving toolbar never covers it (see Panel.tsx). */
  position: fixed;
  left: 50%;
  --dx: 0px;
  --dy: 0px;
  transform: translate3d(calc(-50% + var(--dx)), var(--dy), 0);
  /* Pinch zoom: --vx, --vy and --vs (set from JS, viewport.ts)
     move the bar into the visible area and scale it back to its normal size on screen.
     The origin is the anchor point: the bar's centre, at the edge it is pinned to. */
  scale: var(--vs, 1);
  --lift-ms: 240ms;
  /* One gentle curve for the bar coming back after a pinch (touch): on the strong
     curve a fade is nine-tenths done in its first quarter, which reads as a pop. */
  --ease-return: cubic-bezier(0.33, 1, 0.68, 1);
  transition: opacity 160ms var(--ease-out), translate var(--lift-ms) var(--ease-out), scale var(--lift-ms) var(--ease-out);
  z-index: 2147483000;
  font: 500 12px/1 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent; /* our :active scale is the press feedback */
  touch-action: none; /* the whole bar is a drag handle; this also skips the double-tap delay */
  visibility: hidden;
}

/* --lift is set from JS: how far Safari's floating toolbar overlaps the fixed layout (viewport.ts). */
/* The lift is its own property (translate), so it can ease without touching drag/settle (transform). */
.panel[data-slot="bottom-center"] { bottom: calc(16px + env(safe-area-inset-bottom, 0px)); translate: var(--vx, 0px) calc(var(--vy, 0px) - var(--lift, 0px) * var(--lift-on, 1)); transform-origin: 0 100%; }
.panel[data-slot="top-center"] { top: calc(16px + env(safe-area-inset-top, 0px)); translate: var(--vx, 0px) var(--vy, 0px); transform-origin: 0 0; }
.panel[data-ready] { visibility: visible; }
.panel[data-settling] { transition: transform 260ms var(--ease-out), opacity 160ms var(--ease-out), translate var(--lift-ms) var(--ease-out), scale var(--lift-ms) var(--ease-out); }
/* On touch a change of place eases (the lift, and Safari's toolbar resizing after a
   pinch); Panel.tsx sets --lift-ms to 0 for the moment the bar is put back in place.
   With a mouse the bar follows the zoom every frame, so it never eases. */
@media not (pointer: coarse) { .panel { --lift-ms: 0ms; } }
.panel[data-hidden] { opacity: 0; pointer-events: none; }
/* Touch, while a pinch or a zoomed pan is moving the view (Panel.tsx): gone at once
   (a fade would show the bar at the page's size for longer), and back in on the
   bar's own 160ms once the view is still. Opacity only. */
.panel[data-moving] { opacity: 0; pointer-events: none; transition: none; }
/* ...and back: it fades and grows in from slightly small, toward the edge it is
   pinned to, both on one duration and one curve (Panel.tsx sets data-returning). */
.shell { transform-origin: 50% 100%; }
.panel[data-slot="top-center"] .shell { transform-origin: 50% 0; }
.panel[data-moving] .shell { transform: scale(0.96); }
.panel[data-returning] { transition: opacity 240ms var(--ease-return); }
.panel[data-returning] .shell { transition: transform 240ms var(--ease-return); }
.vv-probe { position: fixed; left: 0; bottom: 0; width: 0; height: 0; visibility: hidden; pointer-events: none; }
/* The layout viewport's corner, for telling where client coordinates start (viewport.ts). */
.vv-origin { top: 0; bottom: auto; }
/* ?mi-debug=viewport: the numbers behind the lift, for checking on a real phone. */
.vv-debug {
  position: fixed;
  top: calc(8px + env(safe-area-inset-top, 0px));
  left: 8px;
  right: 8px;
  z-index: 2147483001;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgb(0 0 0 / 0.8);
  color: #fff;
  font: 500 11px/1.4 ui-monospace, "SF Mono", Menlo, monospace;
  pointer-events: none;
}
.panel[data-dragging], .panel[data-dragging] * { cursor: grabbing; }
/* A shortcut changed the bar (Panel.tsx sets data-instant): it changes at once.
   Keyboard actions get no animation; a click keeps the morph and the fade. */
.panel[data-instant] .clip[data-animate] { transition: none; }
.panel[data-instant] .content { animation: none; }

.clip {
  position: relative;
  height: 36px;
  overflow: hidden;
  border-radius: 18px;
  background: var(--bg);
  color: var(--icon);
}
/* The morph between modes animates clip-path only (paint, no layout); Panel.tsx sets the sizes. */
.clip[data-animate] { transition: clip-path 280ms var(--ease-out); }
.shell { filter: drop-shadow(0 1px 1px rgb(0 0 0 / 0.12)) drop-shadow(0 6px 10px rgb(0 0 0 / 0.2)); }

/* Content is centered and clipped, so it stays put while the bar morphs around it. */
.content {
  position: absolute;
  top: 0;
  left: 50%;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 36px;
  padding: 0 2px;
  width: max-content;
  transform: translateX(-50%);
  animation: content-in 240ms var(--ease-out);
}
/* Content sits at the edge the bar is pinned to, so a morph grows away from it. */
.panel[data-slot="bottom-center"] .content { top: auto; bottom: 0; }
@keyframes content-in {
  from { opacity: 0; filter: blur(2px); }
}
/* Touch (mostly Safari, where blur is the costliest thing to animate): opacity only. */
@keyframes content-in-fade {
  from { opacity: 0; }
}
@media (pointer: coarse) {
  .content { animation-name: content-in-fade; }
}

button {
  all: unset;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
}
button:focus-visible { outline: 2px solid rgb(255 255 255 / 0.7); outline-offset: -2px; }

.btn {
  width: 32px;
  height: 32px;
  color: var(--icon);
  transition: background-color 120ms var(--ease-out), color 120ms var(--ease-out), transform 100ms var(--ease-out);
}
.btn:active { transform: scale(0.97); }
/* No dead strips: a button answers in the 2px between it and its neighbours and in
   the bar's 2px edge above and below it. Nothing is drawn. */
.btn { position: relative; }
.btn::before { content: ""; position: absolute; inset: -2px -1px; }
.btn[aria-pressed="true"] { background: var(--accent-bg); color: var(--accent); }
.btn[aria-expanded="true"] { background: var(--hover); color: var(--icon-hover); }
@media (hover: hover) and (pointer: fine) {
  .btn:hover { background: var(--hover); color: var(--icon-hover); }
  /* A toggle that is on still answers to hover: a step brighter. */
  .btn[aria-pressed="true"]:hover { background: rgb(96 165 250 / 0.26); color: var(--accent); }
}

svg { width: 18px; height: 18px; flex: none; }

/* Record: a ring that opens into a circular arrow on hover. */
.record-icon .ring { stroke-dasharray: 100 0; transition: stroke-dasharray 160ms var(--ease-out); transform: rotate(-135deg); transform-origin: 9px 9px; }
.record-icon .arrowhead { opacity: 0; transition: opacity 120ms var(--ease-out); }
@media (hover: hover) and (pointer: fine) {
  .rec:hover .ring { stroke-dasharray: 82 18; }
  .rec:hover .arrowhead { opacity: 1; }
}

.speed-on { width: auto; padding: 0 9px; color: var(--accent); background: var(--accent-bg); }
.speed-value { font-weight: 600; font-size: 12px; }

/* Recording: just the stop button, with a slow pulse. */
.stop { width: 36px; height: 36px; margin: 0 -2px; }
.stop-square {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  background: var(--record);
  animation: rec-pulse 1500ms ease-in-out infinite;
}
@keyframes rec-pulse {
  50% { opacity: 0.55; }
}

/* Detail: four bars, the lit ones show the level. */
.detail-icon rect.lit { fill: currentColor; }
.detail-icon rect.unlit { fill: currentColor; opacity: 0.3; }

/* Copy ⇄ copied */
.swap-in { animation: swap-in 220ms var(--ease-out); }
.copied { color: rgb(52 199 89); }
@keyframes swap-in {
  from { opacity: 0; transform: scale(0.6); filter: blur(2px); }
}

/* ---- timeline track ---- */
.track {
  position: relative;
  /* Wide enough for precise scrubbing; shrinks on narrow windows. */
  width: clamp(110px, calc(100vw - 290px), 320px);
  height: 28px;
  margin: 0 4px;
  cursor: pointer;
  touch-action: none;
}
.lane {
  position: absolute;
  inset: 2px;
  border-radius: 6px;
  background: #2c2c2c;
}
.marker {
  position: absolute;
  top: 50%;
  width: 7px;
  height: 7px;
  margin: -3.5px 0 0 -3.5px;
  background: var(--marker);
  border-radius: 1px;
  transform: rotate(45deg);
  pointer-events: none;
}
.marker[data-out] { opacity: 0.35; }
.playhead {
  position: absolute;
  top: 5px;
  bottom: 5px;
  width: 2px;
  margin-left: -1px;
  border-radius: 1px;
  background: #fff;
  box-shadow: 0 0 0 0.5px rgb(0 0 0 / 0.3), 4px 0 8px rgb(0 0 0 / 0.45);
  pointer-events: none;
}
.ms {
  position: absolute;
  right: 12px;
  bottom: 4px;
  font: 500 9px/1 ui-monospace, "SF Mono", Menlo, monospace;
  color: rgb(255 255 255 / 0.5);
  opacity: 0;
  transition: opacity 200ms var(--ease-out);
  pointer-events: none;
}
.ms[data-visible] { opacity: 1; transition-duration: 120ms; }
/* Fine scrubbing (Shift-drag, or press and hold on touch): the lane lifts a step. */
.lane { transition: background-color 120ms var(--ease-out); }
.track[data-fine] .lane { background: #3a3a3a; }
.trim-dim {
  position: absolute;
  top: 2px;
  bottom: 2px;
  background: rgb(0 0 0 / 0.45);
  pointer-events: none;
}
/* The white frame with trim handles at both ends. */
.frame {
  position: absolute;
  top: 0;
  bottom: 0;
  border: 2px solid #fff;
  border-left-width: 6px;
  border-right-width: 6px;
  border-radius: 8px;
  pointer-events: none;
}
.handle {
  position: absolute;
  top: 5px;
  bottom: 5px;
  width: 14px;
  cursor: ew-resize;
  pointer-events: auto;
}
.handle::after {
  content: "";
  position: absolute;
  top: 3px;
  bottom: 3px;
  width: 2px;
  border-radius: 1px;
  background: #161616;
}
.handle[data-handle="in"] { left: -8px; }
.handle[data-handle="in"]::after { left: 4px; }
.handle[data-handle="out"] { right: -8px; }
.handle[data-handle="out"]::after { right: 4px; }

/* ---- tooltip ---- */
.tip {
  position: absolute;
  left: 50%;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 7px;
  background: #0d0d0d;
  color: #fff;
  font-size: 12px;
  white-space: nowrap;
  transform: translateX(-50%);
  pointer-events: none;
  box-shadow: 0 4px 12px rgb(0 0 0 / 0.2);
}
.tip[data-side="above"] { bottom: calc(100% + 6px); }
.tip[data-side="below"] { top: calc(100% + 6px); }
.tip kbd { font: inherit; color: rgb(255 255 255 / 0.5); }

/* ---- speed menu ---- */
.menu {
  position: absolute;
  left: 4px;
  display: flex;
  flex-direction: column;
  padding: 4px;
  min-width: 96px;
  background: var(--bg);
  border-radius: 10px;
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.08), 0 8px 24px rgb(0 0 0 / 0.28);
  transform-origin: var(--origin);
  animation: menu-in 140ms var(--ease-out);
}
.menu[data-side="below"] { top: calc(100% + 6px); --origin: top left; }
.menu[data-side="above"] { bottom: calc(100% + 6px); --origin: bottom left; }
.menu button { justify-content: space-between; height: 28px; padding: 0 8px; border-radius: 6px; color: var(--icon); }
.menu button.on { color: var(--accent); background: var(--accent-bg); }
.menu-right { left: auto; right: 4px; min-width: 170px; --origin: bottom right; }
.menu-right[data-side="below"] { --origin: top right; }
.menu button.danger { color: rgb(252 165 165); }
.menu button.disabled { opacity: 0.45; cursor: default; }
@media (hover: hover) and (pointer: fine) { .menu button:hover { background: var(--hover); color: var(--icon-hover); } }
.menu kbd { font: inherit; color: var(--icon); margin-left: 12px; }
@keyframes menu-in {
  from { opacity: 0; transform: scale(0.96); }
}

/* Counts on buttons: scope on record, annotations on annotate. */
.rec, .rel { position: relative; }
.divider { width: 1px; height: 16px; margin: 0 3px; background: rgb(255 255 255 / 0.12); flex: none; }
.badge {
  position: absolute;
  top: 3px;
  right: 3px;
  min-width: 13px;
  height: 13px;
  padding: 0 3px;
  box-sizing: border-box;
  border-radius: 7px;
  background: var(--accent);
  color: #0d0d0d;
  font: 700 9px/13px ui-sans-serif, system-ui, sans-serif;
  text-align: center;
}

/* Annotation pins on the timeline: click to jump to the moment. */
.pin {
  position: absolute;
  top: -3px;
  width: 8px;
  height: 8px;
  margin-left: -4px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 2px #161616;
  cursor: pointer;
  z-index: 2;
}

/* ---- overlays: inspect and scope ---- */
.overlays { position: fixed; inset: 0; z-index: 2147482998; pointer-events: none; }
.inspect-box, .scope-box {
  position: fixed;
  top: 0;
  left: 0;
  box-sizing: border-box;
  border-radius: calc(3px * var(--k, 1));
}
/* --k is 1/zoom under pinch zoom (Overlays.tsx): lines keep their weight on screen.
   The inspect line is a shadow's spread: an outline is never thinner than one layout
   px, which is three screen px at 3x zoom. */
.inspect-box { box-shadow: 0 0 0 calc(1.5px * var(--k, 1)) rgb(96 165 250); background: rgb(96 165 250 / 0.08); }
.scope-box { outline: calc(1.5px * var(--k, 1)) dashed var(--accent); outline-offset: calc(2px * var(--k, 1)); }
.scope-box.picking { outline-style: solid; background: rgb(147 197 253 / 0.1); }
.inspect-card {
  position: fixed;
  top: 0;
  left: 0;
  box-sizing: border-box;
  padding: 8px 10px;
  border-radius: 8px;
  background: #0d0d0d;
  color: rgb(255 255 255 / 0.9);
  font: 500 11px/17px ui-monospace, "SF Mono", Menlo, monospace;
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.25);
  transform-origin: 0 0; /* scaled by 1/zoom from its corner (Overlays.tsx) */
}
/* Annotate: the name of what a click will pick, by the pointer. It follows the pointer, so it never animates. */
.pick-chip {
  position: fixed;
  top: 0;
  left: 0;
  padding: 3px 7px;
  border-radius: 6px;
  background: #0d0d0d;
  color: rgb(255 255 255 / 0.9);
  font: 600 12px/18px ui-sans-serif, system-ui, sans-serif;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.25);
  transform-origin: 0 0;
}
.inspect-title { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 2px; font-family: ui-sans-serif, system-ui, sans-serif; font-weight: 600; font-size: 12px; }
.inspect-title span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inspect-size { color: rgb(255 255 255 / 0.45); font-weight: 500; flex: none; }
.inspect-line { overflow-wrap: anywhere; }
.inspect-line.sub { color: rgb(255 255 255 / 0.5); padding-left: 10px; }

/* ---- video takes: the recorded tab, over the replayed page (clicks pass through to it) ----
   Below the shield and Agentation's UI, so annotating and inspecting work on the page underneath. */
.video-layer {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: fill;
  z-index: 99989;
  pointer-events: none;
  background: #000;
  visibility: hidden;
}
.video-layer[data-ready]:not([data-hidden]) { visibility: visible; }

/* ---- page shield: frozen or scrubbing, the page is a still frame ----
   Below Agentation's UI (z-index 99994+), so its toolbar stays clickable. */
.shield {
  position: fixed;
  inset: 0;
  z-index: 99990;
  cursor: default;
}

/* ---- touch: 44px targets (the bar grows to 48px; buttons sit edge to edge) ----
   Gated on the pointer, not the screen width: a phone with a mouse keeps the compact bar. */
@media (pointer: coarse) {
  .clip, .content { height: 48px; }
  .clip { border-radius: 24px; }
  .content { gap: 0; }
  .btn { width: 44px; height: 44px; }
  .stop { width: 48px; height: 48px; }
  .speed-on { width: auto; min-width: 44px; padding: 0 10px; }
  .badge { top: 6px; right: 6px; }
  /* One-row timeline (tablets): room for its 7 buttons with 16px margins. */
  .track { width: clamp(96px, calc(100vw - 32px - 7 * 44px - 12px), 320px); height: 40px; }
  .lane { inset: 4px 2px; }
  .playhead { top: 8px; bottom: 8px; }
  .ms { font-size: 11px; bottom: 7px; }
  /* Trim handles: a 24px grab area around the 6px frame edge, mostly inward so it
     doesn't cover the play button next to the track. */
  .handle { top: 0; bottom: 0; width: 24px; }
  .handle[data-handle="in"] { left: -10px; }
  .handle[data-handle="in"]::after { left: 6px; top: 11px; bottom: 11px; }
  .handle[data-handle="out"] { right: -10px; }
  .handle[data-handle="out"]::after { right: 6px; top: 11px; bottom: 11px; }
  /* Pins stay 8px dots with a 32px tap area. */
  .pin::before { content: ""; position: absolute; inset: -12px; }
  .menu button { height: 44px; padding: 0 12px; font-size: 14px; }
  .menu { min-width: 120px; }
  .menu-right { min-width: 200px; }
}
/* Narrow touch screens: detail moves into ⋯ so the bar keeps 16px margins at 375px
   and the timeline keeps a usable track. */
.detail-item { display: none !important; }
@media (pointer: coarse) and (max-width: 440px) {
  .btn-detail { display: none; }
  .detail-item { display: flex !important; }
}
/* Phones: the timeline takes two rows, a full-width track over the controls, so
   scrubbing gets the whole width and every control keeps a 44px target. */
@media (pointer: coarse) and (max-width: 600px) {
  .panel[data-mode="replay"] .content {
    height: auto;
    width: min(calc(100vw - 32px), 420px);
    box-sizing: border-box;
    flex-wrap: wrap;
    justify-content: space-between;
    padding: 6px 8px 2px;
  }
  .panel[data-mode="replay"] .track { order: -1; flex: 1 0 100%; width: auto; height: 40px; margin: 0 0 2px; }
  /* Concentric corners: 20px outside, 6–8px of padding, 12px on the trim frame. */
  .panel[data-mode="replay"] .clip { border-radius: 20px; }
  .panel[data-mode="replay"] .frame { border-radius: 12px; }
  .panel[data-mode="replay"] .lane { border-radius: 9px; }
}

@media (prefers-reduced-motion: reduce) {
  /* Movement goes; the fades that show a change of state stay (docs/agents/design.md, Motion). */
  .panel, .panel[data-settling] { transition: opacity 160ms var(--ease-out); }
  .clip[data-animate], .btn { transition: none; }
  .content, .swap-in, .menu { animation-name: content-in-fade; }
  .stop-square { animation: none; }
  .btn { transition: background-color 120ms var(--ease-out), color 120ms var(--ease-out); }
  /* Reduced motion keeps the fade and drops the movement. */
  .panel[data-returning] { transition: opacity 240ms var(--ease-return); }
  .panel[data-moving] .shell { transform: none; }
}
`;
