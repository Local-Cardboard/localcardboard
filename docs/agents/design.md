# Designing screens

How sessions work on the site's look with Ronny. Ronny leads the look: start from his sketch or his marks, take one small step at a time, and show each step before the next.

## Where we are (Nov 9, 2026)

Every decision about the look was rolled back on Nov 8. The look is now designed **one component at a time**, never a whole screen ("Component-first design", #233). The components and their order are in `DESIGN.md` § Components. Each component is a plain GitHub issue, opened when its turn comes (the launch map, #205, and its component tickets were retired on Nov 14, 2026; the search bar's rounds are on #235). The rolled-back work is in git history and on "Style exploration: the site's look" (#228).

On Nov 9 Ronny moved the versions from Paper into the browser, made with Emil's `prototype` skill. Paper keeps the references he marks and a copy of each approved component.

## Designing a component

One component per session, in `DESIGN.md`'s order unless Ronny moves one ahead. Don't load Matt Pocock's `/prototype` for a component; the versions come from **Emil's** `prototype` skill, which only Ronny can start (`/emil:prototype <component>`).

1. **References first.** Gather 4–6 real examples of just this component and place them in the row's references slot on `10 Components`. Mobbin is the source that works: Paper only loads images from public addresses, and a Mobbin result's short link (`https://mobbin.com/api/mcp/short/<id>`) is one. Make each example a 375px-wide artboard with that link as its `backgroundImage` (`backgroundSize: contain`, `backgroundPosition: 50% 0%`, `backgroundRepeat: no-repeat`, the height from the image's shape). Paper keeps its own copy, so the link's 30-day expiry doesn't matter. An example from a site Mobbin doesn't have (Scryfall, TCGplayer, Moxfield) needs a public screenshot link from Ronny: tell him which one is missing and ask for it. Ronny marks what he likes, with Paper comments or by drawing on them. If he brings his own sketch instead, start from that. No version is built before one of the two.
2. **Versions, in the browser.** Ronny types `/emil:prototype <component>`. It builds 3 genuinely different versions (up to 5 if he asks), each exploring around what he marked, behind a picker on a dev-only page (`/prototypes/<component>` on `design`). Start the dev site and send him `/prototypes/<component>` at its HTTPS tailnet address (`CLAUDE.local.md` § Network has both, and how to stop the server when he's done); the motion inspector's copy needs HTTPS. He keeps one (`keep <name>`) or asks for another round around one (`riff <name>`). The rounds are his: as many as he wants, and nothing has to pass before the next one. Running Emil's `pick-ui-library` (`/emil:pick-ui-library`) before he asks for a build is his step too: when a component looks like something a library already does, you may remind him of it, but never hold the work for it. After the keep, changes to it go one at a time, each shown before the next, on `/preview`.
   - **Behaviour list, before it is built.** Give Ronny a short plain list of what the component does, one behaviour a line, in his words rather than code's ("Esc closes the ledger and puts focus back on the round button"), and build once he says yes. Each line gets one browser test, kept in the repo and rerun each round: a `check()` named by the line, in a section file named for the component in `src/tools/motion-checks/sections/` (one file a component, loading `/preview` as `preview-ledger.mjs` does). `MOTION_CHECK_ONLY=<component> npm run motion:check` reruns it. A line he adds or changes later changes its test in the same commit. The list is also the target of a design council, which runs only on his word once he has seen the look (our `council` skill, `.claude/skills/council/SKILL.md`).
3. **Done** means all of these, checked on `/preview` before calling it finished. Run `npm run preview:check` first (`src/tools/preview-check.mjs`, usage at its top): it loads `/preview` and every `/prototypes/*` page at 375px and fails on a page error, sideways scroll, an empty frame, or anything that shows past a frame's left or right edge. Lint, typecheck and tests pass while those pages are broken.
   - 375px, on the page's dark ground, in the colour roles (`DESIGN.md` § Color);
   - every state it has (normal, pressed, loading, empty, error, huge), tried with the `DESIGN.md` § Known hard content that fits it, each its own frame;
   - its motion, which follows Emil's craft rules, reviewed with the motion inspector (below);
   - every line of its behaviour list, its browser test passing;
   - the failure-checklist lines that apply, 44px tap targets and AA contrast included;
   - Ronny says "approved".
4. **The preview page.** `/preview` shows each kept component in 375px frames, one per state, with its status ("kept, not approved yet" or "approved") in its heading. Once Ronny keeps a version, move the component to `src/components/<component>/` and add an entry to `src/app/preview/components.tsx`; its sample content goes beside it in `src/app/preview/`. A frame is live, and `height` makes room for anything that floats. Both design pages load their content with `require()` inside a development check, as `/motion-test` does, so production builds answer 404 and never fetch the site font (`src/components/site-font.ts`). The picker page is deleted once its component is approved.
5. **Copy it into Paper.** Paper only loads images from public addresses, so a screenshot can't go in. Instead, write the approved component's rendered HTML into its row as `<Component> / Approved` (one 375px artboard per state, static), so `10 Components` shows every component at a glance. Read each state's boxes, colours and text positions from the live `/preview` frame in headless Chromium and write them as absolutely placed layers; Paper drops an empty `div`, ignores the font's 95% width, and places a new artboard wherever it likes, so move each one after creating it. One `/ Approved / Caption` card under the first state names them all.
6. **Write it down.** Add its entry to `DESIGN.md` § Components (job, parts, states, sizes and type, icons, where it is in code and Paper), and its values to the notes card.

- **Reviewing motion.** `/prototypes/*` and `/preview` carry the motion inspector's bar at the bottom, in development only (`src/dev/motion-inspector/README.md`, #240). Ronny slows a version down (⇧S), freezes it (⌥P), records and scrubs an interaction (⇧R), inspects an element (⇧I) or annotates a frame (⇧A), then copies (⇧C) and pastes the text into the chat. The copy holds one block per annotation (his comment, the element, its React components and source, what was moving there), and each moving property with its timing, easing and value at that frame; values read as translate, scale and rotate, and each CSS motion names the stylesheet rule that sets it. Elements go by names that can be found in the code, never shared within one copy. A take's copy adds the Sequence: everything that moved in the trimmed range, in order, under the click, key or hover that set it off, with each motion's start and end, from and to, duration and easing; script-driven motion (an rAF loop, a Motion spring) is measured from the recorded frames and says `measured`. Inspect and Annotate pick by one rule: the smallest visible thing under the pointer, an element that is fading out with clicks switched off included, with a little forgiveness around thin or tiny shapes. What is outlined is what gets annotated; ↑ moves the outline out to the parent and ↓ back in. Read the pasted text against Emil's rules before changing the motion. On the phone only the bar's buttons work. After any change to the inspector or how it loads, run `npm run motion:check`: its browser checks, against its own test page (`/motion-test`).
- **Pieces** (price, freshness, distance, quantity, buttons) are settled inside their first component, then get their own row and are reused unchanged.
- **Icons** are made by Ronny and Claude together (from Nov 9, 2026; before that Ronny made them alone in Quiver). Until one is made, use a square slot of the icon's size labelled `Icon · <name>`, and list every icon a component needs on its notes card.
- **Card symbols** (mana and other symbols) are Scryfall's SVGs, unchanged and in their own colours.
- **Fonts** are picked on the first component (the search bar): once a version is kept, the picker shows it in 2–3 fonts. Load Emil's `typography` skill for this and for the scales. Once three components are approved, the type, spacing and gray systems turn the values they used into scales (their ticket, #229, was closed unanswered with the map; a new issue is opened then); later components follow them. Claude picks the grays.
- **Screens.** Where whole screens are put together (Paper's `20 Screens`, or a page in the browser) is decided when the first screen opens, after the search area. Until then: a component not designed yet is a labelled gray box roughly the size it'll need, and a component Ronny names later gets a box the day he names it.

## Motion

Emil's skills are the authority on motion; Ronny defers to them (Nov 9, 2026). Build with `emil:animate`, and hold every animation to `emil:review-animations` and its `STANDARDS.md` before Ronny sees it. Where two of Emil's skills disagree, `STANDARDS.md` decides.

- **Timing.** What enters or leaves starts fast and settles (`--sb-ease-out`, `cubic-bezier(0.23, 1, 0.32, 1)`), under 300ms, and leaves quicker than it came. A slower or constant-speed version is shown only as a named alternative beside the one that follows the rule.
- **Reduced motion keeps the fades.** Movement, shuffles and blur go; opacity changes that show a state change stay. Twelve places in Emil's skills say "gentler, not zero"; `emil:animations` § 9 alone says to switch everything off, and loses.
- **Measure before showing.** Record the interaction with `npm run motion:copy -- <page> <steps>` (`src/tools/motion-copy.ts`, usage at its top; e.g. `/preview click:input wait:1400 type:b wait:500 press:Backspace`) and read its Sequence: each motion's from and to, start, end, duration and easing. An uneven distance, a wrong duration or a fade that is over before it is seen shows there first; `--at=<ms>` prints the values at one moment. A loop (the search icon's shuffle) stays out of the Sequence: add `--filter=all` to list it (`--filter=active` lists only finite and script-driven ones running at that moment, never a loop). `--reduced-motion` and `--engine=webkit` work as in `motion:frames`. A change that jumps with no animation has no line, so check that every change you expect to move is listed. Ronny's slowed-down recordings found three of these on Nov 9 that this would have. To see it, `npm run motion:frames -- <page> <steps> --at=0,100,200 --selector=<css>` (`src/tools/motion-frames.ts`, usage at its top) pictures the element at those times in one strip, in Chromium or `--engine=webkit`, with `--reduced-motion` if asked; use it rather than a Playwright script of your own.
- **Things the search bar taught:**
  - Chrome starts no transition on a property a keyframe animation was just driving, so the value jumps. Put the two on different elements: the icon's shuffle is a keyframe on a card's inner box, and the found card's lift is a transition on the box around it.
  - A looping keyframe is left only at the end of a run (`SearchIcon.tsx` waits for it); cut mid-run, the parts snap back. The one exception is an answer to the player: a search ended early pauses the loop where it is and fades it out.
  - Two things that trade places share one duration and one gentle curve, with a 2px blur; a fast fade-out under a fast, sliding fade-in shows both at once.
  - On the strong curve a fade is nine-tenths done in its first quarter. Something that travels while it fades holds its opacity for the first half, or it is gone before it is seen.
  - One thing at a time: a second animation starts when the first has finished (the cards gather into a stack, then shuffle).
  - Movement inside an SVG is drawn on the main thread in Safari and Firefox and drops frames when the page is busy. Parts that loop or move often are HTML boxes animating `transform` and `opacity`, which the compositor draws; SVG is for shapes that hold still or change once (the icon's lens).
  - Two animations that must agree to the frame share one clock: the same duration, started together, only ever paused and played together, and each pair of changes written at the same percentage. The icon's cards swap places and greys unseen this way; on a 400ms and a 1200ms clock the two fell 0.04ms apart and a frame landed in between. A colour stepped as `background-color` is drawn by the main thread, a frame or more from a compositor `transform`; step the `opacity` of stacked faces instead.
  - Check motion in WebKit as well as Chromium (`CLAUDE.local.md` § Tools), and with reduced motion switched on, and switched on and off mid-animation. Each found faults the other missed.

## Colour and look-wide changes

A change that reaches past one component (colour, type, spacing, the feel of the whole site) follows the same order as a component: **references, then a small proposal, then the real thing**. On Nov 9 colour took four tries because the proposals came first.

1. **References first.** Pull 6–10 dark-mode examples from Mobbin of the thing in question, link each one, and say in a short table what they have in common. Propose only after Ronny has seen them.
2. **A colour is shown, never described.** Every colour put to Ronny is a swatch, small and in context: `html_render` in the chat, or a frame on `/preview`. A hex or a role name is a footnote to a swatch, never the proposal.
3. **Confirm a colour when it arrives.** When Ronny or Sev sends a colour, show it back as a swatch and get a yes before building a ramp, a role or a doc line on it. Record it in `docs/brand/palette.md`, which is the source `palette.css` is checked against. Use a name for it only if Sev or Ronny gave one.
4. **Small and few.** Brand colour goes on small things in few places, and a search bar or other large surface stays gray (`DESIGN.md` § Color's rules). Start from the least colour that works and add on request.
5. **One change at a time on `/preview`,** each shown before the next.

## Keeping the record

- Post a progress comment on the component's issue at each `keep` and each decision Ronny makes: what was decided, where the code is, and what's left. A fresh session starts from that comment.
- Start a fresh session at each of these points, once the comment is posted and the work is pushed: after the `keep`, after the font or another look-wide choice, and after colour.
- The dev site runs in tmux (`CLAUDE.local.md` § Network), so it outlives the two-hour limit on background commands.

## Read first

- `DESIGN.md`: Ronny's brief (users, tasks, principles, ethics, phone floor, failure checklist, known hard content), and the working rules for the look.
- Issues:
  - #233: component-first design (resolved Nov 8; versions moved to the browser Nov 9).
  - #213: how we design the screens.
  - #226: Paper house rules.
  - #235: the search bar's rounds (approved Nov 14, #436).

## Who decides

- **Ronny** designs the screens and decides the look. Put choices to him, each with a recommendation.
- **Sev** does the logo, mascot, wordmark and palette. **Colour is in from Nov 9, 2026; the palette was replaced on Nov 11** (five colours Ronny finalised with his designer, `docs/brand/palette.md`). Components use the colour roles in `src/app/tokens.css` (`--color-bg`, `--color-text`, `--color-primary`…), never a palette step or a new hex, and keep to the contrast limits in `DESIGN.md` § Color. The look is a native dark mode: near-black ground, gray surfaces, and colour in few, small places (§ Color's four rules). Ronny decides which colour does which job, component by component: show him the role-to-colour mapping as a short table before changing styles, then the result on `/preview`.
- **Sev's logo is never textured.** Showing Sev's black artwork in light gray on the dark ground is allowed; it isn't a colour change.

## Paper

- The `paper` MCP is Paper's remote server (`https://mcp.paper.design/`), signed in inside Claude Code; no tunnel or Mac app needed (Nov 11, 2026). No file is open by default, so pass `fileId` on every call (`list_resources` lists them). If the tools fail, sign in again through `/mcp`. Nothing else can drive Paper: the server refuses requests without that sign-in, so there is no curl route.
- The file is "Local Cardboard – Site". Pages, top to bottom: `00 Read me`, `01 Moodboard`, a divider, `10 Components`, a divider, `98 Flow map (retired)`, `99 Archive`. `20 Screens` is added under `10 Components` only if screens are put together in Paper. No tool deletes a page; that's Ronny's.
- **House rules ("Paper workspace house rules", #226, revised Nov 8 and Nov 9).** The page is the view Ronny works in, so its layout is part of the design:
  - **Components page.** One section per screen, in the player's path (Search, Results, Card view, Shop page), each under a full-width `Section / <Screen>` heading. A component sits in the section of the screen where it first appears; its label says where else it's used.
    The example layout that showed how rows read was archived on Nov 9 (`2026-11-09 · Example / …` on `99 Archive`).
  - **A row per component**, left to right: label card (name, one line on what it does, status: *Not started*, *In progress* or *Approved*), the references Ronny marked (or his sketch), the approved component copied from code (one artboard per state), then a notes card naming its parts, the states it was tried with and where it lives in code. A caption under the references says what Ronny marked; the caption under the approved copy starts with **APPROVED** and the date. Versions aren't made in Paper (they're in the browser, § Designing a component).
  - **Real phone size.** Every approved copy is a 375px-wide dark artboard showing the component as it sits on the phone, margins included.
  - **Labels never look like the site.** Headings, label cards, captions and notes sit outside the design artboards on light-gray cards, in IBM Plex Sans, which the designs never use. Grays only.
  - **Screens page:** whether screens are put together here or in the browser is decided when the first screen opens (§ Designing a component).
  - **Names.** `<Component> / Label`, `/ References`, `/ References / Caption`, `/ Approved / <state>`, `/ Approved / Caption`, `/ Notes`; `Section / <Screen>`. Layers inside an approved copy are named after the code's parts.
  - **Columns.** Label 280px at x 0, references and approved copies 375px from x 360 with 80px gaps, notes 240px. Paper places new artboards anywhere, so move each with `update_styles` `left`/`top` straight after creating it.
  - Work only on the page your task names. A component's references go in its row's references slot; `01 Moodboard` gets references only when Ronny asks.
  - Never delete an artboard; archive it with the date in its name (`YYYY-MM-DD · <name>`).
  - **Locks.** A lock in Paper doesn't stop its MCP tools, so check it yourself. Before changing, renaming, moving, replacing or deleting a layer you didn't make in this task, or writing or duplicating into one, read it with `get_node_info` and follow `parentId` up to the artboard; if any of them has `isLocked`, leave it alone or ask Ronny to unlock it. Before replacing, moving or deleting, also read every layer inside it (`childIds`, a level at a time) for a lock. Duplicating a locked layer to an unlocked place is allowed: work on the copy. (A hook enforced this until Nov 11, 2026; it can't sign in to Paper's remote server.) Since Nov 12, `.claude/hooks/paper-guard.mjs` stops a `delete_nodes`, or a `write_html` in `replace` mode, of a layer this session's transcript holds no answered `get_node_info`, `get_children` or `get_tree_summary` of, layers made a moment ago included; whether it is locked or Ronny's is still yours to check.
  - Read `get_basic_info` first, pass `pageId` explicitly, and end with `finish_working_on_nodes`. Paper can't screenshot a whole page, so check each artboard and the positions `get_basic_info` reports.
  - Tokens come from the type, spacing and gray systems once their values are settled, not before.
  - When the rules change, update this section and the `00 Read me` artboard in the same task.
- **Paper's built-in style guide** (light mode, mood words, Swiss type) loses to `DESIGN.md`. Keep its working habits: build piece by piece and screenshot to check.
- **Big SVGs** (Sev's logo files are 60–100 KB) are reused with `<x-paper-clone node-id="...">`, not pasted; recolour a clone's paths with `update_styles` `{fill: ...}`.
- **Layout gotchas:**
  - Paper ignores `position` and `zIndex` on a flex child that isn't absolutely positioned. To overlap two blocks, give the lower one a negative top margin and the upper one `overflow: hidden`.
  - Card images placed by URL are stretched to their box, so keep the box at Scryfall's 488×680.
