# Motion inspector

A dev-only tool for reviewing a prototype's animation: slow it down, freeze it, record and scrub an interaction on the real page, inspect elements mid-move, annotate through [Agentation](https://www.npmjs.com/package/agentation), and copy (⇧C) the animation state as text for Claude. How Ronny uses it: `docs/agents/design.md` § Designing a component.

## Where it came from

Built on Nov 9, 2026 in `~/agentation-motion`, a private Vite test repo on the server (session "Agentation Animation Test Page Setup"), modelled on Lapse's inspector. Brought here the same day ("Motion inspector on the design pages", #240). **Changes happen here from now on** (Ronny, Nov 9). `~/agentation-motion` stays as the reference copy: its test page (`npm run dev` there) has eight kinds of motion, and `npm run smoke` there runs 140 browser checks against it. Its `notes/` and the memory folder `~/.claude/projects/-home-lcb-claude-agentation-motion/memory/` hold the verified Agentation internals and browser gotchas.

Keep it private: Agentation is PolyForm Shield 1.0.0 (fine as internal dev tooling, never redistributed), and Lapse is a paid course tool. This repo is private.

## Wiring in this repo

- **Development only.** `src/instrumentation-client.ts` (Next runs it before the app's code) loads it with `require()` inside `process.env.NODE_ENV === "development"`, so production builds drop it. Check a build with `grep -rl agentation .next/static`: nothing.
- **Which pages:** `/prototypes/*`, `/preview`, or any page opened with `?motion` (`wants.ts`). Elsewhere the clock is never patched.
- **Order:** `agentation`, then `install.ts` (creates the engine, which patches the clock), then the app. Agentation saves real timers when it loads, so its toolbar keeps real time; the app and any animation library get the virtual clock.
- **Mounting:** `boot.tsx` mounts the bar and `<Agentation>` in a React root of their own once the page has loaded, so hydration never meets them and the site's layout holds nothing of them.
- **⇧L:** the root layout puts `early.ts`'s script in `<head>` in development; it does nothing unless a page-load take was asked for.
- **The address:** Ronny opens https://death-machine-server.tailb23883.ts.net:3443 (`tailscale serve` → `127.0.0.1:3000`, set up by Ronny with sudo). Copy and video takes need a secure page. `next.config.ts` allows that host in `allowedDevOrigins`. Start the server with `npx next dev -H 127.0.0.1`.
- **Lint:** two React hooks rules are off for this folder (`eslint.config.mjs` says why). `!` marks were added for our `noUncheckedIndexedAccess`; nothing else changed from the original apart from the start-up files.
- **Tests:** the unit tests are in `test/dev/motion-inspector/` (part of `npm test`). `npm run motion:check` drives a running dev server in headless Chromium: off on the home page, on `/preview`, slow-motion, freeze, export, record and scrub, `?motion`, and a page-load take.
- **After changing the engine,** reload the page: the engine lives on `window`, so hot reload keeps the old one.

## Not brought over yet

- **The MCP bridge** (Claude driving Ronny's open tab): in the original it ran over Vite's websocket. A Next route handler plus a page connection would replace it; `commands.ts` already holds the command set. Copy `rpc-client.ts`, `vite-plugin.ts` (`pickPage`) and `scripts/motion-mcp.mjs` from the original as the starting point.
- **The Playwright adapter** (`playwright.ts` in the original), for scripted takes, including video takes.

## Architecture

One shared engine; the panel, shortcuts and Agentation bridge are thin clients.

**Clock and speed**

| File | Role |
|---|---|
| `clock.ts` | `VirtualClock`. Virtual `performance.now`/`Date.now`/timers/rAF at a speed, or frozen. `stepFrozen(ms)` steps a frozen page one frame. |
| `realtime.ts`, `patches.ts` | Real-time functions; global patches; `Animation.startTime`/`document.timeline` in virtual time (for Motion); `Element.animate` hook. |
| `engine.ts` | `Engine` / `getSharedEngine()`. Speed, freeze, detail, filter, mode (idle/recording/replay), inspect, scope, recording/replay control, page-load takes, performance, captures, export, clipboard. |
| `registry.ts` | Every animation seen (kept after finish), plus JS-motion detection from inline style changes. |

**Recording and replay**

| File | Role |
|---|---|
| `recorder.ts` | A take: DOM ops with old/new values, form values, every animation's keyframes/timing and a time map (segments), frames (virtual and real), hover/focus, triggers slice, scope. Page-load ingestion and rebase to first paint. Helpers: `currentTimeAt`, `animActiveAt`, `markerTimes`, `jsMotionAt`. |
| `replay.ts` | Scrubbing on the real DOM. A freeze sheet (`transition/animation: none`), parked script animations (`effect = null`), undo/redo of ops to the playhead, and paused "ghost" WAAPI animations at their exact time. Exit redoes ops to the end, flushes, removes the sheet, and resumes CSS animations where the take left them. |
| `ghosts.ts` | Marks ghost animations so everything else ignores them. |
| `early.ts` | ⇧L: a dev-only inline `<head>` script (injected by `src/app/layout.tsx`) that records DOM and CSS animations from document_start when the sessionStorage flag `motion-inspector:page-load-take` is set. |

**Frames and export**

| File | Role |
|---|---|
| `capture.ts` | Builds a `FrameSnapshot`: live (`captureFrame`) or recorded (`captureRecordedFrame`). Relations (self/ancestor/child/under-point/page), ambient split, superseded drop, triggers. |
| `describe.ts` | Animation → `AnimInfo`. The Chromium easing quirk; eased progress; overrides for ghosts. |
| `triggers.ts` | Rolling input + DOM-change log (`TriggerLog`). `findTriggers` links input → change → animations with evidence grades (handler / next frame / async). |
| `perf.ts` | LoAF/long-task, refresh Hz, dropped-frame clusters, per-property cost (composite/paint/layout). |
| `format.ts` | Lapse-format markdown: header, annotations, interaction, Performance, Triggers, element sections, ambient filter text, brief mode; inspect-card lines. |
| `types.ts`, `easing.ts`, `dom.ts`, `store.ts` | Snapshot types; CSS easing evaluator; element naming/selectors/tool-UI detection; annotation capture storage (localStorage). |

**Panel, input and Agentation**

| File | Role |
|---|---|
| `agentation.ts` | Agentation bridge: capture at the click, its pause/P routed to our freeze, combined copy, `toggleAnnotate`. Hides Agentation's own toolbar and exposes its controls (count, markers, clear all, settings) to our bar. Blocks page clicks while scrubbing with inspect on. |
| `shortcuts.ts` | All keyboard shortcuts, plus hold-S scope picking. |
| `panel/Panel.tsx`, `panel/styles.ts`, `panel/Overlays.tsx`, `panel/mount.tsx` | The one centered bar in a shadow root. Overlays: inspect outline/card, scope outlines. The host carries `data-feedback-toolbar`, so Agentation ignores it. |
| `index.ts` | `useMotionInspector()`: the bar, shortcuts and Agentation props. |
| `wants.ts`, `boot.tsx`, `install.ts` | Start-up in this repo (see Wiring). |
| `panel/viewport.ts` | iOS 26 Safari toolbar lift, and "typing in a field" detection (the bar hides while the keyboard is up on touch). |

**Video takes and remote commands**

| File | Role |
|---|---|
| `video.ts` | `VideoCapture`: `getDisplayMedia` (preferCurrentTab) + `MediaRecorder` (MP4 if supported, else WebM). `realStart` = the recorder's start event. |
| `perf.ts` `recordingToReal` | Take time → real time (inverse of `realToRecording`), so slow-motion takes map onto the real-time video. |
| `commands.ts` | The one remote command set: `engine.command(name, args)`, used by `npm run motion:check` → state, setSpeed, freeze, step, startRecording (with selector scope), stopRecording, seek, play, pause, trim, exitReplay, export, inspect, annotations, pageLoadTake, videoTake (always explains it needs a gesture). |

## Features and shortcuts (current)

**Combined bar**
- Centered at the bottom by default; dragging from any button snaps it between bottom-center and top-center.
- **Idle:** record · freeze · speed (menu) · inspect | annotate (count badge) · detail · copy · ⋯
- **Recording:** a red stop button.
- **Timeline:** back (discard take) · play · track (markers, playhead, ms readout, trim handles, annotation pins) · inspect · annotate · detail · copy · ⋯. On phones (touch, ≤600px) it's two rows: the track full width on top, the controls spread below.
- **⋯ menu:** hide/show markers · clear N annotations · Agentation settings. Settings open as a popover pinned to our bar (right edges aligned, 8px gap). Only Agentation's settings panel is revealed, not its bar; the panel is `position: fixed` and reads `--mi-anchor-*` variables that Panel.tsx sets on the `agentation-toolbar` host. It closes on ⋯, a press outside, or Escape. If annotate mode was off, it's turned on for settings (they need it) and back off on close, and the annotate button doesn't show it as on.
- **Touch (`pointer: coarse`):** a 48px bar with 44px buttons and 44px menu rows. On narrow touch screens (≤440px) the detail button moves into ⋯ ("Detail · Moderate", tap to cycle), so the bar keeps 16px margins at 375px. Press and hold on the track for 300ms, then drag, to scrub 8× finer (the touch version of Shift-drag; the lane lightens and the readout says "· fine"). Tooltips are mouse-only. Hover styles need `(hover: hover) and (pointer: fine)`.
- **Positioning:** the bar is anchored with CSS (`left: 50%`, `bottom`/`top: 16px + env(safe-area-inset-*)`). On top of that, `panel/viewport.ts` lifts it: iOS 26 Safari lays out fixed elements in an area that runs under its floating bottom toolbar, while `visualViewport` stops above it. A zero-size fixed probe at `bottom: 0` measures the gap. The lift **only grows** (sampled 150ms after scrolling goes quiet, ignoring `offsetTop`, zoom, typing and gaps over 160px) and resets on a width change, so the bar stays still while the toolbar collapses and expands. It's applied with the CSS `translate` property (eased 240ms), separate from the drag/settle `transform`, and to the settings anchor (`--mi-lift`). `?mi-debug=viewport` shows the numbers on screen, for checking on a real phone. On touch screens the bar fades out while a text field is focused (keyboard up), since Safari's URL pill takes that space. Dragging offsets it with `--dx/--dy`, and a FLIP settles it into the new slot.
- Tooltips are instant. After copying, the tooltip reads "Copied · ~N tokens".
- **Morph between modes:** the bar takes the larger of its old and new sizes at once, a clip-path inset animates from the old shape to the new (280ms, `--ease-out`, paint only), then it settles to the new size (`Panel.tsx`, morph effect). The shadow is a `drop-shadow` on `.shell` so the clip can't cut it. Content sits at the pinned edge. Mode content fades in with a 2px blur on desktop, opacity only on touch.

**Shortcuts** (all ignored while typing in a field)

| Keys | What it does |
|---|---|
| ⌥P | Freeze. On the timeline it plays/pauses the take. |
| ⇧S / ⇧D / ⇧F | Speed / detail level / ambient filter (involved → active → all animations) |
| ⇧C | Copy. Agentation's markdown comes first when its mode is on. |
| ⇧R | Record start/stop. On the timeline it starts a new take. |
| ⇧L | Page-load take |
| ⇧V | Video take: start (the browser asks to share this tab), stop. On a video take's timeline: switch between the video and the replayed page. Also ⋯ → Video take |
| ⇧I | Inspect |
| ⇧A | Annotate (Agentation mode) |
| ← → | On the timeline: step a recorded frame. While frozen: → steps the live page one frame. |
| Shift-drag | Fine scrubbing (8×) |
| Hold S + click | Scope the next take; clicking the page background clears it. Only active while Agentation's mode is off. |

**Behavior**
- **Shield:** frozen or scrubbing pages ignore hover and clicks, unless ⇧I or Agentation's mode is on.
- **Inspect:** hover outlines an element and shows a card with its state at this frame. On touch, a tap locks onto the element (first tap inspects, second clicks; while annotating, taps go through). Starting a take turns inspect off; it toggles on the timeline too. The outline is placed directly (not via React) and re-placed after the page's rAF callbacks (`clock.onAfterFrame`), so it tracks JS-driven motion without a frame of lag.
  - While frozen, clicks reach the page.
  - While scrubbing, clicks are blocked, because the app's state is at the end of the take.

**Video takes:** the DOM recorder runs underneath, so markers, export ("(video take)" in the header), pins and inspect work as usual. The video plays in a click-through layer (z 99989, below the shield and Agentation) seeked with the playhead. The page underneath is the DOM replay at the same moment, so annotating and inspecting hit the real elements.

## Known limits

- `Date.now` lags real time after slow-motion until reload, and `new Date()` isn't virtualized.
- JS motion shows only its current value (labelled `(JS)`), and its trigger timing is approximate.
- Replay doesn't cover the page's own shadow roots, scroll position, canvas, or values set by code without an input event. CSS loop animations resume from their recorded time.
- In a page-load take, the first few hundred ms run at 1× (before the engine boots), and dropped frames before boot aren't measured (LoAF is).
- Scoping an element that later unmounts empties the scope.
- **Video takes:** Chromium desktop only (no `getDisplayMedia` on iOS). The video can trail the DOM timeline by a frame or two of capture latency (about 50ms measured in headless; less on a real GPU). Chrome's "sharing this tab" bar may resize the viewport as the take starts. Our own bar shows in the video.
- **Smoke flake (in the original repo's browser checks):** "recorded triggers: click on Feedback → data-stage change → morph" failed twice in about 20 runs (a hover event got in first); not investigated.
