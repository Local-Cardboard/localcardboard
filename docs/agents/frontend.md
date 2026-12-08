# Frontend

Read [the design rules](../../DESIGN.md) before changing anything a player or shop sees. Use the [Paper guide](design.md) for boards.

- Before writing HTML, CSS or client-side JavaScript, look the task up in Chrome's Modern Web Guidance with `npm run -s web:guidance -- search "<words>"`, then `retrieve <id>`. Never use the package's own `npx` command, which downloads the latest release and sends each query to Google. A guide decides only what these sources leave open, in this order:
  - **Components:** shadcn/ui, then ui-sdk (decision 89).
  - **Looks:** `DESIGN.md`.
  - **Motion:** when installed, the transitions.dev skills (`transitions-dev` and `transitions-polish` from [Jakubantalik/transitions.dev](https://github.com/Jakubantalik/transitions.dev), plus `transitions-pro` from the `transitions-dev` CLI). Emil Kowalski's `choreograph` and `gestures` ([emilkowalski/skills](https://github.com/emilkowalski/skills)) cover what those leave out, and lose to them where they disagree.
  - **Phones:** Emil's `mobile-native` ([emilkowalski/skills](https://github.com/emilkowalski/skills)), within the browser floor below.
  - **What `DESIGN.md` leaves open:** when installed, Emil's `surfaces`, `typography`, `ui-polish` and `touch-and-accessibility`, with `ui-review` to review a change (from Ronny's private skill archive). They advise and never fill a key `DESIGN.md` marks **Not decided**. On colour, decision 128 and `better-colors` ([jakubkrehel/skills](https://github.com/jakubkrehel/skills)) win over them.
  - **Animation speed:** `animation-performance` ([emilkowalski/skills](https://github.com/emilkowalski/skills)).
- For a component shadcn lacks, read `node_modules/@ui-sdk/react/docs/llms.txt`.
- Support Safari 16.4, Chrome 111 and Firefox 128 and later (decision 91). Use Baseline Widely available features freely. Use Newly available features only as enhancements the page works without. Avoid features only one browser supports.
- For Next.js APIs, read the guides shipped with the installed version in `node_modules/next/dist/docs/`.
