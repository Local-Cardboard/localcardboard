---
status: accepted
date: Nov 27, 2026
---

# Lint treats every module in src as server code unless it starts with "use client", and browser code may call our own routes with the bare fetch

The rule that sends server code's HTTP through `createHttpClient` covers every file in `src` except `createHttpClient`'s own module, `src/lib/http-client/index.ts`, and any module that starts with the `"use client"` directive. Such a module runs in the browser, where `createHttpClient` can't, and calls our own routes with the bare `fetch`: lint allows there a call whose address is a string or template literal that starts with one slash and a path, such as `fetch("/api/suggest")`. It refuses any other address there, so browser code can't call Scryfall's API or MTGJSON itself, and any other use of `fetch`. Every other module counts as server code: the imports and tools, a page, layout or route handler, a server action, a module a page imports and a server component. `local/restricted-globals` (`oxlint-local-rules.mjs`) reads the directive, and finds `fetch` bare or taken from a global object: `globalThis`, `window`, `self` or Node's `global`, a chain of them such as `window.window`, destructuring, a `const` that keeps one, and a `?:`, `??` or `||` whose every side is the same one. It refuses three other ways the browser sends a request, `XMLHttpRequest`, `EventSource` and `navigator.sendBeacon`, in all of `src`, found the same ways: they could send it anywhere. Scryfall and MTGJSON don't take a `WebSocket`.

**Why:** Linear LOC-98, left open by LOC-64. In `src/app` and `src/components` a path can't tell server code from browser code, so the rule listed the folders and file names that hold only server code, and a server action, a module a page imports or a server component beside them went unchecked. The site is to give suggestions as the player types (`docs/architecture.md`, under containers). Next dispatches Server Actions one at a time per client (`node_modules/next/dist/docs/01-app/02-guides/server-actions.md`), so suggestions for each key pressed belong on a route handler the browser calls with `fetch`.

**Considered options:**

- Rejected: refusing `fetch` in browser code too, with a Server Action for every call from the browser. It needs no directive, but each key pressed would wait for the last one's suggestions.
- Rejected: listing server code by path, as before. New server code beside the pages would go unchecked until someone added its path.

The costs:

- Browser code spells out the start of each address it fetches: `fetch(url)` is refused even when `url` is one of our own routes.
- A global object that reaches code other than as a `const`'s whole value (a `let`, a function's argument, an import from another module, or one side of a choice whose other side is another value, such as `cached ?? window`) gets past lint, and only a reviewer would see it. Lint can't tell whether such a choice ever holds the global object, and following it would report code that never uses it.
- Browser code can't open an `EventSource` or send a beacon even to our own routes: it calls them with `fetch`.
- A module that only browser code imports, without the directive, is refused the bare `fetch` until it starts with `"use client"`.

**Changes:**

- Nov 27, 2026, narrowed (LOC-118, LOC-119): browser code's bare `fetch` must name one of our own routes, and `local/restricted-globals` finds `fetch` taken from any global object. Until then Oxlint's `no-restricted-properties` refused `globalThis.fetch`, `window.fetch` and `self.fetch` alone, so `global.fetch` and `window.window.fetch` got past it, and lint didn't check what browser code fetched.
- Nov 27, 2026, narrowed (LOC-125, LOC-126): `local/restricted-globals` refuses `XMLHttpRequest`, `EventSource` and `navigator.sendBeacon` in all of `src` too, and follows a `const` that keeps a global object. Until then browser code could send a request anywhere with those three, and `const g = globalThis; g.fetch(…)` got past lint.
- Nov 27, 2026, narrowed (LOC-135): `local/restricted-globals` follows a `?:` whose two branches, or a `??` or `||` whose two sides, are the same global object or the same member of one, such as `typeof window === "undefined" ? global : window`. Until then code that picks its global object that way, as code run on both the server and in the browser often does, got past lint.
