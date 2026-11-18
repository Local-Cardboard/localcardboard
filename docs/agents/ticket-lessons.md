# Ticket lessons

For the session that cuts a spec into tickets. Each line is a constraint that earlier tickets showed, with the tickets that showed it. The cut is ready to publish when every line holds for every ticket.

- Every word a ticket's example searches use works on the spec's base, or is built by that ticket or by one of its blockers (#120).
- A behaviour an earlier ticket already delivers is folded into that ticket (#121).
- Every card a ticket names is found in `localcardboard`, and every count of our own card data it cites is the result of a query run there (#63, #80).
- A count for a lookup column that a search word reads is compared with that word on Scryfall, and the ticket explains any gap (#81).
- Two tickets that each add a migration have a blocking edge between them (#65, #66).
