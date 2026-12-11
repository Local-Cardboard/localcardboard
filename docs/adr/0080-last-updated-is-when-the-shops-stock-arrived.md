# Date stock by the shop’s latest delivery

See file dates in decision [163](0163-a-stock-arrivals-time-is-its-files-modified-time.md), replacement in decision [142](0142-a-sources-latest-stock-is-the-one-that-arrived-last.md) and stock coverage in decision [162](0162-listed-shops-with-no-stock-arrival-are-marked.md).

A shop can confirm a copy today without changing its price or count. Every line in that delivery takes the arrival time as its last update, so a player can tell how recently the shop confirmed it. Dating only changed lines would make recently confirmed stock look stale.
