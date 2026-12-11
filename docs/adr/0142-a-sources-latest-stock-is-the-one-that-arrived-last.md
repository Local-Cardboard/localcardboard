# Apply shop stock by arrival time

See file dates in decision [163](0163-a-stock-arrivals-time-is-its-files-modified-time.md), last updated in decision [80](0080-last-updated-is-when-the-shops-stock-arrived.md) and stock coverage in decision [162](0162-listed-shops-with-no-stock-arrival-are-marked.md).

Deliveries from one source can be written out of order, and an empty delivery still withdraws the source’s earlier stock. Local Cardboard records arrival times, including for removed lines, so a late write cannot roll a shop back or resurrect an old copy. Across sources the latest arrival for the line wins, with a stable source order for ties.
