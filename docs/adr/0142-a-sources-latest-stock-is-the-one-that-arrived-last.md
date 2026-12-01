# Apply shop stock by arrival time

Deliveries from one source can be written out of order, and an empty delivery still withdraws the source’s earlier stock. Local Cardboard records arrival times, including for removed lines, so a late write cannot roll a shop back or resurrect an old copy. Across sources the latest arrival for the line wins, with a stable source order for ties.
