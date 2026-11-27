---
status: accepted
date: Oct 29, 2026
---

# Waiting after HTTP 429

After an HTTP 429, imports wait at least 30 seconds (Scryfall's lockout), or longer if `Retry-After` asks, up to 60, then retry once; a second 429 in the same job stops it until the next night, and no later request in that job is sent

**Why:**

- “Recieving [sic] an HTTP 429 response will result in your access being limited for 30 seconds.” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “It is not acceptable to ignore this error code or have your application retry the requests until you power through them” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “It is not acceptable to ignore HTTP 429 responses. You must act to reduce your application’s overages.” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “After a 429, Scryfall locks a client out for 30 seconds and doesn't allow retrying through it (decision 46).” ([`docs/architecture.md`, “6. Cross-cutting concerns”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#6-cross-cutting-concerns))

**Changes:**

- Nov 18, 2026, widened (Ronny, in chat, from that day's repo audit): a second 429 stops the whole job, not only its run. The tag import's two runs (decision 72) share one client, and after a second 429 stopped the function tag run, the art tag run still sent its first request inside the lockout. Now every later request in the job fails without being sent.
- Nov 27, 2026, widened (decision 139): a 429 from Scryfall holds every process on the machine for the same wait, a minute at most, and a run of `npm run scryfall:search` or `npm run side-by-side` is one job with one client, so a second 429 stops it.
