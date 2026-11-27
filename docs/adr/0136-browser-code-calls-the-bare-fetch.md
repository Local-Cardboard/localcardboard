---
status: accepted
date: Nov 27, 2026
---

# Lint treats every module in src as server code unless it starts with "use client", and browser code may call the bare fetch

The rule that sends server code's HTTP through `createHttpClient` covers every file in `src` except `createHttpClient`'s own module, `src/lib/http-client/index.ts`, and any module that starts with the `"use client"` directive. Such a module runs in the browser, where `createHttpClient` can't, and calls our own routes with the bare `fetch`. Every other module counts as server code: the imports and tools, a page, layout or route handler, a server action, a module a page imports and a server component. `local/restricted-globals` (`oxlint-local-rules.mjs`) reads the directive. Oxlint's `no-restricted-properties` can't, so `globalThis.fetch`, `window.fetch` and `self.fetch` are refused in browser code too, and lint's message tells browser code to call the bare `fetch`.

**Why:** Linear LOC-98, left open by LOC-64. In `src/app` and `src/components` a path can't tell server code from browser code, so the rule listed the folders and file names that hold only server code, and a server action, a module a page imports or a server component beside them went unchecked. The site is to give suggestions as the player types (`docs/architecture.md`, under containers). Next dispatches Server Actions one at a time per client (`node_modules/next/dist/docs/01-app/02-guides/server-actions.md`), so suggestions for each key pressed belong on a route handler the browser calls with `fetch`.

**Considered options:**

- Rejected: refusing `fetch` in browser code too, with a Server Action for every call from the browser. It needs no directive, but each key pressed would wait for the last one's suggestions.
- Rejected: listing server code by path, as before. New server code beside the pages would go unchecked until someone added its path.

The costs:

- Lint doesn't check what browser code fetches. A module that starts with `"use client"` could call Scryfall's API itself, against the hard rule in `AGENTS.md`, and only a reviewer would see it (LOC-119).
- A module that only browser code imports, without the directive, is refused the bare `fetch` until it starts with `"use client"`.
