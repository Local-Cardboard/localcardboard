---
status: accepted
date: Nov 25, 2026
---

# A player can check a public or an unlisted Moxfield deck, and only a POST spends a Moxfield call

A player can check a public or an unlisted Moxfield deck. Neither is cached, and no log line holds its id or its address. A private deck answers 404 as a missing one does, and the player is told to paste the deck list instead. On the site, only an incoming POST may spend a Moxfield call, and that POST is a Server Action the player submits. The one call from outside the site is the deck command a developer runs by hand on their own machine. A GET request, a page render, a prefetch or a crawler never does. Checking a deck has two stages that share one deck list shape. The first turns a Moxfield link into a deck list, or pasted text into one with no call at all, and hands it to the player's page. The second checks a deck list against the counted shops' stock, and runs again by itself, with no Moxfield call, when the player turns a board on or off, asks for exact printings or changes the search area.

**Why:**

- Ronny wants players to check their own unlisted decks, which we never save or log (Nov 24, 2026). Moxfield returns an unlisted deck whole to a caller with its link, and a private deck as the same 404 as a deck that does not exist (`docs/research/moxfield-api.md`, R15 and R16).
- Players hold no accounts and we keep no player data at rest (`docs/architecture.md` §6, Privacy). A deck's id and address are the player's, so they stay out of logs too.
- One call a second is shared by every player (decision 125). A browser prefetches links, a chat app unfurls one, and a crawler follows it, each with a GET and without a player asking. Any of them on a GET that calls Moxfield would spend the budget, and could push us past the limit Moxfield's terms set.
- With the stages apart, a deck costs one call however often the player changes what counts. A Moxfield deck is 120 KB to 1.6 MB (`docs/research/moxfield-api.md`), and the deck list the page keeps is a small part of it.
- The second stage gets its deck list back from the browser, so it reads it again with the same shape check as the first, and trusts nothing else in it.

**Considered options:**

- Rejected: public decks only. An unlisted deck is open to anyone with its link already, and Ronny wants them.
- Rejected: one GET address per deck, such as a page with the deck's id in it. It can be prefetched, unfurled or crawled.
- Rejected: one POST that reads the deck and checks it together. Every change the player makes would spend another call.
- Rejected: keeping the deck on the server between the stages. It stores a player's deck, which no-store and decision 125 rule out.

The costs:

- A checked deck has no address to share or bookmark. Sharing one means sharing the Moxfield link.
- The deck list rides in the player's page between the stages, and the player can change it. That changes only their own check.
