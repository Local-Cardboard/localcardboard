# Motion inspector

A dev-only tool for reviewing a prototype's animation: slow it down, freeze it, record and scrub an interaction on the real page, inspect elements mid-move, annotate through [Agentation](https://www.npmjs.com/package/agentation), and copy (⇧C) the animation state as text for Claude. How Ronny uses it: `docs/agents/design.md` § Designing a component.

## Where it came from

Built on Nov 9, 2026 in `~/agentation-motion`, a private Vite test repo on the server (session "Agentation Animation Test Page Setup"), modelled on Lapse's inspector. Brought here the same day ("Motion inspector on the design pages", #240). **Changes happen here from now on** (Ronny, Nov 9). Its test page and browser checks came over on Nov 9 too (#241), so a change is checked here: `npm run motion:check`. `~/agentation-motion` stays as the reference copy. Its `notes/` and the memory folder `~/.claude/projects/-home-lcb-claude-agentation-motion/memory/` hold the verified Agentation internals and browser gotchas.

Keep it private: Agentation is PolyForm Shield 1.0.0 (fine as internal dev tooling, never redistributed), and Lapse is a paid course tool. This repo is private.

## Wiring in this repo

- **Development only.** `src/instrumentation-client.ts` (Next runs it before the app's code) loads the clock with `require()` inside `process.env.NODE_ENV === "development"`, and the root layout loads the bar the same way, so production builds drop both. Check a build with `grep -rl agentation .next/static`: nothing.
- **Which pages:** `/prototypes/*`, `/preview`, the test page `/motion-test`, or any page opened with `?motion` (`wants.ts`). Elsewhere the clock is never patched.
- **Order:** `install.ts` runs before the app: it hands Agentation the real timers, then creates the engine, which patches the clock. The app and any animation library get the virtual clock; Agentation's toolbar keeps real time.
- **Two copies of every module.** Next bundles `src/instrumentation-client.ts` apart from the app, so a module loaded from both exists twice. The engine and the real timers are shared through `window`, which is why that works. Agentation saves the timers it finds when its module loads, and its module loads with the bar, after the clock is patched; so `install.ts` puts the real ones where Agentation looks first (`window.__agentation_freeze`).
- **Mounting:** the root layout renders `boot.tsx`'s `MotionInspectorBar` in the app's own React tree. It shows nothing on the server or on a page whose clock wasn't patched, and loads `inspector.tsx` (the bar and `<Agentation>`) in the browser only. A React root of its own, started from `instrumentation-client.ts`, stopped Next from hydrating the page most of the time: every button on the page was dead.
- **⇧L:** the root layout puts `early.ts`'s script in `<head>` in development; it does nothing unless a page-load take was asked for.
- **The address:** Ronny opens the design pages at the HTTPS tailnet address (`CLAUDE.local.md` § Network; `tailscale serve` forwards it to `127.0.0.1:3000`). Copy and video takes need a secure page. `next.config.ts` allows that host in `allowedDevOrigins`.
- **Next's dev badge is off** (`devIndicators: false` in `next.config.ts`): on a phone it sat on top of the bar and took its taps. Errors still show.
- **Lint:** two React hooks rules are off for this folder (`eslint.config.mjs` says why). `!` marks were added for our `noUncheckedIndexedAccess`. Until M11 nothing else differed from the original apart from the start-up files; M11 (#246, from Nov 10, 2026) changes the inspector itself here, and `density.ts` and `picker.ts` exist only here.
- **Tests:** the unit tests are in `test/dev/motion-inspector/` (part of `npm test`). `npm run motion:check` (`src/tools/motion-inspector-check.mjs`, usage at its top) runs the browser checks in headless Chromium against the test page: which pages get the inspector, then speed, freeze, annotations, copy, record and scrub, true distances, held hovers, picking, scope, page-load takes, the touch bar at 375px, video takes, the Playwright adapter and pinch zoom (the page scale set through the browser's debug protocol, `Emulation.setPageScaleFactor`; the mouse wheel then pans). Every check runs twice, side by side: at screen density 1 and at a real density of 2 (see Density). Run it after any change here; it is no part of `npm test` or CI.
- **The test page:** `/motion-test` (`test-page/`, development only): eight kinds of motion and a page-load intro; its hover section also has a button that lifts on keyboard focus, and a last section holds things that are hard to pick (a thin-stroke icon, two tiny dots, a fading notice with clicks off, a covered element, three invisible ones), each marked `data-pick`. Its class names and data attributes are the check's selectors.
- **After changing the engine,** reload the page: the engine lives on `window`, so hot reload keeps the old one.

## Not brought over yet

- **The MCP bridge** (Claude driving Ronny's open tab): in the original it ran over Vite's websocket. A Next route handler plus a page connection would replace it; `commands.ts` already holds the command set. Copy `rpc-client.ts`, `vite-plugin.ts` (`pickPage`) and `scripts/motion-mcp.mjs` from the original as the starting point, and its eight checks from the end of the original's `scripts/smoke.mjs`.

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
| `recorder.ts` | A take: DOM ops with old/new values, form values, every animation's keyframes/timing and a time map (segments), frames (virtual and real), hover/focus, triggers slice, scope. Page-load ingestion and rebase to first paint. Helpers: `currentTimeAt`, `animActiveAt`, `markHolds`, `shownAt`, `markerTimes`, `jsMotionAt`. |
| `replay.ts` | Scrubbing on the real DOM. A freeze sheet (`transition/animation: none`), parked script animations (`effect = null`), undo/redo of ops to the playhead, and paused "ghost" WAAPI animations at their exact time, with held end values (below). Exit redoes ops to the end, flushes, removes the sheet, and resumes CSS animations where the take left them. |
| `ghosts.ts` | Marks ghost animations so everything else ignores them. |
| `early.ts` | ⇧L: a dev-only inline `<head>` script (injected by `src/app/layout.tsx`) that records DOM and CSS animations from document_start when the sessionStorage flag `motion-inspector:page-load-take` is set. |
| `density.ts` | True distances for CSS transitions on `transform` (see Density): measures the page's factor with a hidden probe transition, and divides the lengths in a transform list by it. |

**Density.** Chromium reports the keyframes of a CSS transition on `transform` in device pixels: every length in the list is multiplied by the screen density × the browser's zoom × the element's CSS zoom. On a Retina screen a `translateY(-4px)` reads as `translateY(-8px)`, so a take moved twice as far as the page and the copy stated the doubled distance. The page itself is right, and so are percentages, scale factors, every other property, CSS animations and script animations (measured in Chromium 156; the table is in #247). `density.ts` divides the lengths back wherever a transition's keyframes are read: when the recorder notes an animation (the ghosts are built from the corrected keyframes) and when a live frame is described. The factor is measured when a take starts and when the density changes.

**Held end values.** In a take, a finished CSS transition keeps showing its end value until the next transition on the same element and property starts, the element leaves the page, or the take ends (`recorder.ts`: `markHolds`, `shownAt`). Replay redoes the recorded page changes, but it can't put the pointer or the keyboard focus back on an element, so without the hold a hovered, pressed or focused look fell back to rest the moment its transition ended. Where a recorded page change already gives the end value, the hold shows the same value. A held value is not listed as running: the copy and the inspect card follow the rule for finished animations (shown "@ done" for a second, then dropped).

To see the density bug, the density has to be real. Playwright's `deviceScaleFactor` context option does not show it: launch with `chromium.launch({ args: ["--force-device-scale-factor=2"] })` and `browser.newContext({ viewport: null })`, start a transition on `transform` with a pixel distance, and read `animation.effect.getKeyframes()`. `npm run motion:check` does this for its density-2 run. ⌘+ browser zoom can't be set in headless Chromium and is not checked; CSS zoom multiplies the same way and is.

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
| `agentation.ts` | Agentation bridge: capture at the click, its pause/P routed to our freeze, combined copy, `toggleAnnotate`. Answers Agentation's element lookup with the picker's element for the length of one click (see Annotate). Hides Agentation's own toolbar, hover outline and hover label, and exposes its controls (count, markers, clear all, settings) to our bar. Blocks page clicks while scrubbing with inspect on. |
| `picker.ts` | The one picking rule (see Picking): a point in, an element out. Used by Inspect, hold-S scope picking and the capture at an annotating click. |
| `shortcuts.ts` | All keyboard shortcuts, plus hold-S scope picking. |
| `panel/Panel.tsx`, `panel/styles.ts`, `panel/Overlays.tsx`, `panel/mount.tsx` | The one centered bar in a shadow root. Overlays: the one outline for Inspect and Annotate, Inspect's card, Annotate's name chip, scope outlines. The host carries `data-feedback-toolbar`, so Agentation ignores it. |
| `index.ts` | `useMotionInspector()`: the bar, shortcuts and Agentation props. |
| `wants.ts`, `install.ts`, `boot.tsx`, `inspector.tsx` | Start-up in this repo (see Wiring). |
| `panel/viewport.ts` | iOS 26 Safari toolbar lift, "typing in a field" detection (the bar hides while the keyboard is up on touch), and the visible area under pinch zoom with the bar's place in it. |

**Video takes and remote commands**

| File | Role |
|---|---|
| `video.ts` | `VideoCapture`: `getDisplayMedia` (preferCurrentTab) + `MediaRecorder` (MP4 if supported, else WebM). `realStart` = the recorder's start event. |
| `perf.ts` `recordingToReal` | Take time → real time (inverse of `realToRecording`), so slow-motion takes map onto the real-time video. |
| `playwright.ts` | The Playwright adapter: `motionInspector(page)` drives the engine from a script (usage at its top), for scripted takes, video takes included. |
| `commands.ts` | The one remote command set: `engine.command(name, args)`, used by the Playwright adapter → state, setSpeed, freeze, step, startRecording (with selector scope), stopRecording, seek, play, pause, trim, exitReplay, export, inspect, annotations, pageLoadTake, videoTake (always explains it needs a gesture). |

## Features and shortcuts (current)

**Combined bar**
- Centered at the bottom by default; dragging from any button snaps it between bottom-center and top-center.
- **Idle:** record · freeze · speed (menu) · inspect | annotate (count badge). Detail · copy · ⋯ join them when there is something to copy: Annotate is on, this page has an annotation, or Agentation's settings are open (they hang off ⋯). The bar changes width with the morph below. Every shortcut works whether or not its button is showing (⇧C, ⇧D, ⇧V).
- **Recording:** a red stop button.
- **Timeline:** back (discard take) · play · track (markers, playhead, ms readout, trim handles, annotation pins) · inspect · annotate · detail · copy · ⋯. On phones (touch, ≤600px) it's two rows: the track full width on top, the controls spread below.
- **⋯ menu:** hide/show markers · clear N annotations · Agentation settings. Settings open as a popover pinned to our bar (right edges aligned, 8px gap). Only Agentation's settings panel is revealed, not its bar; the panel is `position: fixed` and reads `--mi-anchor-*` variables that Panel.tsx sets on the `agentation-toolbar` host. It closes on ⋯, a press outside, or Escape. If annotate mode was off, it's turned on for settings (they need it) and back off on close, and the annotate button doesn't show it as on.
- **Touch (`pointer: coarse`):** a 48px bar with 44px buttons and 44px menu rows. The idle bar is the same slim five. On narrow touch screens (≤440px) the expanded bar's detail button moves into ⋯ ("Detail · Moderate", tap to cycle), so the bar keeps 16px margins at 375px. Press and hold on the track for 300ms, then drag, to scrub 8× finer (the touch version of Shift-drag; the lane lightens and the readout says "· fine"). Tooltips are mouse-only. Hover styles need `(hover: hover) and (pointer: fine)`.
- **Positioning:** the bar is anchored with CSS (`left: 50%`, `bottom`/`top: 16px + env(safe-area-inset-*)`). On top of that, `panel/viewport.ts` lifts it: iOS 26 Safari lays out fixed elements in an area that runs under its floating bottom toolbar, while `visualViewport` stops above it. A zero-size fixed probe at `bottom: 0` measures the gap. The lift follows the latest sample it can trust, down as well as up (sampled 150ms after scrolling or a touch goes quiet, ignoring `offsetTop`, zoom, typing and gaps over 160px), and resets on a width change. Until Nov 10, 2026 it only grew, so that the bar stayed still while the toolbar collapsed; but Safari sometimes lays the fixed layout out above the toolbar (gap 0), and on Ronny's iPhone a 93px lift kept from earlier left the bar mid-screen (`inner 715 · fixed 715 · sample 0 · lift 93` in his debug screenshot). Now the bar moves down, eased, when the gap goes. It's applied with the CSS `translate` property (eased 240ms), separate from the drag/settle `transform`, and to the settings anchor (`--mi-lift`). `?mi-debug=viewport` shows the numbers on screen, for checking on a real phone. On touch screens the bar fades out while a text field is focused (keyboard up), since Safari's URL pill takes that space. Dragging offsets it with `--dx/--dy`, and a FLIP settles it into the new slot.
- **Pinch zoom:** fixed elements are laid out against the whole window, and a pinch zoom shows a magnified piece of it, so a bar anchored at the bottom was off screen and three times its size at 3×. `panel/viewport.ts` reads the piece on screen from `visualViewport` (`visibleArea`) and works out how far to move the bar and how much to scale it (`barPlacement`); `Panel.tsx` sets that as `--vx`, `--vy` and `--vs` on the bar at every `visualViewport` resize and scroll. The bar is scaled by 1/zoom about its anchor point, so it keeps its 16px margin and its size on screen, in both slots, while zooming and panning. Its tooltips and menus are its children and come with it. Dragging is kept inside what is on screen, and the nearest slot is the nearer half of it. The timeline track and the drag threshold measure in the bar's own px (`barScale`), so scrubbing lands on the time drawn under the pointer. With no zoom the three values are 0, 0 and 1. The same on touch (Ronny, Nov 10, 2026: zoomed in on his phone, the bar was gone; the spec had left touch alone). There the anchor is read from the bar's own CSS (16px plus the safe area) and the layout's bottom from the fixed probe, and while zoomed the Safari toolbar lift is switched off (`--lift-on`), since the visible area already stops above the toolbar. **Safari measures differently.** Chromium gives an element's box and the pointer from the corner of the whole window; Safari (every iPhone browser) gives them from the corner of what is on screen whenever that is offset: pinched in and panned, or pushed up by the keyboard. Fixed elements are placed from the window's corner in both. On Ronny's iPhone (Nov 10, 2026) that put the bar below the screen when pinched in and the Inspect outline 60px above its element after the keyboard. `viewport.ts` now reads where the window's corner is from a fixed probe at it (`layoutOrigin`), the bar is placed from that corner, and the overlays layer is moved by the difference, so neither convention is assumed. No Safari runs on the server: `npm run motion:check` fakes Safari's way in Chromium (boxes and point lookups moved by the visible area's offset). Ronny's second recording that day showed the bar staying on screen through a pinch on the iPhone. **On touch the bar is away while the view moves.** Safari scales the page, bar included, every frame of a pinch and reports it late, so a bar that follows is a frame or two behind: it grew and slid with the page under the fingers. Easing the correction only turns that into a drift, because the wrong movement is Safari's. A frame-by-frame review of Ronny's third recording (every second frame, by a subagent holding it to `emil:review-animations` and `emil:improve-animations`) found the fade fine and the timing wrong: the bar hid two or three frames late, came back twice while Safari was still moving the page, jumped while fading, and waited 270–370ms after the page was still. So, in `Panel.tsx`'s placement effect: the bar goes the moment a pinch is known (two fingers down, a finger moving while zoomed, or Safari's `gesturestart`; a change of placement with no touch seen is the fallback), at once, with no fade (`data-moving`); while it is away its placement is not written, so nothing moves mid-exit; it returns only when every finger is up, the placement has been the same for `STILL_FRAMES` (6) frames in a row and the zoom is not below 1 (Safari's bounce at the end of a zoom-out), or `RETURN_CAP_MS` (1200ms) after the last finger lifts; and it returns in place, one frame after being placed, on its own 160ms opacity fade. A touch that starts on the bar never hides it. Not confirmed on the phone: whether Safari updates `visualViewport` during its bounce. With a mouse or trackpad Chromium reports every frame and the bar follows without stepping out. Agentation's settings popover is not moved (see #257).
- **Overlays under pinch zoom:** the inspect card and the name chip are placed inside what is on screen and scaled by 1/zoom (`Overlays.tsx`, from the same `visibleArea`), so they keep their size on screen. The outline stays on the element, and its line is scaled by 1/zoom (`--k` on `.overlays`). The line is a `box-shadow` spread, not an `outline`: Chromium never draws an outline thinner than one layout px, which is three screen px at 3× zoom. The scope outlines are dashed, so they stay outlines and stop at that limit.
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
| ↑ ↓ | While Inspect or Annotate is on: ↑ moves the outline out to the parent, ↓ back in. The page no longer scrolls by these keys then; the trackpad still scrolls it. Also on the phone with a keyboard connected, for the element tapped with Inspect on. |
| Shift-drag | Fine scrubbing (8×) |
| Hold S + click | Scope the next take to the picked element; clicking the page background clears it. Only active while Agentation's mode is off. |

**Behavior**
- **Shield:** frozen or scrubbing pages ignore hover and clicks, unless ⇧I or Agentation's mode is on.
- **Picking:** the smallest visible thing under the pointer (`picker.ts`). First what is on top at the point: the browser's own hit, or an element with clicks switched off that paints over it (`pointer-events: none` or `inert`: a leaving notice, a closing menu, an icon laid over a field). An element with clicks off counts only if it draws something of its own (content, text, a background, a border or a shadow): a bare wrapper is a way through to what is under it, and one covered by another clicks-off element is left out. Then, inside that, the smallest visible element whose box contains the point, so pointing inside an icon's unfilled shape picks the shape; text that wraps is judged by its line boxes, not their outline. Never anything invisible (not displayed, hidden, or fully transparent itself or through an ancestor), never something covered, and never the bar or Agentation's interface: pointing at those outlines nothing. It looks into the page's open shadow roots. A near miss picks a thin or tiny shape: when the pick is not itself small, an element under 16px on a side within 4px of the pointer (12px for a finger) wins, provided the rule picks it somewhere on its own box (asked at the point nearest the pointer, then at its near edge and its middle: the browser's hit test leaves out a box's far edge, and a hairline between two pixels is hit only on its near edge), so a near miss never reaches anything invisible or covered, and a big neighbour never gains by it. The three numbers are `FORGIVENESS` and `SMALL_SIDE` in `picker.ts`. ↑ steps out: each press moves the outline (and the chip or the card) to the parent, stopping at the last element below the page body, and ↓ goes back in as far as the first pick; a click after stepping out annotates the element stepped to, so the whole icon can be picked when its parts cover it. The step is a number of levels above the picker's pick (`Engine.pick`, `stepPick`) and resets when the pointer moves to another element. On the phone there is no touch gesture for it, but with a keyboard connected (Ronny, Nov 10, 2026) ↑ and ↓ step the outline of the element tapped with Inspect on; a tap while only annotating shows no outline, so it never carries a step. The browser can't hit-test an element with clicks off, so whether one paints over the hit is read from the stacking rules (z-index, positioned over in-flow content, then document order).
- **Inspect:** hover outlines the picked element and shows a card with its state at this frame. On touch, a tap locks onto the element (first tap inspects, second clicks; while annotating, taps go through). Starting a take turns inspect off; it toggles on the timeline too. The outline is placed directly (not via React) and re-placed after the page's rAF callbacks (`clock.onAfterFrame`), so it tracks JS-driven motion without a frame of lag.
  - While frozen, clicks reach the page.
  - While scrubbing, clicks are blocked, because the app's state is at the end of the take.
- **Annotate:** there is one outline, drawn by our overlay on the element the picker gives, and a small name chip by the pointer naming what a click will pick. It follows a moving element every frame, like Inspect's. A click saves the annotation on that element: its name, React components, source and marker are that element's, and so is our capture. With Inspect on too there is still one outline, and the state card takes the chip's place. Nothing is outlined while the note box is open.
  - How: Agentation 3.1.2 finds a plain click's target with `document.elementFromPoint` (its `deepElementFromPoint`). Our click listener is on `window`, so it runs before Agentation's on `document`; for the length of that one click it answers that call, at the click point, with the picker's element (`agentation.ts`, `answerLookupForThisClick`). The lookup is put back when the click has finished travelling: by a listener at the end of its path and by a timer, because Agentation stops the click at the document when "block interactions" is on. A microtask would run before Agentation's listener.
  - Agentation's own hover outline and label are hidden by a rule in its shadow root that matches their class names (`__hoverHighlight_`, `__hoverTooltip_`).
  - ⌘/Ctrl-click multi-select and drag-area select are Agentation's own: while ⌘ or Ctrl is held its outline shows and ours steps aside, and its lookup is left alone. Their capture is made when the note is saved.
  - Agentation is pinned at 3.1.2, and none of its code is copied here. Its original sources are in `node_modules/agentation/dist/index.mjs.map` (`src/utils/hit-testing.ts`, `src/components/page-toolbar-css/index.tsx`). The checks in `npm run motion:check` are what catch a change in these internals.

**Video takes:** the DOM recorder runs underneath, so markers, export ("(video take)" in the header), pins and inspect work as usual. The video plays in a click-through layer (z 99989, below the shield and Agentation) seeked with the playhead. The page underneath is the DOM replay at the same moment, so annotating and inspecting hit the real elements.

## Known limits

- `Date.now` lags real time after slow-motion until reload, and `new Date()` isn't virtualized.
- JS motion shows only its current value (labelled `(JS)`), and its trigger timing is approximate.
- A held end value (see Held end values) stays until the next transition on that element and property: a later change to the property made with no transition is not seen in a take.
- Replay doesn't cover the page's own shadow roots, scroll position, canvas, or values set by code without an input event. CSS loop animations resume from their recorded time.
- In a page-load take, the first few hundred ms run at 1× (before the engine boots), and dropped frames before boot aren't measured (LoAF is).
- Scoping an element that later unmounts empties the scope.
- **Picking:** a click-through layer that covers the page and draws something (a texture, a vignette with `pointer-events: none`) is on top everywhere, so it is what gets picked. Whether a clicks-off element paints over the browser's hit is a reading of the stacking rules, not the browser's answer: unusual stacking (the top layer, `mix-blend-mode`, a negative z-index behind its own parent) can be read wrong. Elements with clicks off inside the page's own shadow roots are not found. After ↑ onto an element that has its own shadow root, Agentation annotates what is inside it at the point.
- **Video takes:** Chromium desktop only (no `getDisplayMedia` on iOS). The video can trail the DOM timeline by a frame or two of capture latency (about 50ms measured in headless; less on a real GPU). Chrome's "sharing this tab" bar may resize the viewport as the take starts. Our own bar shows in the video.
- **Check flakes:** "recorded triggers: click on Feedback → data-stage change → morph" fails about once in ten runs (a hover event gets in first; seen in the original repo, and three times in about 30 runs on Nov 10, 2026). "page-load take starts at first paint" can fail on the first run after an edit to the inspector's sources, while the dev server recompiles: run it again.
