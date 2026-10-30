---
status: accepted
date: Oct 29, 2026
---

# Waiting after HTTP 429

After an HTTP 429, imports wait at least 30 seconds (Scryfall's lockout), or longer if `Retry-After` asks, up to 60, then retry once; a second 429 in the same run stops it until the next night

**Why:**

- “Recieving [sic] an HTTP 429 response will result in your access being limited for 30 seconds.” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “It is not acceptable to ignore this error code or have your application retry the requests until you power through them” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “It is not acceptable to ignore HTTP 429 responses. You must act to reduce your application’s overages.” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “After a 429, Scryfall locks a client out for 30 seconds and doesn't allow retrying through it (decision 46).” ([`docs/architecture.md`, “6. Cross-cutting concerns”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#6-cross-cutting-concerns))
