---
status: accepted
date: Nov 29, 2026
---

# A source's latest stock for a shop is the one that arrived last

A shop's stock from one source replaces the source's earlier stock only when it arrived later, as its arrival time says, whatever order the writes come in (`writeShopStock` in `src/db/stock.ts`). A stock that arrived earlier changes nothing, its new lines included, and the write comes back `stale`. An empty stock counts the same: it deletes the source's lines, and its arrival time is kept in `stock_arrival`, so an earlier stock can't bring them back. A stock that arrived at the same time as the source's latest changes nothing when its lines are the same as stored (in any order, its shop prices rounded to the cent) and comes back `unchanged`. With other lines it fails, and nothing changes. A stock still takes over a line another source holds for the same copies, as before: the line belongs to the stock that listed it and arrived last, and at the same arrival time to the source whose name comes first in byte order. A stock that arrived before the line's holder leaves it alone. When the holder's later stock drops the line, `dropped_stock_line` keeps the copies with the source and arrival time of the stock that last listed them. A stock that arrived before that one can't bring the line back. One that arrived after it can. A write locks its own shop's row and lines, as before, so no shop's write waits for another's. Stock written before this decision is taken as each source's latest, with its lines' last updated as the arrival time. A stock that had no lines left no row, so it left no time, and a line dropped before this decision left no mark.

**Why:**

- Ronny, Nov 29, 2026, 9:32 AM CT, in the invariant audit thread: "your recommendation on all 4. Land them". For late stock, the recommendation was the newer complete stock for each shop and source, an empty one moving the time on too (D1 in the audit's repair plan). The brief for this change, from that thread, set the rules for equal arrival times and for lines two sources list.
- The audit wrote two copies that arrived Nov 2, then one copy that arrived Nov 1, from one source, and the card's stock showed one copy, last updated Nov 1. A stock delivered late rolled the shop back, and moved last updated backwards, against decision 80. `test/stock.test.ts` writes it in both orders, and both keep the two copies.
- Ronny's ruling of Nov 26 on LCB-18 stands in part: one live source per shop at a time, a newer source takes a line over, and a line its holder drops is deleted, not handed back to the source before it. It also said "newer" means written later, with an arrival-time check only once a shop may have two live sources. The audit's witness needs only one source, so the check comes now, and "newer" means arrived later between sources too, which keeps the result the same in either order of writing.
- An equal arrival time from one source means a stock sent twice. The same lines are a repeat and need no change. Other lines mean two stocks claim the same moment, and neither can be preferred. Between two sources, keeping the line already there would depend on which was written first. The order of source names doesn't.
- Each stock's digest is a SHA-256 of its lines as stored, so a repeat is recognised even when another source holds some of its lines. Comparing with the source's stored lines alone would miss those lines.

**Considered options:**

- Rejected: keep the order of writing (trunk until now, and LCB-18's description). A late stock replaces a newer one.
- Rejected: refuse a stale stock with an error. A stock delivered late is expected, and the source's latest stock already says more. Decision 34 skips a stale Scryfall file the same way.
- Rejected: keep the arrival time only on the stock lines. An empty stock leaves no line to carry it.
- Rejected: hand a dropped line back to the source that listed it before. Ronny ruled against it on Nov 26.
- Rejected: no mark for a dropped line. A stock from the line's earlier source that arrived before the one that took the line over would bring the line back, though written earlier it wouldn't have.
- Not done: a stale stock leaves no mark either. Written before the source's later stock, it could have left one, so a stock from another source that arrived before it can end differently in the two orders.
- Not done: removing marks. One is kept for each line a source drops and doesn't list again, so the table grows with a shop's turnover, never past the copies the shop has ever listed. Revisit if it outgrows the stock table.
