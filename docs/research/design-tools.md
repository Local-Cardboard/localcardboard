# Design tools: shadcn/ui, Tailwind, Emil Kowalski's skills and libraries, Impeccable

Checked on 2026-11-05 for [issue #211][issue] (map: #205). Sources: Context7's copy of shadcn's docs ([`/websites/ui_shadcn`][ctx7]); the pages named below, read with WebFetch on 2026-11-05; GitHub's public API (`curl`, same day) for dates and licences; `npm view` for package versions, licences and dependencies; and Next.js's own guides shipped in `node_modules/next/dist/docs/` (Next.js 16.4.3). WebFetch returns a summary by a small model, not the raw page, so quotes from web pages are as that tool gave them (see "Uncertain"). One install test ran in a scratch folder outside the repo (§6). Nothing was installed into the repo and nothing here is a decision.

## Summary for Ronny

- **shadcn/ui is a kit of ready-made screen parts (buttons, dialogs, menus), but you get the code, not a package.** It copies the parts into our project, so Claude can edit them freely. It is free (MIT licence). It is built on Tailwind, which is a way of styling by naming small styles right on each element. Choosing shadcn means choosing Tailwind; the other way round is not true.
- **Tailwind works with our Next.js and costs nothing.** Next.js 16.4.3 documents it as its first styling option. It adds two small packages and two lines of setup. Its Rust engine arrives as a prebuilt file, so it installs on this server without a compiler (tested).
- **Sonner (toasts, the small "Added to list" pop-ups) and Vaul (drawers that slide up from the bottom, like on a phone) are Emil Kowalski's libraries, and shadcn already uses both.** Sonner is healthy. Vaul has been left unmaintained by its author since about October 2025; shadcn now also offers a drawer that does not use Vaul.
- **Emil Kowalski's skills are a pack of 17 add-on instruction sets for Claude, mostly about motion** (how fast, which easing, when not to animate). They suit the "motion last" stage very well and ask nothing of the earlier stages. Free (MIT).
- **Impeccable (by Paul Bakaus, free, Apache 2.0) is a pack of about 24 commands for Claude** that plan, critique, audit and polish a design one piece at a time. It fits "staged" far better than one-shot generation, but it wants a setup step, writes two notes about the product into our repo, installs hooks that need approval, and phones home for visual directions and optional anonymous usage counts.
- **The "taste" skill is, per its own page, a staged build too, but for company websites and landing pages** (it picks a page type, palette and hero layout). Ours is a task-focused tool, so it is a poor match. Impeccable's `shape`, `critique` and `polish` match the process you described better.
- **None of these costs money.** None needs a native compile on this server.
- **Suggested, not decided:** the styling question can be answered after the first flow is designed. If we pick Tailwind, shadcn (with Sonner) comes along cheaply. Motion skills wait for the motion stage; Impeccable is worth trying on one flow before adopting it for all.

## 1. Styling in our Next.js version

Our app: `next` 16.4.3, `react` 19.3.1 (`package.json`). Today's only CSS is a 15-line plain `src/app/globals.css` (`color-scheme: light dark`, system font, a 40rem `main`).

- **What this Next.js says.** Its CSS guide lists six ways: Tailwind CSS, CSS Modules, Global CSS, External Stylesheets, Sass, CSS-in-JS ([getting started: CSS][next-css], read in `node_modules/next/dist/docs/01-app/01-getting-started/11-css.md`). Tailwind setup in this version: `npm install -D tailwindcss @tailwindcss/postcss`, a `postcss.config.mjs` with `'@tailwindcss/postcss': {}`, and `@import 'tailwindcss';` in the global CSS file. Its `create-next-app` default "enables TypeScript, Tailwind CSS, ESLint, App Router, and Turbopack" ([installation][next-install]). A separate guide covers Tailwind v3 for older setups.
- **Tailwind itself.** Current `tailwindcss` and `@tailwindcss/postcss` are 4.3.4 (npm, 2026-11-05), MIT. Tailwind's own Next.js guide gives the same steps plus `postcss` ([tailwindcss.com][tw-next]). Browser floor for v4: Chrome 111, Safari 16.4, Firefox 128 ([compatibility][tw-compat]). v4 "is not designed to be used with" Sass, Less or Stylus and treats itself as the preprocessor (same page).
- **Plain CSS is not ruled out by anything below.** Emil's `prototype` skill adapts to "Tailwind, CSS modules, or vanilla CSS"; `emil-design-eng` is plain-CSS guidance; Impeccable's pages mention neither Tailwind nor shadcn. Only shadcn needs Tailwind.
- **Fit for staged design.** Tailwind's utility classes put grayscale-first and colour-later in a theme file (CSS variables); shadcn's setup does exactly that with a `baseColor` and `cssVariables` (§2). That is a convenience, not a requirement: the same can be done with plain CSS variables.

## 2. shadcn/ui

- **What it is.** "A set of beautifully-designed, accessible components and a code distribution platform", where, unlike an npm component library, you get the component code and edit it directly ([ui.shadcn.com/docs][sh-docs], 2026-11-05). Its `components.json` records style, Tailwind CSS path, base colour, CSS variables and import aliases ([Context7, manual install][ctx7]).
- **Licence and cost.** MIT, "Copyright (c) 2023 shadcn" ([LICENSE.md][sh-lic]). No price on any page read. The repo is `shadcn-ui/ui`; its last push was 2026-11-05 (GitHub API); the `shadcn` CLI package is 4.23.0, modified 2026-10-27 (npm).
- **Install in an existing Next.js app.** `npx shadcn@latest init` once, then `npx shadcn@latest add button` per part; parts land in `@/components/ui/`, and `tsconfig.json` needs the `@/*` alias ([Next.js install][sh-next]). New projects can use `init -t next`. The page does not say which other files `init` writes; Context7 shows a `components.json`, and the changelog says components import `cn` from a standalone package since September 2026 ([changelog][sh-log]).
- **Needs Tailwind.** Its Next.js page says Tailwind must be installed; the shadcn skill reads "Tailwind version" and covers theming for Tailwind v3 and v4 ([skills page][sh-skills]). Its `components.json` has a `tailwind` block.
- **Under the hood: Radix or Base UI.** Parts sit on an unstyled accessibility library. July 2026 changelog: "New projects now use Base UI by default. Radix is still fully supported", "not being deprecated", and `init -b radix` picks it ([entry][sh-base]). `radix-ui` is 1.8.1 and `@base-ui/react` is 1.9.0, both MIT (npm). Both are pure JavaScript.
- **Dependency footprint.** The `shadcn` CLI is a dev-time tool; its dependencies (npm) are `ts-morph`, `@babel/*`, `recast`, `postcss`, `execa` and similar, with no `node-gyp` entry and no install script. Its newest releases pull in an MCP server package (`@modelcontextprotocol/server`).
- **Sonner and Vaul are shadcn's toast and drawer.** "Sonner is shadcn/ui's toast component"; `add sonner` then `<Toaster />` in the root layout ([sonner page][sh-sonner]). Drawer is "built on top of Vaul by emilkowalski" in the Radix variant ([drawer page][sh-drawer]); Context7's drawer page for the Base UI variant swaps `vaul` for `@base-ui/react` ([Context7][ctx7]).
- **Agent help.** A shadcn skill, `npx skills add shadcn/ui` (shown as `pnpm dlx skills add shadcn/ui`), loads when a `components.json` exists, runs `shadcn info --json`, and steers Claude to look up parts with `shadcn docs`, `shadcn search` or MCP before writing code. There is an MCP server page at `/docs/mcp` that was not read ([skills page][sh-skills]).
- **What it asks of the workflow.** Adopt Tailwind; run `init`; add parts as screens need them; the copied code is ours to maintain and to restyle. The design stays ours: shadcn's defaults (rounded, neutral, "dashboard" look) are a starting point, not our look. Good for dialogs, menus, forms, drawers (hard to do accessibly); needless for our own card grids and stock tables.
- **Fit for a staged process.** Good. Parts take colour and radius from CSS variables, so a grayscale pass is a theme with neutral values, colour is a second theme edit, and motion is edits to part classes (parts ship with small enter/exit animations; Emil's skills would audit them). It does not provide a sketch or screen-design stage; that stays in Paper or prototypes.

## 3. Emil Kowalski's libraries: Sonner and Vaul

Authorship: both repos are under the personal account `emilkowalski` ([sonner][gh-sonner], [vaul][gh-vaul]).

- **Sonner.** Toast component for React. MIT; npm 2.0.8, modified 2026-08-09; last GitHub push 2026-08-10; 13.1k stars. Peer dependencies `react` and `react-dom` `^18 || ^19` (npm), so React 19.3.1 is covered. No runtime dependencies. Install `npm install sonner`, or through shadcn. Its README links an optional skill, `ask-sonner`.
- **Vaul.** Drawer component (the phone-style bottom sheet). MIT; npm 1.1.2, last modified 2024-12-14; last GitHub push 2025-10-03; 8.7k stars. README: "This repo is unmaintained. I might come back to it at some point, but not in the near future." Depends on `@radix-ui/react-dialog`; peers allow React 16 to 19 (npm). Works today; no fixes expected. shadcn already offers a Base UI drawer without Vaul.
- **What they ask of the workflow.** Nothing beyond adding the component, and a design decision for each: where toasts appear, which flows use a drawer rather than a page.
- **Fit.** Both are interaction patterns, so they belong to the screen-design stage (do we want a drawer for "filter by shop" on a phone?) and are tuned in the motion stage.

## 4. Emil Kowalski's skills for Claude

- **What it is.** Repo [`emilkowalski/skills`][gh-skills], "Skills for Designers and Engineers", owned by Emil Kowalski. 17 skills: `emil-design-eng` (the main one, mostly animation plus design advice), `animate`, `animate-expo`, `review-animations`, `improve-animations`, `find-animation-opportunities`, `remove-animations`, `choreograph`, `animation-performance`, `animation-vocabulary`, `apple-design`, `write-swift`, `pick-ui-library`, `prototype`, `mobile-native`, `break-ui`, `ask-sonner` (repo README, WebFetch 2026-11-05; the repo's top level is `skills/`, `README.md`, `ui-cheatsheet.md`, `performance-cheatsheet.md`, `LICENSE`, via GitHub API).
- **Licence and cost.** MIT, "Copyright (c) 2026 Emil Kowalski" (LICENSE, `curl`). Free.
- **Maintenance.** Created 2026-03-16; last push 2026-11-04 ("add /choreograph skill"); earlier commits 2026-11-02 and 2026-10-28; 53.9k stars (GitHub API). Active.
- **Install.** README: `npx skills@latest add emilkowalski/skills` (the `skills` npm package is 1.7.6, MIT, modified 2026-11-03; no install script). The repo has no `.claude-plugin/` folder (GitHub contents API listing), so there is no `/plugin marketplace add` route; the `skills` CLI copies skills into the project's `.claude/skills/`. It asks which skills to install, so we can take only some.
- **Content, from `emil-design-eng`'s `SKILL.md`.** Frequency gating: do not animate what is used 100+ times a day; ease-out for entering and leaving; UI animation under 300ms; never animate from `scale(0)`; buttons `scale(0.97)` on press; animate only `transform` and `opacity`; respect `prefers-reduced-motion`; gate hover effects on `(hover: hover) and (pointer: fine)`; reviews are one Before/After/Why table. Core guidance is plain CSS; some examples use Motion (the library formerly called Framer Motion). Not tied to Tailwind.
- **`prototype`.** Builds three variants (up to five) of one described UI piece, each differing on a named axis (layout, density, motion...), with a switcher; writes them to a throwaway route (e.g. `/prototypes/<slug>`) or a single HTML file; waits for the user's pick and does not recommend a favourite; promotes the pick and deletes the rest. That matches "explore options, then choose".
- **`pick-ui-library`.** Makes the agent pick from vetted libraries (Sonner for toasts and so on) instead of hand-rolling or choosing abandoned ones. Note it names libraries Emil trusts, which includes his own; it may also suggest Vaul, which is now unmaintained.
- **`break-ui`.** Tests a screen against worst-case data: long names, empty lists. Useful for card names and stock tables.
- **What it asks of the workflow.** Nothing before the motion stage. Skills load when invoked, so the earlier stages are unaffected.
- **Fit for a staged process.** Excellent for the motion stage (`find-animation-opportunities`, `animate`, `review-animations`, `remove-animations`); `prototype` and `break-ui` help the sketch stage; nothing here generates a whole app in one go.

## 5. Impeccable

- **What it is.** "The design vocabulary for your coding agent": commands that steer, review and check AI-generated UI, with a rule-based detector for "AI slop" patterns (62 checks per the site). Author Paul Bakaus; started from Anthropic's `frontend-design` skill ([repo README][gh-imp]; [impeccable.style][imp-site], which says "created by Paul Bakaus"). Repo `pbakaus/impeccable`, created 2025-11-16.
- **Licence and cost.** Apache 2.0 (LICENSE, `curl`; npm `impeccable` 4.8.0, Apache-2.0). No price is stated on either page read; nothing paid is mentioned. Its NOTICE file credits `ehmo/platform-design-skills` (MIT) for two reference files.
- **Maintenance.** Last push 2026-11-05 (the day of this check); releases `skill-v4.8.0` and `engine-v0.1.18` on 2026-10-26 (GitHub API); 104k stars. Very active, which also means fast-changing: the command count was reported as 17, 20 and 23 by secondary sources and 24 on the README.
- **Install.** `npx impeccable install` from the project root, reload, then `/impeccable init`; or in Claude Code `/plugin marketplace add pbakaus/impeccable` then install from `/plugin`; or a zip from impeccable.style; or a git submodule via `npx impeccable link` (README). The repo has `.claude-plugin/marketplace.json` and `plugin.json` (GitHub contents API). The skill runs "a self-contained engine binary that ships with it or downloads once into `~/.impeccable/bin/`" (README summary), a prebuilt Rust program, not a compile on our box.
- **Commands (24).** Steer: `bolder`, `quieter`, `distill`, `colorize`, `typeset`, `layout`, `animate`, `delight`, `overdrive`. Review: `critique` (scored UX review), `audit` (accessibility, performance, theming, responsiveness; P0 to P3). Finish: `polish`, `harden`, `clarify`, `adapt`, `optimize`, `onboard`. Iterate: `live` (pick an element in a browser, cycle variants), `generate`. Plan and set up: `shape` (plan the UX before code), `init` (writes `PRODUCT.md`), `document` (writes `DESIGN.md`), `extract`. `craft` is a deprecated alias for a plain build request.
- **What it asks of the workflow.** Run `init` once: it asks what it cannot infer and writes `PRODUCT.md`, which later commands read; optionally `document` writes `DESIGN.md`. Both would land in our repo. It saves choices in `.impeccable/config.json`. The site's install steps include enabling hooks that you approve in the coding tool; a hook feeds detector findings back so the agent makes a second pass. Narrow targets ("critique the pricing cards") work better than whole pages.
- **Network and privacy.** When a new design starts, the skill fetches visual directions from the impeccable.style catalog, and "turning telemetry off doesn't stop this request". Telemetry is an anonymous record of which directions were shown and chosen; it says project name, files, code and `PRODUCT.md` are never sent. Off with `npx impeccable telemetry off`, `DO_NOT_TRACK=1` or `"telemetry": false` in `.impeccable/config.json`. `live` "Apply" can run the `claude` CLI with approvals and sandboxing off unless `IMPECCABLE_LIVE_COPY_AGENT=chat` or `off` is set; it must not be injected into deployed sites. Our CLAUDE.md rule on outside requests applies to Scryfall and MTGJSON only; this is about tools on the dev box, so it is flagged for Ronny and not decided here.
- **Fit for a staged process.** Good, with one catch. The commands map onto stages: `shape` (sketch), `critique` and `audit` (review after each stage), `quieter`/`distill` and `typeset`/`layout` (grayscale-era structure and hierarchy), `colorize` (colour), `animate` (motion), `polish` (last). Our own order (grayscale before colour) is not built in, so the stage order would be set by us in the prompt, not by the tool. For landing pages it can generate a full-fidelity comp first, but only when the harness can generate images, and "app screens and documents are always built in code". It does not mention Paper, Tailwind or shadcn, so how well it works against a Paper design is untested.
- **Versus the "taste" skill.** `Leonxlnx/taste-skill` (MIT, v2.5.0, about 110.7k stars; one skill, `design-taste-frontend`; `npx skills add https://github.com/Leonxlnx/taste-skill --skill "design-taste-frontend"`; needs Node 22+ and a Chromium browser) describes itself as making agents "build polished company websites instead of generic landing pages", and each build starts by classifying the business and dealing a palette, font pairing and one of eleven hero layouts ([repo][gh-taste], WebFetch 2026-11-05). The README is staged inside one build, but the stages are fixed and aimed at marketing sites; it deals visual choices for you, where we want to make them. Impeccable is a toolbox of separate commands you call when you want them, which suits a process Ronny steers. Judged from a README only; the skill was not run.

## 6. Install checks on this box

In a scratch folder outside the repo, `npm i tailwindcss @tailwindcss/postcss sonner vaul` completed on this x86_64 server with no compiler. It resolved `@tailwindcss/oxide-linux-x64-gnu` and `lightningcss-linux-x64-gnu` as prebuilt platform packages, and `require('@tailwindcss/oxide')` loaded. These are prebuilt downloads (npm `optionalDependencies`), not node-gyp builds, so they meet "no native compiling". The `@tailwindcss/oxide` package's own `build` scripts (`napi build`) exist but do not run at install. The production server is not built yet; if it is Linux on x86_64 or arm64, Tailwind publishes matching prebuilt packages (both `linux-x64-gnu` and `linux-arm64-gnu` are in its optional dependency list). The `shadcn` and `skills` CLIs and Sonner are pure JavaScript.

## 7. Overlaps

- shadcn needs Tailwind and sits on Radix or Base UI; Sonner is its toast and Vaul its (Radix variant) drawer. Taking shadcn gives us both Emil libraries without a separate decision.
- Emil's `pick-ui-library` and shadcn's skill both answer "which part do I use?"; they can disagree (Vaul versus Base UI drawer). Pick one source of truth.
- Emil's `animate` and Impeccable's `animate` are both motion commands; use one set in the motion stage. Emil's carries concrete numbers; Impeccable's is broader.
- Impeccable's `critique`/`audit` overlap with Emil's `review-animations`, `break-ui`: different axes (whole UX versus motion versus data edge cases).
- Both skill packs write into `.claude/skills/` (or plugin cache); neither touches app code until asked.

## 8. Table

| Tool | What | Licence, cost | Install | Last activity | Needs | Staged fit |
| --- | --- | --- | --- | --- | --- | --- |
| Tailwind CSS 4.3.4 | Utility-class styling | MIT, free | `npm i -D tailwindcss @tailwindcss/postcss`, PostCSS file, one CSS import | npm 2026-11-05 | Next.js documents it as option one; prebuilt Rust engine | Neutral: theme variables make grayscale then colour easy |
| shadcn/ui (CLI 4.23.0) | Copy-in accessible parts | MIT, free | `npx shadcn@latest init`, `add <part>` | push 2026-11-05; CLI 2026-10-27 | Tailwind; Radix or Base UI (Base UI default since July 2026) | Good: theme variables; no sketch stage |
| Sonner 2.0.8 | Toasts | MIT, free | `npm i sonner` or `shadcn add sonner` | push 2026-08-10 | React 18 or 19 | Pattern for screens, tuned in motion |
| Vaul 1.1.2 | Bottom drawers | MIT, free | `npm i vaul` or `shadcn add drawer` | push 2025-10-03; unmaintained | Radix dialog | Same; consider Base UI drawer |
| Emil's skills (17) | Motion and polish instructions for Claude | MIT, free | `npx skills@latest add emilkowalski/skills` | push 2026-11-04 | Nothing before motion | Excellent for motion; `prototype` helps sketch |
| Impeccable 4.8.0 | 24 commands: plan, critique, audit, polish | Apache-2.0, free | `npx impeccable install` or `/plugin marketplace add pbakaus/impeccable` | push 2026-11-05 | `init` writes PRODUCT.md; hooks; network fetch, telemetry | Good: step-by-step; stage order is ours |
| Taste skill 2.5.0 | Company-website generator, staged inside one build | MIT, free | `npx skills add .../Leonxlnx/taste-skill --skill design-taste-frontend` | not shown | Node 22+, Chromium | Poor: aimed at marketing pages |

## Uncertain

- **WebFetch summaries.** Every web quote went through a summarising model. The statements most worth re-reading at source before relying on them: Impeccable's telemetry and `live`-mode "Apply" behaviour, Vaul's "unmaintained" line, and the Base UI default wording.
- **Dates.** WebFetch could not read last-commit dates; they come from GitHub's API `pushed_at`, which also moves on branch pushes, not only on main. Impeccable has no GitHub Releases page entry readable through WebFetch; its two release tags came from the API.
- **Star counts** differ between secondary sites and move daily; those given are the GitHub API or README values on 2026-11-05.
- **What `shadcn init` rewrites.** Not stated on the page read. It will likely modify `globals.css` and add `components.json`; check on a throwaway branch before adopting.
- **shadcn's MCP server page** (`/docs/mcp`) was not read. The CLI's dependency list includes an MCP server package.
- **Emil's skills in Claude Code.** No marketplace route found; whether `npx skills add` installs into `.claude/skills/` for Claude Code was not run (the `skills` CLI was not run, to avoid installing anything).
- **Impeccable and Paper.** Whether Impeccable's commands work from a Paper design (reached over MCP) rather than code is untested; its docs say app screens are "always built in code".
- **Impeccable's cost to us.** Whether its hooks and the `~/.impeccable/bin` download fit this shared homelab account was not tested; the engine binary's platform support was not checked.
- **Taste skill** judged only from its README; the claim that it is aimed at marketing sites is from that page.
- **Tailwind with plain-CSS alternatives.** No comparison of build size, speed or maintenance between Tailwind and CSS Modules was made; this note covers only what each tool needs.
- **Production architecture.** The Vultr server is not built; the prebuilt-binary check assumes Linux on x86_64 or arm64.

[issue]: https://github.com/healingpro/localcardboard/issues/211
[ctx7]: https://context7.com/websites/ui_shadcn
[next-css]: https://nextjs.org/docs/app/getting-started/css
[next-install]: https://nextjs.org/docs/app/getting-started/installation
[tw-next]: https://tailwindcss.com/docs/installation/framework-guides/nextjs
[tw-compat]: https://tailwindcss.com/docs/compatibility
[sh-docs]: https://ui.shadcn.com/docs
[sh-lic]: https://raw.githubusercontent.com/shadcn-ui/ui/main/LICENSE.md
[sh-next]: https://ui.shadcn.com/docs/installation/next
[sh-log]: https://ui.shadcn.com/docs/changelog
[sh-skills]: https://ui.shadcn.com/docs/skills
[sh-base]: https://ui.shadcn.com/docs/changelog/2026-07-base-ui-default
[sh-sonner]: https://ui.shadcn.com/docs/components/radix/sonner
[sh-drawer]: https://ui.shadcn.com/docs/components/radix/drawer
[gh-sonner]: https://github.com/emilkowalski/sonner
[gh-vaul]: https://github.com/emilkowalski/vaul
[gh-skills]: https://github.com/emilkowalski/skills
[gh-imp]: https://github.com/pbakaus/impeccable
[imp-site]: https://impeccable.style
[gh-taste]: https://github.com/Leonxlnx/taste-skill
