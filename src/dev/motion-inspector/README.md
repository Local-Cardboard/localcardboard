# Motion inspector

A dev-only tool for reviewing a prototype's animation: slow it down, freeze it, record and scrub an interaction on the real page, inspect elements mid-move, annotate through [Agentation](https://www.npmjs.com/package/agentation), and copy (⇧C) the animation state as text for Claude.
How Ronny uses it: `docs/agents/design.md` § Designing a component.

## Where it came from

Built on Nov 9, 2026 in `~/agentation-motion`, a private Vite test repo on the server (session "Agentation Animation Test Page Setup"), modelled on Lapse's inspector.
Brought here the same day ("Motion inspector on the design pages", #240).
**Changes happen here from now on** (Ronny, Nov 9).
Its test page and browser checks came over on Nov 9 too (#241), so a change is checked here: `npm run motion:check`.
`~/agentation-motion` stays as the reference copy.
Its `notes/` and the memory folder `~/.claude/projects/-home-lcb-claude-agentation-motion/memory/` hold the verified Agentation internals and browser gotchas.

Keep it private: Agentation is PolyForm Shield 1.0.0 (fine as internal dev tooling, never redistributed), and Lapse is a paid course tool.
This repo is private.

## Wiring in this repo

- **Development only.** `src/instrumentation-client.ts` (Next runs it before the app's code) loads the clock with `require()` inside `process.env.NODE_ENV === "development"`, and the root layout loads the bar the same way, so production builds drop both.
  Check a build with `grep -rl agentation .next/static`: nothing.
- **Which pages:** `/prototypes/*`, `/preview`, the test page `/motion-test`, or any page opened with `?motion` (`wants.ts`).
  Elsewhere the clock is never patched.
- **Order:** `install.ts` runs before the app: it hands Agentation the real timers, then creates the engine, which patches the clock.
  The app and any animation library get the virtual clock; Agentation's toolbar keeps real time.
- **Two copies of every module.** Next bundles `src/instrumentation-client.ts` apart from the app, so a module loaded from both exists twice.
  The engine and the real timers are shared through `window`, which is why that works.
  Agentation saves the timers it finds when its module loads, and its module loads with the bar, after the clock is patched; so `install.ts` puts the real ones where Agentation looks first (`window.__agentation_freeze`).
- **Mounting:** the root layout renders `boot.tsx`'s `MotionInspectorBar` in the app's own React tree.
  It shows nothing on the server or on a page whose clock wasn't patched, and loads `inspector.tsx` (the bar and `<Agentation>`) in the browser only.
  A React root of its own, started from `instrumentation-client.ts`, stopped Next from hydrating the page most of the time: every button on the page was dead.
- **⇧L:** the root layout puts `early.ts`'s script in `<head>` in development; it does nothing unless a page-load take was asked for.
  The flag it reads (`motion-inspector:page-load-take`) carries the time ⇧L set it; a flag older than 10s, or with no time, is cleared and no take starts.
  ⇧L on a page the clock wasn't patched for (the bar stays after a router move to one) reloads nothing and sets no flag: the bar says so.
- **The address:** Ronny opens the design pages at the HTTPS tailnet address (`CLAUDE.local.md` § Network; `tailscale serve` forwards it to `127.0.0.1:3000`).
  Copy and video takes need a secure page.
  `next.config.ts` allows that host in `allowedDevOrigins`.
- **Moving between pages in the app (#274):** a router move leaves the engine and the bar in place.
  The saved captures (`store.ts`, `motion-inspector:captures:v1:<path>`) follow the path as Agentation reads it, on every call, so a note made after a move is stored under the page it was made on and found again on a reload there.
- **Next's dev badge is off** (`devIndicators: false` in `next.config.ts`): on a phone it sat on top of the bar and took its taps.
  Errors still show.
- **Lint:** two React hooks rules are off for this folder (`eslint.config.mjs` says why).
  `!` marks were added for our `noUncheckedIndexedAccess`.
  Until M11 nothing else differed from the original apart from the start-up files; M11 (#246, from Nov 10, 2026) changes the inspector itself here, and `density.ts` and `picker.ts` exist only here.
- **Tests:** the unit tests are in `test/dev/motion-inspector/` (part of `npm test`).
  `npm run motion:check:webkit` runs two scripts in real WebKit: the pinch-zoom placement at a real pinch scale (`motion-inspector-webkit-check.py`, a view with no touch device), then the touch behaviour as an iPhone with no zoom (`motion-inspector-webkit-touch-check.mjs`: the slim bar, the bar away under two fingers and eased back, a pick-tap that leaves the search field alone, Agentation's toolbar never showing).
  Run it after a change to placement, the overlays or touch handling.
  `npm run motion:check` (`src/tools/motion-inspector-check.mjs`, usage at its top) is in named sections, one file each in `src/tools/motion-checks/sections/`, each run from a fresh load of the test page: `MOTION_CHECK_ONLY=touch,zoom` runs just those, in seconds, while working on one part; run the whole thing once before committing.
  It runs the browser checks in headless Chromium against the test page: which pages get the inspector, then speed, freeze, annotations, copy, record and scrub, true distances, text sizes and weights, held hovers, picking, scope, page-load takes, moving between pages, the touch bar at 375px, video takes, the Playwright adapter and pinch zoom (the page scale set through the browser's debug protocol, `Emulation.setPageScaleFactor`; the mouse wheel then pans).
  Every check runs twice, side by side: at screen density 1 and at a real density of 2 (see Density).
  Run it after any change here; it is no part of `npm test` or CI.
  A full run prints how long it took (about 13 minutes one density at a time, Nov 11, 2026), and fails if the code under `src/` changed while it ran.
  `MOTION_CHECK_REPEAT=20` prints how often each check failed, for one that fails now and then; `MOTION_CHECK_SERIAL=1` runs one density at a time, for a busy machine.
  `npm run motion:copy -- /preview click:input type:bolt` (`src/tools/motion-inspector-copy.mjs`, usage at its top) records a scripted take on any page with the inspector and prints its copy: the checks cover the test page only, so read a real component's copy before handing a change to the copy over to Ronny.
- **The test page:** `/motion-test` (`test-page/`, development only): eight kinds of motion and a page-load intro; its hover section also has a button that lifts on keyboard focus, a radio group (`RadioChoice.tsx`, for the exit checks), and a last section holds things that are hard to pick (a thin-stroke icon, two tiny dots, a fading notice with clicks off, a covered element, three invisible ones), each marked `data-pick`.
  Its class names and data attributes are the check's selectors.
- **After changing the engine,** reload the page: the engine lives on `window`, so hot reload keeps the old one.

## Not brought over yet

- **The MCP bridge** (Claude driving Ronny's open tab): in the original it ran over Vite's websocket.
  A Next route handler plus a page connection would replace it; `commands.ts` already holds the command set.
  Copy `rpc-client.ts`, `vite-plugin.ts` (`pickPage`) and `scripts/motion-mcp.mjs` from the original as the starting point, and its eight checks from the end of the original's `scripts/smoke.mjs`.

## Architecture

One shared engine; the panel, shortcuts and Agentation bridge are thin clients.

### Clock and speed

| File | Role |
|---|---|
| `clock.ts` | `VirtualClock`. Virtual `performance.now`/`Date.now`/timers/rAF at a speed, or frozen. `stepFrozen(ms)` steps a frozen page one frame. |
| `realtime.ts`, `patches.ts` | Real-time functions; global patches; `Animation.startTime`/`document.timeline` in virtual time (for Motion); `Element.animate` hook. |
| `engine.ts` | `Engine` / `getSharedEngine()`. Speed, freeze, detail, filter, mode (idle/recording/replay), inspect, scope, recording/replay control, page-load takes, performance, captures, export, clipboard. |
| `registry.ts` | Every animation seen (kept 5s after finish, and until its element has been off the page for 5s, finished or not), plus JS-motion detection from inline style changes. |
| `pick-watch.ts` | When a pick could answer differently (#275): a DOM mutation, a scroll or resize, a running or stepped animation that moves, resizes or fades its target near the pointer (any animation that is not transform, opacity or colour only counts every frame), and a refresh every 500ms. `Overlays` picks only then. |

The virtual timers follow the browser's rules (#272):
a timer's callback gets `window` as `this`;
a delay is a 32-bit integer, so `Infinity`, `NaN`, 2³¹ms and a negative one fire at once (and 2³²+300 waits 300);
a timer added while a frozen page is stepped waits for the next step (a callback that sets itself again with `setTimeout(fn, 0)` runs once per step, not forever);
and `Date.now` called while frozen adds 1ms per call to stay unique; on unfreeze it goes on from the last value it gave, at the clock's pace, so it neither stands still nor gives a value out twice (it stays that many ms ahead).

An animation runs in the browser at the page's rate × our speed, and the page sees only its own rate (#271).
`playbackRate = 2` and `updatePlaybackRate(2)` on a page animation keep 2 as its base (`baseRate`) and give the browser 2 × speed; reading `playbackRate` gives 2 back, at any speed, and `reverse()` shows as -2.
An animation the page pauses or plays while frozen leaves the list the freeze keeps, so unfreezing doesn't restart what the page stopped.
Inspector code that needs the browser's rate (`registry.ts`, `capture.ts`, and the checks) reads it through `rawPlaybackRate`, since `anim.playbackRate` is the page's.
Replay's ghost animations and the inspector's own UI animations are left alone.

### Recording and replay

| File | Role |
|---|---|
| `recorder.ts` | A take: DOM ops with old/new values, form values, every animation's keyframes/timing and a time map (segments), frames (virtual and real), hover/focus, triggers slice, scope. Page-load ingestion and rebase to first paint. Helpers: `currentTimeAt`, `animActiveAt`, `markHolds`, `shownAt`, `markerTimes`, `jsMotionAt`, `scriptMotions` (script-driven motion measured from the recorded style changes). |
| `replay.ts` | Scrubbing on the real DOM. A freeze sheet (`transition/animation: none`), parked script animations (`effect = null`), undo/redo of ops to the playhead, and paused "ghost" WAAPI animations at their exact time, with held end values (below). Exit redoes ops to the end, flushes, removes the sheet, and resumes CSS animations where the take left them (see Leaving a take). |
| `ghosts.ts` | Marks ghost animations so everything else ignores them. |
| `early.ts` | ⇧L: a dev-only inline `<head>` script (injected by `src/app/layout.tsx`) that records DOM and CSS animations from document_start when the sessionStorage flag `motion-inspector:page-load-take` is set. |
| `density.ts` | True distances for CSS transitions on `transform` (see Density): measures the page's factor with a hidden probe transition, and divides the lengths in a transform list by it. |
| `fonts.ts` | True ends of a CSS transition on `font-size`, `font-weight` or `font-variation-settings` (see Font properties): seeks the transition and reads the computed style. |

#### Leaving a take

Removing the freeze sheet restarts every CSS animation from 0, so leaving a take (discard, or ⇧R for a new one) used to replay the intro of anything that had finished before the take began (the test page's sections dropped to opacity 0 and rose again for about 450ms, and the next take listed them).
`Replay.enter` now notes the page's finished CSS animations before the sheet goes on, and `exit` finishes each again.
A finished animation without a forward fill is no longer in `getAnimations()`, so those are found as a rendered element (or its `::before`/`::after`) whose computed `animation-name` has no unfinished animation.
Elements inside the page's own shadow roots are not scanned (replay doesn't cover them either).
An element with no box when the take began (`display: none`) is not noted: it starts its animation when it appears, as it would have live.
A CSS animation the page had paused (`pause()`) is paused again at its recorded time: the one the sheet's removal creates would otherwise run.
One paused by `animation-play-state` is left to its style, since a `pause()` of ours would hold it after the style lets go.

A radio checked in a take records the group's other radio going from checked to unchecked as well (`recorder.ts` `radioGroup`), so scrubbing back checks the one the browser had unchecked.

#### Density

Chromium reports the keyframes of a CSS transition on `transform` in device pixels: every length in the list is multiplied by the screen density × the browser's zoom × the element's CSS zoom.
On a Retina screen a `translateY(-4px)` reads as `translateY(-8px)`, so a take moved twice as far as the page and the copy stated the doubled distance.
The page itself is right, and so are percentages, scale factors, every other property, CSS animations and script animations (measured in Chromium 156; the table is in #247).
`density.ts` divides the lengths back wherever a transition's keyframes are read: when the recorder notes an animation (the ghosts are built from the corrected keyframes) and when a live frame is described.
The factor is measured when a take starts and when the density changes.

#### Font properties

Chromium reports a CSS transition on `font-size`, `font-weight` or `font-variation-settings` as the same value at both ends (`0px → 0px`, `400 → 400`, `normal → normal`), at any density and with no inspector on the page (measured in Chromium 156).
Left alone, a take's ghost made the text 0px tall, or never changed its weight, and the copy printed the same value twice.
`trueFontKeyframes` (`fonts.ts`) reads the real ends: it seeks the transition to its start (0, or its delay when that is negative: such a transition is already partway at 0) and to its end, reads the element's computed style, and puts `currentTime` back in the same task, so no frame is drawn and the page gets no `transitionend` or `transitioncancel` from it.
The values are rounded to two decimals (`16.0001px` → `16px`; an axis tag's digits stay) and read once per transition.
A blank answer leaves the reported keyframes as they were.
Measured with a delayed transition noted before, during and after its delay: one `transitionrun`, `transitionstart` and `transitionend` each.
The recorder uses it when it notes an animation and `describe.ts` when it describes a live one; CSS animations, script animations and ghosts come back as they are.
Line-height, padding in `em`, letter-spacing, word-spacing and margin in `rem` already read right and are left alone.

#### Held end values

In a take, a finished CSS transition keeps showing its end value until the next transition on the same element and property starts, the element leaves the page, or the take ends (`recorder.ts`: `markHolds`, `shownAt`).
Replay redoes the recorded page changes, but it can't put the pointer or the keyboard focus back on an element, so without the hold a hovered, pressed or focused look fell back to rest the moment its transition ended.
Where a recorded page change already gives the end value, the hold shows the same value.
A held value is not listed as running: the copy and the inspect card follow the rule for finished animations (shown "@ done" for a second, then dropped).

#### A take lists only what the page did (#270)

- **An animation the page plays again is a second motion.**
  One the page restarts after it finished or was cancelled (`cancel()`, later `play()`) gets a new record on the first frame it runs again (`frame`, `recorder.ts`); before, only its first run was in the take.
  The first run's record ends at the restart (`endedAt`), so an end it held (`fill: forwards`) lets go there as it did on the page; the Sequence still prints that run to its finish.
  A run backwards (`reverse()` on a finished animation) ends the first record too but gets none of its own: its keyframes would print forwards.
- **An animation on an element that was never in the page is left out.**
  Motion runs a feature test (`canGroupTransform`) on a `<div>` it never adds, and every page-load take listed it as `div: opacity current → 0`.
  `noteAnimation` (`recorder.ts`) looks at `isConnected` once, when it first sees the animation; an element removed later in the take still counts.
  One the early script saw (⇧L) was in the page when it saw it, and is taken whatever has happened to it since.
  An element animated before it is added (`el.animate()`, then `append`) is noted from the first frame it is in the page, up to a frame late; one added and removed again within a frame is not listed.
- **A freeze is not a dropped-frame cluster.**
  The recorder keeps no frames while the page is frozen, so the frame before and the frame after are a freeze apart.
  `frame()` notes each stretch of real time the page was frozen (`Take.frozenSpans`, kept by `FrozenSpans` in `perf.ts`: from the first frame that saw it frozen to the first after it, or to the stop).
  A step of a frozen page (→) pushes a frame, which ends one span and starts the next, so stepping is frozen time too and each stepped frame stays near its step.
  `droppedClusters` and `realToRecording` take those spans out of real time first: no cluster in them, a cluster ends at a freeze (jank on either side is two incidents), and every real moment inside a span maps to the last frame kept before it began, so each step of a frozen page keeps its own time.
- **The Performance header names every speed.**
  `Take.speeds` holds each speed a frame was recorded at, in the order first used; the header reads `recorded at 1× and 0.1×` (`1×, 0.1× and 2×` for three).
  A speed that lasted less than a frame isn't counted, and neither is one set while frozen and only stepped at (a step moves the clock by a fixed frame, at no speed).

To see the density bug, the density has to be real.
Playwright's `deviceScaleFactor` context option does not show it: launch with `chromium.launch({ args: ["--force-device-scale-factor=2"] })` and `browser.newContext({ viewport: null })`, start a transition on `transform` with a pixel distance, and read `animation.effect.getKeyframes()`.
`npm run motion:check` does this for its density-2 run.
⌘+ browser zoom can't be set in headless Chromium and is not checked; CSS zoom multiplies the same way and is.

### Frames and export

| File | Role |
|---|---|
| `capture.ts` | Builds a `FrameSnapshot`: live (`captureFrame`) or recorded (`captureRecordedFrame`). Relations (self/ancestor/child/under-point/page), ambient split, superseded drop, triggers. |
| `describe.ts` | Animation → `AnimInfo`. The Chromium easing quirk; eased progress; overrides for ghosts. |
| `triggers.ts` | Rolling input + DOM-change log (`TriggerLog`). `startLinker` links an animation to the change and the input just before it, with an evidence grade (handler / next frame / async), for the Sequence and the Triggers section alike; hovers the page made under a still pointer don't count. `findTriggers` builds a live frame's Triggers section from it. |
| `perf.ts` | LoAF/long-task, refresh Hz, dropped-frame clusters, per-property cost (composite/paint/layout). |
| `format.ts` | Lapse-format markdown: header, annotations, interaction, Performance, a take's Sequence or a live frame's Triggers, element sections, ambient filter text, brief mode; inspect-card lines. |
| `types.ts`, `easing.ts`, `dom.ts`, `store.ts` | Snapshot types; CSS easing evaluator; element naming/selectors/tool-UI detection; annotation capture storage (localStorage). |
| `names.ts` | What the copy calls an element (see Names), with no DOM: `dom.ts` reads an element's parts, the formatter labels them. |
| `rule.ts` | The stylesheet rule behind a CSS transition or animation (see The stylesheet rule): walks the page's stylesheets and ranks the rules that apply by the cascade. |
| `sequence.ts` | A take → the Sequence (see The Sequence): ordered groups of motions under what set them off. Reads the page only to name elements; the copy prints it from Moderate up. |

#### Names

An element's label is its tag and its `#id` or first class, then its name in quotes: `span.badge "5"`, `div.menu "Account menu"`.
The name is its `aria-label`, else its visible text, cut at 40 characters; a container of buttons gets none.
A CSS-module class prints as its local name (`search-bar-module__BvPSCq__line` → `line`), so the label can be found in the stylesheet, and a number is never the whole name.
Within one copy no two elements share a label: before printing, `format.ts` gives every element of a shared label its next class, then its position among its siblings (`div.card:nth-child(2)`), and numbers any still alike (`distinctLabeller`).
Elements that end up numbered keep the plain label: a class or position that told none of them apart is taken off again, and the numbers follow the order the page made them (`span.words "Search cards" (1)`, then `(2)`: the search bar's placeholder is a new element each time it comes back).
Only what the copy prints counts: an ambient element left in the summary adds nothing.
What tells an element apart stays with it across the annotations and the frame, while the text in quotes is each moment's own (a badge reads "5" in a note and "6" in the frame).
An element in a capture saved before the page was reloaded is taken for the one in the frame when its tag, id, classes and position match.
A stable hook (a data attribute, id or role) stays in the selector, printed after the label unless the label shows it: `div.menu "Account menu" — [data-account-menu]`.
The inspect card, the name chip and the interaction state show the label alone.
Captures saved before Nov 10, 2026 print their old label.
A live frame's Triggers section still words its input with the old short name (`click on "Account"`) and names what changed by its `aria-label` or hook, else by tag, class and text (`span.badge "5"`), without the copy's telling-apart; a take's Sequence names its inputs' elements by their labels.
A CSS module's `@keyframes` name prints by its local name everywhere: the Sequence, the element sections, annotation blocks, the configured `Animations:` line and the inspect card.

#### The Sequence

`buildSequence(take, { range })` turns a take into what moved, in order, under what set it off (`types.ts`: `SequenceGroup`, `SequenceMotion`).
A group is an input (its kind, and a key press's key), with the element it was on and the evidence grade of its first motion, or no input; motions with no input between the same two inputs share a group, so groups stay in time order.
Each motion is linked to its input by the same rule as the Triggers section (`triggers.ts`, `startLinker`: the change on the element or an ancestor just before it started, then the input before that, without the hovers a still pointer made).
A motion carries its element's label parts (the formatter names it through `distinctLabeller`), each property's from and to as the recorder holds them (already density-corrected), start and end in take time (start after its delay, both stretched by the page's own playback rate), duration, easing (`describe.ts`, `motionEasing`), delay, whether it is still running at the end of the range, and `mounted` when the change that set it off added it to the page.
One canceled before its end (a hover left half-way) ends where it stopped and is marked `interrupted`; one canceled during its delay never moved and is left out.
Within a group, motions are in the order they start moving.
A motion also carries the stylesheet rule that set it (`rule`, from `AnimRecord.rule`) and a CSS animation its @keyframes name (`animation`).
An element's animations that start together with the same timing and rule are one motion (opacity and transform of one change), unless they move the same property: Motion starts a fade, cancels it about 10ms in and starts it again, and the restart is a motion of its own, so the cancelled try reads `interrupted` beside it instead of one line listing each property twice.
Evenly spaced siblings with the same motion are one entry with `stagger: { count, spacing }`, spacing the mean gap between their starts; a gap counts as even within `START_SLACK_MS` of the first and between half and twice it, so a sibling with the same motion long after the rest stays apart, and siblings that start at once (under 8ms apart, `AT_ONCE_MS`) are a run of their own, never the tail of a stagger (the slack alone is as wide as a 40ms stagger's gap, which made the page-load check read `9 × section.section, 21ms apart` once in five runs).
Looping animations stay out, in the ambient summary.
A trim range keeps the motions moving inside it, so one that started before the in-point and is still moving there is listed.
A click, key press or focus and every CSS motion are named as they were when they happened (the log and the recorder read the label's parts then: a button that read "Show" when clicked prints "Show" after it has become "Hide"); a hover, a pointer leaving and a script-driven motion are named from the page at the playhead, since reading a name on every hover is too slow.
While a take records, the trigger log keeps every input from its start (`keepFrom`; otherwise it keeps 30 seconds), so a two-minute take's first clicks still own their motions.
In a scoped take a style change notes whether its element was inside the scope as it happened, so a script-driven child mounted later in the take is listed wherever the playhead rests.
Measured siblings make a stagger only when their spans match too, not just their ends.
The trim range keeps every motion that is moving anywhere inside it, one that started before the in-point included (Ronny, Nov 10, 2026).
One press is one input: when a press already owns a group (a field that reacts as the pointer goes down), what the click's release starts later joins that group, and the line reads `press input.input …`; a click whose press started nothing reads `click …`.
A repeating animation says how many times it runs (`deckIn 400ms ×2`), so its span adds up.

**Script-driven motion** (#265) has no animation to read, so the Sequence measures it from the recorded frames (`recorder.ts`, `scriptMotions`) and marks it `measured`.
A style property a script writes counts as JS motion when it changes in at least 3 frames with 150ms (`JS_GAP_MS`) or less between them; only the `style` attribute as each recorded moment left it counts, because Motion writes a value in several steps within one frame (each corner of a `border-radius`), and a property whose value never differs from frame to frame gives no motion.
Its from is the first value it was written in the take and its to the last, start and end are its first and last change, and its duration the span between.
A property that rests longer than 150ms and moves again is two motions, each linked to its own input by `startLinker` like any other.
A value that ends where it began (a hop, a shake) still moved: the value furthest from the first, by its numbers, goes between them as a path (`translateY(0px) → translateY(-9px) → translateY(0px)`).
Properties of one element that start within `START_SLACK_MS` and end within it are one motion (Motion's layout morph moves `transform` and corrects `border-radius` with it).
Like any motion it is `still running` when it moves past the range's end, and also when its last change is under 150ms from the take's end, since the take can't show whether it stopped.
Values are as the script wrote them, not computed: the rAF box's first value is a frame in (`translateX(5.53px)`), and one written as a `matrix()` prints through `valueText`.
Frames come in real time and the Sequence is in take time, so a measured start or end is good to one frame of take time: 17ms at 1×, 4ms at 0.25×.

#### The Sequence in the copy

From Moderate up, a take's copy prints its Sequence where a live frame prints its Triggers section, so the same fact isn't said twice.
The engine builds it when the copy is made (`buildExport`), bounded by the trim handles; a recorded frame no longer works out the moment's triggers.
Each input line carries its take time and evidence grade, and each motion line its span in take time, the element by the label the rest of the copy gives it (`distinctLabeller` takes the Sequence's elements too), each property's from and to through `valueText`, then duration and easing, a delay, `interrupted` and `still running` in brackets, and the rule as everywhere else; a measured motion has no easing to read and says `measured` instead:

```
## Sequence (evidence-graded, not causation claims)

- 211ms click button.undo "Undo" (handler)
  - 211–331ms div.notice: opacity 1 → 0 (120ms ease-out) — set by .notice in search-bar.module.css
  - 211–561ms 6 × li.row, 30ms apart: opacity 0 → 1 (200ms ease-out)
  - 261–461ms button.line, mounted: opacity 0 → 1; transform translateY(-4px) → none (200ms cubic-bezier(0.2, 0, 0, 1), delay 50ms, still running)
- 3000ms no input in the 1.5s before (timer, network or another animation)
  - 3000–3120ms span.badge "5": transform scale(0.6) → none (pop 180ms ease-out, interrupted)
```

The test page's Feedback click lists Motion's morph of the box beside its fades: `46–499ms div.feedback: border-radius 11.76% / 29.63% → 12px; transform scale(0.34, 0.31) → none (453ms, measured)`; its rAF box reads `162–1145ms div.raf-box: transform translateX(5.53px) → translateX(200px) (984ms, measured)` (Nov 10, 2026).

A stagger prints the label its siblings share, without their text, and how far apart they start, or `together` (the test page's page-load intro reads `5 × section.section, 44ms apart`, then `4 × section.section, together`: its stylesheet starts sections 1–4 40ms apart and 5–9 with the fifth, and each start can be a frame off).
Dragged trim handles show in the heading (`## Sequence, trimmed to 400–1200ms`); a range where nothing moved says `- nothing moved`.
Brief prints no Sequence.
A live or frozen frame with no take prints as before, with its Triggers section and no Sequence.
A CSS module's @keyframes name prints by its local name (`deckIn`, not `search-bar-module__BvPSCq__deckIn`), in the Sequence and the element sections, and so does the `@keyframes` rule text at Detailed.
The copy states facts only: no verdicts.
A Moderate copy of the test page's Feedback click, playhead at 350ms, was 494 tokens with the Triggers section and 511 with the Sequence, and is 549 at the end of slice 3 (+11%: the header's page line and the measured `div.feedback` morph came after), Nov 10, 2026.
No test holds the size.

#### Values

A computed value the copy and the inspect card print (an element's current value, the `(JS)` lines) goes through `valueText` in `format.ts`: a `matrix()` that is a plain 2D move, scale and turn prints as `translate`, `rotate` and `scale`, in the order CSS applies them, with rounded numbers (`matrix(1, 0, 0, 1, 0, -6.29)` → `translateY(-6.29px)`), and the identity prints `none`.
A flip with no turn keeps its sign (`scaleX(-1)`), both axes flipped read as `rotate(180deg)`, a scale to nothing prints `scale(0)`, and an entry under 1e-6 (the browser's noise, `1.22465e-16`) is no turn.
A skew and any `matrix3d()` print as they are, rounded.
Keyframe ranges (`[none → translateY(-2px)]`, paths, granular keyframes) print as authored, after the density correction.
`valueText` is pure, and the Sequence prints its from and to through it too, measured values included.

#### The stylesheet rule

Each CSS transition or animation in the copy names the rule that sets it, as a suffix on the element's motion line from Moderate up: `Transitions: transform 150ms ease-out — set by .card`, or `— set by .line:hover in search-bar.module.css` for a CSS module.
The file comes from the class name (`search-bar-module__BvPSCq__line`), so only a CSS module has one; a global rule prints its selector alone.
The selector is the part of the rule's selector list that matched, with CSS-module classes by their local names, so it can be searched for in the file.
The rule is the one that wins the cascade (importance, layer, specificity, order) among the rules that apply to the element at that moment and declare the motion's property or keyframes, duration or easing: a hover rule that only shortens the duration is the one named while hovered, and a rule that only sets a delay (a stagger) never is.
Rules inside `@media`, `@supports`, `@layer`, `@import` and `@container` count, and `@starting-style` doesn't.
It is read once, when the registry first sees the animation (`SeenAnimation.rule`, at `transitionrun` or `animationstart`): live frames take it from there, and the recorder copies it when it notes the animation (`AnimRecord.rule`), so replay's ghosts carry it, since replay can't put the hover back.
It is plain data on the animation (`AnimInfo.rule`).
A script animation, or one whose winning value is in the `style` attribute, names no rule.

### Panel, input and Agentation

| File | Role |
|---|---|
| `agentation.ts` | Agentation bridge: capture at the click, its pause/P routed to our freeze, every copy ours alone (see The copy and Agentation), `toggleAnnotate`. Keeps Agentation's own toolbar from ever showing: a rule in the page holds all of Agentation invisible until our hide rule is inside its shadow root, and its mounting is watched for (its button used to flash beside our bar on load). Answers Agentation's element lookup with the picker's element for the length of one click (see Annotate). Hides Agentation's own toolbar, hover outline and hover label, and exposes its controls (count, markers, clear all, settings) to our bar. Blocks page clicks while scrubbing with inspect on. |
| `picker.ts` | The one picking rule (see Picking): a point in, an element out. Used by Inspect, hold-S scope picking and the capture at an annotating click. |
| `shortcuts.ts` | All keyboard shortcuts, plus hold-S scope picking. |
| `panel/Panel.tsx`, `panel/styles.ts`, `panel/Overlays.tsx`, `panel/mount.tsx` | The one centered bar in a shadow root. Overlays: the one outline for Inspect and Annotate, Inspect's card, Annotate's name chip, scope outlines. The host carries `data-feedback-toolbar`, so Agentation ignores it. |
| `index.ts` | `useMotionInspector()`: the bar, shortcuts and Agentation props. |
| `wants.ts`, `install.ts`, `boot.tsx`, `inspector.tsx` | Start-up in this repo (see Wiring). |
| `panel/viewport.ts` | iOS 26 Safari toolbar lift, "typing in a field" detection (the bar hides while the keyboard is up on touch), and the visible area under pinch zoom with the bar's place in it. |

#### The copy and Agentation (#264)

The copy is ours alone: Agentation's markdown is no longer put in front of it, so each comment appears once.
⇧C, the bar's copy button and Agentation's own C (its toolbar open) all copy the same text; ⇧C is cancelled, so Agentation's C doesn't copy a second time.
The header's second line is the page (path, query and hash), the layout viewport in CSS pixels (`documentElement.clientWidth` × `clientHeight`) and `devicePixelRatio`: `Page: /motion-test · viewport 1200×900 · density 2×`.
That is what was on screen before any pinch: pinch zoom changes neither (iOS Safari's `innerWidth` follows the pinch, so it isn't read), while ⌘+ zoom shrinks the viewport and raises the density with it.
Each annotation is one block: its number in Agentation's order, the comment in quotes and its moment, the element, `React components` and `Source` as Agentation found them when the note was made (its `reactComponents` and `sourceFile`, handed to `onAnnotationAdd` and kept in the capture), then where it was and what was animating at that moment, the motion of the group it rides in included (`on ancestor …`).
The comment is read from Agentation's own store at copy time, so an edit shows.
An annotation with nothing animating prints the comment, the element, its React components and source only (in a take, with its moment), up to Moderate; Detailed adds where it was and its transition settings.
One made before the inspector was running has no capture and prints its comment.
The detail button (⇧D) is the one level control and changes every block: Agentation's Output Detail row is hidden in its settings, and a page left on its "compact" is moved to its default, "standard", when the bar starts, since below that Agentation looks for no React components.
Agentation finds no source file on the test page (Next 16, React 19), so `Source` prints only where it finds one.
A ⌘-click or drag-area note is on several elements while our capture holds one, so its block prints Agentation's own list (`- Elements: 2 elements: …`, or `Area selection`) and, when something was animating, `- Motion read from:` the one element the capture is of.
A note made on selected text quotes it on its own line, `- Selected text: "…"`, after the element, cut at 200 characters (Ronny, Nov 10, 2026: Agentation's block used to print it); it is read from Agentation's store at copy time, like the comment, so it prints for a note with no capture too.
A note made on the timeline on an element the live page has since replaced (the placeholder that was leaving) has no `React components` line: Agentation finds none on an element React has let go of (seen in Ronny's copies, Nov 10, 2026).

### Video takes and remote commands

| File | Role |
|---|---|
| `video.ts` | `VideoCapture`: `getDisplayMedia` (preferCurrentTab) + `MediaRecorder` (MP4 if supported, else WebM). `realStart` = the recorder's start event. |
| `perf.ts` `recordingToReal` | Take time → real time (inverse of `realToRecording`), so slow-motion takes map onto the real-time video. |
| `playwright.ts` | The Playwright adapter: `motionInspector(page)` drives the engine from a script (usage at its top), for scripted takes, video takes included. |
| `commands.ts` | The one remote command set: `engine.command(name, args)`, used by the Playwright adapter → state, setSpeed, freeze, step, startRecording (with selector scope), stopRecording, seek, play, pause, trim, exitReplay, export, inspect, annotations, pageLoadTake, videoTake (always explains it needs a gesture). A command checks its arguments (`scope` selectors, `ms`) before it changes anything, so one that fails leaves the take and playback as they were. |

## Features and shortcuts (current)

### Combined bar
- Centered at the bottom by default; dragging from any button snaps it between bottom-center and top-center.
- **Idle:** record · freeze · speed (menu) · inspect | annotate (count badge).
  Detail · copy · ⋯ join them when there is something to copy: Annotate is on, this page has an annotation, or Agentation's settings are open (they hang off ⋯).
  The bar changes width with the morph below.
  Every shortcut works whether or not its button is showing (⇧C, ⇧D, ⇧V).
- **Recording:** a red stop button.
- **Timeline:** back (discard take) · play · track (markers, playhead, ms readout, trim handles, annotation pins) · inspect · annotate · detail · copy · ⋯.
  On phones (touch, ≤600px) it's two rows: the track full width on top, the controls spread below.
- **The desktop look** (the list on #257; Ronny left the picks to Claude on Nov 10, 2026).
  Changed: a button focused from the keyboard shows its tooltip; a toggle that is on brightens a step on hover; a button answers in the 2px strips around it (a `::before`, nothing drawn); a press scales to 0.97; the cursor is `grabbing` over the whole bar while it is dragged; a change made by a shortcut happens at once, with no morph and no fade (`data-instant` for 400ms after a key), while a click keeps both; reduced motion keeps the fades and drops only the movement.
  Left as designed: instant tooltips with no delay and the record ring opening on hover (both Lapse's), the 120ms hover fade's curve, 28px menu rows, the speed button widening with its value, and no drag hint at rest.
- **Menus from the keyboard:** with focus on the bar, ↓ and ↑ move through an open menu's rows (they don't step the outline then), and Escape, or choosing a speed, closes it and puts focus back on the button that opened it.
- **⋯ menu:** hide/show markers · clear N annotations · Agentation settings.
  Settings open as a popover pinned to our bar (right edges aligned, 8px gap).
  Only Agentation's settings panel is revealed, not its bar; the panel is `position: fixed` and reads `--mi-anchor-*` variables that Panel.tsx sets on the `agentation-toolbar` host.
  It closes on ⋯, a press outside, or Escape.
  If annotate mode was off, it's turned on for settings (they need it) and back off on close, and the annotate button doesn't show it as on.
- **Touch (`pointer: coarse`):** a 48px bar with 44px buttons and 44px menu rows.
  The idle bar is the same slim five.
  On narrow touch screens (≤440px) the expanded bar's detail button moves into ⋯ ("Detail · Moderate", tap to cycle), so the bar keeps 16px margins at 375px.
  Press and hold on the track for 300ms, then drag, to scrub 8× finer (the touch version of Shift-drag; the lane lightens and the readout says "· fine").
  Tooltips are mouse-only.
  Hover styles need `(hover: hover) and (pointer: fine)`.
- **Positioning:** the bar is anchored with CSS (`left: 50%`, `bottom`/`top: 16px + env(safe-area-inset-*)`).
  On top of that, `panel/viewport.ts` lifts it: iOS 26 Safari lays out fixed elements in an area that runs under its floating bottom toolbar, while `visualViewport` stops above it.
  A zero-size fixed probe at `bottom: 0` measures the gap.
  The lift follows the latest sample it can trust, down as well as up (sampled 150ms after scrolling or a touch goes quiet, ignoring `offsetTop`, zoom, typing and gaps over 160px), and resets on a width change.
  Until Nov 10, 2026 it only grew, so that the bar stayed still while the toolbar collapsed; but Safari sometimes lays the fixed layout out above the toolbar (gap 0), and on Ronny's iPhone a 93px lift kept from earlier left the bar mid-screen (`inner 715 · fixed 715 · sample 0 · lift 93` in his debug screenshot).
  Now the bar moves down, eased, when the gap goes.
  It's applied with the CSS `translate` property (eased 240ms), separate from the drag/settle `transform`, and to the settings anchor (`--mi-lift`).
  `?mi-debug=viewport` shows the numbers on screen, for checking on a real phone.
  On touch screens the bar fades out while a text field is focused (keyboard up), since Safari's URL pill takes that space.
  Dragging offsets it with `--dx/--dy`, and a FLIP settles it into the new slot.
- **Pinch zoom:** fixed elements are laid out against the whole window, and a pinch zoom shows a magnified piece of it, so a bar anchored at the bottom was off screen and three times its size at 3×.
  `panel/viewport.ts` reads the piece on screen from `visualViewport` (`visibleArea`) and works out how far to move the bar and how much to scale it (`barPlacement`); `Panel.tsx` sets that as `--vx`, `--vy` and `--vs` on the bar at every `visualViewport` resize and scroll.
  The bar is scaled by 1/zoom about its anchor point, so it keeps its 16px margin and its size on screen, in both slots, while zooming and panning.
  Its tooltips and menus are its children and come with it.
  Dragging is kept inside what is on screen, and the nearest slot is the nearer half of it.
  The timeline track and the drag threshold measure in the bar's own px (`barScale`), so scrubbing lands on the time drawn under the pointer.
  With no zoom the three values are 0, 0 and 1.
  The same on touch (Ronny, Nov 10, 2026: zoomed in on his phone, the bar was gone; the spec had left touch alone).
  There the anchor is read from the bar's own CSS (16px plus the safe area) and the layout's bottom from the fixed probe, and while zoomed the Safari toolbar lift is switched off (`--lift-on`), since the visible area already stops above the toolbar.
  **Safari measures differently.** Chromium gives an element's box and the pointer from the corner of the whole window; Safari (every iPhone browser) gives them from the corner of what is on screen whenever that is offset: pinched in and panned, or pushed up by the keyboard.
  Fixed elements are placed from the window's corner in both.
  On Ronny's iPhone (Nov 10, 2026) that put the bar below the screen when pinched in and the Inspect outline 60px above its element after the keyboard.
  `viewport.ts` now reads where the window's corner is from a fixed probe at it (`layoutOrigin`), the bar is placed from that corner, and the overlays layer is moved by the difference, so neither convention is assumed.
  This is WebKit's behaviour everywhere, in its shared code (WebKit bug 170981, open since 2017; `docs/research/webkit-linux-ports-vs-ios-safari.md`).
  Two checks cover it.
  `npm run motion:check:webkit` (`src/tools/motion-inspector-webkit-check.py`, usage at its top) loads the test page in real WebKit, the WPE build Playwright installs, sets a real pinch scale with WebKit's own `webkit_web_view_set_magnification`, pans, and reads where the bar, the outline and the card are; with `layoutOrigin` switched off it shows the bar 848px below the screen, as the phone did.
  `npm run motion:check` also fakes WebKit's way inside Chromium (boxes and point lookups moved by the visible area's offset), for machines without that WebKit.
  WebKit also shrinks `innerWidth` and `innerHeight` while zoomed (Chromium doesn't), so sizes come from `layoutSize()`.
  WebKit on Linux cannot show what iOS adds: Safari's late reports during a pinch, its bounce, its toolbar and the keyboard.
  Ronny's second recording that day showed the bar staying on screen through a pinch on the iPhone.
  **On touch the bar is away while the view moves.** Safari scales the page, bar included, every frame of a pinch and reports it late, so a bar that follows is a frame or two behind: it grew and slid with the page under the fingers.
  Easing the correction only turns that into a drift, because the wrong movement is Safari's.
  A frame-by-frame review of Ronny's third recording (every second frame, by a subagent holding it to `emil:review-animations` and `emil:improve-animations`) found the fade fine and the timing wrong: the bar hid two or three frames late, came back twice while Safari was still moving the page, jumped while fading, and waited 270–370ms after the page was still.
  So, in `Panel.tsx`'s placement effect: the bar goes the moment a pinch is known (two fingers down, a finger moving while zoomed, or Safari's `gesturestart` on touch (desktop Safari sends it for a trackpad pinch too, where the bar follows instead); a change of placement with no touch seen is the fallback), at once, with no fade (`data-moving`); while it is away its placement is not written, so nothing moves mid-exit; it returns only when every finger is up, the placement has been the same for `STILL_FRAMES` (6) frames in a row and the zoom is not below 1 (Safari's bounce at the end of a zoom-out), or `RETURN_CAP_MS` (1200ms) after the last finger lifts; and it returns in place, one frame after being placed (after the cap, where the view is on the frame it returns).
  A touch whose element leaves the page before the fingers lift sends its end only to that element, so the touched elements are listened to until the last finger lifts.
  Ronny then found the return harsh and the bar "jumping up and down" after it (Nov 10, 2026; held to `emil:improve-animations`): the return was a bare fade on the strong curve (41% visible on its first frame), and Safari goes on resizing its toolbar after the fingers lift, which hid and re-showed the bar.
  So the return now fades and grows in from `scale(0.96)` toward its pinned edge over 240ms on the design guide's ease-out (`--ease-out`, the same curve as the search bar's `--sb-ease-out`; `data-returning`; reduced motion keeps the fade and drops the growth).
  Emil's audit had picked a gentler curve; Ronny chose the guide's (Nov 10, 2026); the Safari toolbar lift is sampled just before, so it can't arrive after the bar and move it; and once the bar is back, a change of place with no touch and the same zoom eases there over 240ms (`--lift-ms`, on `translate` and `scale`) instead of hiding it.
  A touch that starts on the bar never hides it.
  Not confirmed on the phone: whether Safari updates `visualViewport` during its bounce.
  With a mouse or trackpad Chromium reports every frame and the bar follows without stepping out.
- **Agentation's own pieces under pinch zoom** (`agentation.ts`, `followZoom`): it places its note box, markers and settings as if nothing were zoomed, so they came out magnified, and the settings stayed where the bar is laid out, usually off screen.
  Its host gets the scale (`--mi-k`) and the places as variables for rules in its shadow root: the note box and markers are scaled back about the point Agentation anchors them at, the note box is moved by the least that brings it inside what is on screen, and the settings are pinned to where the bar really is, through a pan too.
  Not checked in WebKit: where Agentation's markers land when zoomed and panned there.
- **Overlays under pinch zoom:** the inspect card and the name chip are placed inside what is on screen and scaled by 1/zoom (`Overlays.tsx`, from the same `visibleArea`), so they keep their size on screen.
  The outline stays on the element, and its line is scaled by 1/zoom (`--k` on `.overlays`).
  A pan or a zoom under a still mouse sends no pointer event, so the pointer's place is kept as a place on screen and worked out again each frame: the outline and the chip stay with the pointer.
  The line is a `box-shadow` spread, not an `outline`: Chromium never draws an outline thinner than one layout px, which is three screen px at 3× zoom.
  The scope outlines are dashed, so they stay outlines and stop at that limit.
- Tooltips are instant, and a pointer that lands on a button straight from the page gets one too (they hang on pointer over and out: React's enter and leave are lost across the bar's shadow root).
  A tooltip is measured against its button again whenever the bar changes size, so it stays over it.
  After copying, the tooltip reads "Copied · ~N tokens".
- **Morph between modes** (for a click; a shortcut skips it): the bar takes the larger of its old and new sizes at once, a clip-path inset animates from the old shape to the new (280ms, `--ease-out`, paint only), then it settles to the new size (`Panel.tsx`, morph effect).
  The shadow is a `drop-shadow` on `.shell` so the clip can't cut it.
  Content sits at the pinned edge.
  Mode content fades in with a 2px blur on desktop, opacity only on touch.

**Shortcuts** (all ignored while typing in a field; a focused radio, checkbox or button is not one, but the arrow keys stay a focused slider's or radio's own)

| Keys | What it does |
|---|---|
| ⌥P | Freeze. On the timeline it plays/pauses the take. |
| ⇧S / ⇧D / ⇧F | Speed / detail level / ambient filter (involved → active → all animations) |
| ⇧C | Copy: the inspector's text alone, whether or not Agentation's mode is on. |
| ⇧R | Record start/stop. On the timeline it starts a new take. |
| ⇧L | Page-load take |
| ⇧V | Video take: start (the browser asks to share this tab), stop. On a video take's timeline: switch between the video and the replayed page. Also ⋯ → Video take. A take on the timeline stays until sharing is granted (a refused prompt changes nothing), and ⇧V does nothing while the share prompt is open or the clip is processing |
| ⇧I | Inspect |
| ⇧A | Annotate (Agentation mode) |
| ← → | On the timeline: step a recorded frame. While frozen: → steps the live page one frame. A held arrow keeps stepping, one frame per key repeat; every other shortcut ignores repeats (↑ ↓ step the outline once per press). |
| ↑ ↓ | While Inspect or Annotate is on: ↑ moves the outline out to the parent, ↓ back in (not while one of the bar's menus is open: there they move through its rows). The page no longer scrolls by these keys then; the trackpad still scrolls it. Also on the phone with a keyboard connected, for the element tapped with Inspect on. |
| Shift-drag | Fine scrubbing (8×) |
| Hold S + click | Scope the next take to the picked element; clicking the page background clears it. A click made with Enter or Space has no pointer, so it goes to the page and picks nothing. The scope clears itself when that take ends. Only active while Agentation's mode is off. |

### Behavior
- **Shield:** frozen or scrubbing pages ignore hover and clicks, unless ⇧I or Agentation's mode is on.
- **Picking:** the smallest visible thing under the pointer (`picker.ts`).
  First what is on top at the point: the browser's own hit, or an element with clicks switched off that paints over it (`pointer-events: none` or `inert`: a leaving notice, a closing menu, an icon laid over a field).
  An element with clicks off counts only if it draws something of its own (content, text, a background, a border or a shadow): a bare wrapper is a way through to what is under it, and one covered by another clicks-off element is left out.
  Then, inside that, the smallest visible element whose box contains the point, so pointing inside an icon's unfilled shape picks the shape; text that wraps is judged by its line boxes, not their outline.
  Never anything invisible (not displayed, hidden, or fully transparent itself or through an ancestor), never something covered, and never the bar or Agentation's interface: pointing at those outlines nothing.
  It looks into the page's open shadow roots.
  A near miss picks a thin or tiny shape: when the pick is not itself small, an element under 16px on a side within 4px of the pointer (12px for a finger) wins, provided the rule picks it somewhere on its own box (asked at the point nearest the pointer, then at its near edge and its middle: the browser's hit test leaves out a box's far edge, and a hairline between two pixels is hit only on its near edge), so a near miss never reaches anything invisible or covered, and a big neighbour never gains by it.
  The three numbers are `FORGIVENESS` and `SMALL_SIDE` in `picker.ts`.
  One pick reads the page's elements and their boxes once and shares them across its near-miss probes (`Scan`).
  `Overlays` does not pick every frame: with the pointer still it picks again only when `pick-watch.ts` says the page could have changed, and the outline is placed every frame from the last pick, so it still follows a moving element (#275; the test page measured 120 picks in 2s on a resting card at 2ms each, now 4).
  ↑ steps out: each press moves the outline (and the chip or the card) to the parent, stopping at the last element below the page body, and ↓ goes back in as far as the first pick; a click after stepping out annotates the element stepped to, so the whole icon can be picked when its parts cover it.
  The step is a number of levels above the picker's pick (`Engine.pick`, `stepPick`) and resets when the pointer moves to another element.
  On the phone there is no touch gesture for it, but with a keyboard connected (Ronny, Nov 10, 2026) ↑ and ↓ step the outline of the element tapped with Inspect on; a tap while only annotating shows no outline, so it never carries a step.
  The browser can't hit-test an element with clicks off, so whether one paints over the hit is read from the stacking rules (z-index, positioned over in-flow content, then document order).
- **Inspect:** hover outlines the picked element and shows a card with its state at this frame.
  On touch, a tap locks onto the element (first tap inspects, second clicks; while annotating, taps go through).
  A tap that only picks (the first while inspecting, any while annotating) is kept from the page as a press too: the mouse-down and mouse-up the browser makes from it are stopped (`Overlays.tsx`), so nothing takes focus and the keyboard stays down.
  The search bar focuses its field on a press on its icon, which brought the keyboard up over what Ronny was picking on his iPhone (Nov 10, 2026).
  The click still reaches Agentation; a mouse's presses still reach the page.
  Starting a take turns inspect off; it toggles on the timeline too.
  The outline is placed directly (not via React) and re-placed after the page's rAF callbacks (`clock.onAfterFrame`), so it tracks JS-driven motion without a frame of lag.
  - While frozen, clicks reach the page.
  - While scrubbing, clicks are blocked, because the app's state is at the end of the take.
- **Annotate:** there is one outline, drawn by our overlay on the element the picker gives, and a small name chip by the pointer naming what a click will pick.
  It follows a moving element every frame, like Inspect's.
  A click saves the annotation on that element: its name, React components, source and marker are that element's, and so is our capture.
  With Inspect on too there is still one outline, and the state card takes the chip's place.
  Nothing is outlined while the note box is open.
  - How: Agentation 3.1.2 finds a plain click's target with `document.elementFromPoint` (its `deepElementFromPoint`).
    Our click listener is on `window`, so it runs before Agentation's on `document`; for the length of that one click it answers that call, at the click point, with the picker's element (`agentation.ts`, `answerLookupForThisClick`).
    The lookup is put back when the click has finished travelling: by a listener at the end of its path and by a timer, because Agentation stops the click at the document when "block interactions" is on.
    A microtask would run before Agentation's listener.
  - Agentation's own hover outline and label are hidden by a rule in its shadow root that matches their class names (`__hoverHighlight_`, `__hoverTooltip_`).
  - ⌘/Ctrl-click multi-select and drag-area select are Agentation's own: while ⌘ or Ctrl is held its outline shows and ours steps aside, and its lookup is left alone.
    Each is matched to the last click before its note box opened (measured Nov 10, 2026), and prints a block of its own in the copy.
  - Agentation is pinned at 3.1.2, and none of its code is copied here.
    Its original sources are in `node_modules/agentation/dist/index.mjs.map` (`src/utils/hit-testing.ts`, `src/components/page-toolbar-css/index.tsx`).
    The checks in `npm run motion:check` are what catch a change in these internals.
- **The copy** (⇧C, the copy button): Markdown for Claude, at the detail level (⇧D).
  A header with the page, viewport and density, then one block per annotation (see The copy and Agentation), the interaction state and Performance, then, in a take, the Sequence (see The Sequence): everything that moved in the trim range, in order, under the input that set it off, script-driven motion measured; a live or frozen frame has its Triggers section instead.
  Then the element sections and the ambient summary.
  Elements go by names that can be found in the code and are never shared within one copy (see Names), values read as translate, scale and rotate (see Values), and each CSS motion names the stylesheet rule that sets it (see The stylesheet rule).
  Brief is one line per annotation and an element list.
- **Triggers:** one click is one trigger.
  A hover or pointer-left entry counts only when it is a pixel or more (`STILL_PX`) from where the last logged pointer input had the pointer: the browser also logs one when the page changes under a still pointer (a click mounts a form under it), and that one is dropped, so the click or key that changed the page owns what follows (`triggers.ts`, `withoutStillHovers`).
  Moves inside one element aren't logged, so the log notes on each hover, as it records it, whether the pointer had moved to get there (`moved`): Chrome sends a hover before the move that caused it, while the hover the page makes repeats the pointer's last position exactly, with no move.
  That holds however long the pointer rested and wherever it last crossed into an element (it came in at a button's edge, moved to its middle, then Enter).
  A log without the note (a made-up one, or a hover before any pointer event) compares with the last hover, press or click; a take's slice of the log carries where the pointer was before its window (`pointerBefore`), so a take that starts with the pointer resting knows it too.
  Chrome reports a click at whole pixels and pointer events at fractions, hence the pixel, and a click fired by Enter, Space or code at (0, 0), so such a click carries no position.
  A wheel or trackpad scroll moves the page under the pointer as a move would: a hover after one, until the next click, key or press, counts (a card scrolled under the pointer lifts on "hover on …").
  The wheel marks it, not the scroll event, because Chrome sends that hover before the frame's scroll event; a scroll a click's handler makes stays the click's.
  Before Nov 10, 2026 such a hover could take the click's place: one click was blamed on three inputs in Ronny's paste of Nov 9, and the check "recorded triggers: click on Feedback → data-stage change → morph" failed about once in ten runs.
  The `one-trigger` checks reproduce that every time by recording at 0.1×.

**Video takes:** the DOM recorder runs underneath, so markers, export ("(video take)" in the header), pins and inspect work as usual.
The video plays in a click-through layer (z 99989, below the shield and Agentation) seeked with the playhead.
The page underneath is the DOM replay at the same moment, so annotating and inspecting hit the real elements.

## Known limits

- `Date.now` lags real time after slow-motion until reload, and `new Date()` isn't virtualized.
  It also runs ahead by 1ms for every call made while frozen, until reload (a freeze must hand out unique values and never repeat one).
- The element sections of a live or scrubbed frame label JS motion `(JS)` with its value at that frame.
  In a take the Sequence has the rest: its first and last value, start, end and duration, measured from the recorded frames (see Script-driven motion).
  Only motion written to the `style` attribute is seen: a script that moves something through a class, a CSS variable or a canvas is not, and neither is a stylesheet value it returns to by removing its own (the last value it wrote stands).
- A held end value (see Held end values) stays until the next transition on that element and property: a later change to the property made with no transition is not seen in a take.
- Replay doesn't cover the page's own shadow roots, scroll position, canvas, or values set by code without an input event.
  CSS loop animations resume from their recorded time.
- In a page-load take, the first few hundred ms run at 1× (before the engine boots), and dropped frames before boot aren't measured (LoAF is).
- In a page-load take, an animation on the page from the start whose clock begins within a frame after first paint counts as started at 0ms: it was already in the first paint (its first keyframe or backwards fill), and the clock only starts on the next tick.
  The take holds it at its first keyframe until its clock began (`startAtFirstPaint`).
  Before Nov 10, 2026 such an intro showed its end state at 0ms whenever the engine booted early, about half the time with both densities running at once.
- A scope is for one take: it clears when the take ends (the bar's and a script's alike), so the next take is the whole page unless it is scoped again.
  Scoping an element that later unmounts empties the scope.
- **The stylesheet rule:** a cross-origin stylesheet can't be read, so a motion it sets names no rule.
  A container query's condition and an `@scope` rule's bounds aren't tested, so their rules always count.
  A nested rule prints with its parent's selector as `:is(parent) child`, which the file doesn't hold as written.
  The rule is read when the animation is first seen, so one already running when the inspector loads is named by the rules that apply then.
- **Picking:** with the pointer still, a change `pick-watch.ts` cannot see (a font or image loading, a stylesheet rule swapped) is picked up within 500ms, not at once; an animation that only draws (transform, opacity, colour) is taken not to change the pick unless its target's box is near the pointer, so a child that overflows an animated parent's box and sweeps under a still pointer waits for that refresh too.
- **Picking:** a click-through layer that covers the page and draws something (a texture, a vignette with `pointer-events: none`) is on top everywhere, so it is what gets picked.
  Whether a clicks-off element paints over the browser's hit is a reading of the stacking rules, not the browser's answer: unusual stacking (the top layer, `mix-blend-mode`, a negative z-index behind its own parent) can be read wrong.
  Elements with clicks off inside the page's own shadow roots are not found.
  After ↑ onto an element that has its own shadow root, Agentation annotates what is inside it at the point.
- **Video takes:** Chromium desktop only (no `getDisplayMedia` on iOS).
  The video can trail the DOM timeline by a frame or two of capture latency (about 50ms measured in headless; less on a real GPU).
  Chrome's "sharing this tab" bar may resize the viewport as the take starts.
  Our own bar shows in the video.
