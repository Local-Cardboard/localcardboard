---
status: accepted
date: Nov 25, 2026
---

# Moxfield calls go through a transport of their own, on Node's https module with no ALPN

Every call to Moxfield goes through one transport module of its own, `src/lib/http-client/moxfield.ts`, apart from `createHttpClient` in `src/lib/http-client/index.ts`, which keeps Scryfall and MTGJSON and refuses a Moxfield address. The transport sends with Node's `https` module, with `agent: false` and no ALPN extension in its TLS hello, and never with `fetch`. It sets the user-agent Moxfield issued us, read from the server's `MOXFIELD_USER_AGENT`, and refuses to send without it; that user-agent never reaches the Scryfall and MTGJSON client, and our public one never reaches Moxfield. It asks for `Accept-Encoding: gzip, deflate, br`, gives each call 5 seconds from start to last byte, follows no redirect and never retries. It stops reading a body past a cap that depends on the body's encoding (4 MiB compressed, 10 MiB plain), and decodes with zlib's one-shot asynchronous calls and their `maxOutputLength` of 10 MiB. Lint bans Node's network modules outside the transports, this one and Scryfall's (decision 139), and this transport's module outside it and its one caller, `getMoxfieldDeck` in `src/lib/moxfield/deck.ts`, in the import scripts' folder too, and `test/moxfield-fences.test.ts` reads the source to check the same fences.

**Why:**

- Moxfield's terms: the user-agent is secret and never shared, and more than one call a second bans our server's address and revokes the user-agent (Nov 6, 2026, `docs/architecture.md` §6). A call without the user-agent must never be sent (Ronny, Nov 24, 2026). So the user-agent lives in one module that cannot send without it.
- Cloudflare blocked all four requests from a client whose hello carries ALPN, `fetch` among them, and let all twelve without it through (`docs/research/moxfield-api.md`, "What Cloudflare blocks", 16 requests on Nov 24, 2026). `fetch` runs on undici, which sets ALPN on every TLS connection after the caller's options, so no option removes it.
- `fetch` sends a request again by itself after a 421, a few milliseconds later, and its caller sees one call (measured on a local server, Nov 24, 2026). A second request inside one second is the one thing the terms forbid.
- An agent keeps TLS sessions, and its second hello adds a `pre_shared_key` extension that no request to Moxfield has tested. `agent: false` keeps every hello the one that was tested (measured, `hello-second-connection.mjs`).
- `createHttpClient` retries, follows redirects through `fetch` and sets our public user-agent (`src/lib/http-client.ts`). Bending it to Moxfield's rules would give one module two secrets and two sets of rules.
- A deck's JSON is 120 KB to 1.6 MB plain and 13 KB to 150 KB in Brotli (three decks, Nov 24, 2026), so the caps leave room. A 329-byte Brotli body that decodes to 200 MB came out whole from `createBrotliDecompress` with `maxOutputLength` set, and the one-shot `brotliDecompress` refused it in 27 ms (Node 24.22.1, measured Nov 25, 2026).
- Oxlint's override for the import scripts sets its own `no-restricted-imports` and so replaces the top-level one there (`oxlint.config.ts`). A ban on Node's network modules has to be spread into that override as well, and the source-text test catches what a lint rule's shape can miss.

**Considered options:**

- Rejected: `fetch` with an undici dispatcher that opens the TLS socket itself. R11 passed that way, but it needs undici as a dependency of its own (the repo has it only through `shadcn`), and `fetch` would still resend after a 421.
- Rejected: one HTTP client with a Moxfield mode. One mistake in the mode would send the secret user-agent to Scryfall, or ours to Moxfield.
- Rejected: decoding Brotli as a stream with a byte count. Node's stream ignores `maxOutputLength`, so the count is the only guard, and it runs on the event loop.

The costs:

- The transport's TLS hello is tested on this server only. The production server is not built, so the hello needs a check from there, on its Node binary, before the import relies on it (`docs/research/moxfield-api.md`, "Not tested").
- If Cloudflare starts to judge another part of the hello, the transport is blocked and players fall back to pasting a deck list (decision 126).

**Changes:**

- Nov 27, 2026 (Linear LOC-172): Scryfall's requests got a transport of their own on Node's `http` and `https` modules, for the same resend after a 421 (decision 139), so lint allows Node's network modules there too; it still may not import this transport.
