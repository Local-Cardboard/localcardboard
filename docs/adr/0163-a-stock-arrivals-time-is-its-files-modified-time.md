# A stock arrival's time is its file's modified time

See last updated in decision [80](0080-last-updated-is-when-the-shops-stock-arrived.md), replacement in decision [142](0142-a-sources-latest-stock-is-the-one-that-arrived-last.md) and stock coverage in decision [162](0162-listed-shops-with-no-stock-arrival-are-marked.md).

`npm run import:stock` dates a shop's stock arrival by the modified time of the file it loads. That time goes on every stock line the file lists as last updated, on the shop's stock arrival and on the import run's file date. A file no newer than the last one loaded for that shop is logged unchanged and not read. A file modified in the future is refused, so a machine whose clock runs ahead cannot date stock past now. `--force` skips only the test against the last file loaded, and an older arrival is still refused (decision 142). Ronny chose this on Dec 9, 2026.

## Considered Options

- **The time we load the file, with its sha256 to tell a repeat apart.** A plain copy of an old file would not look fresh. But a file loaded late would look newer than the shop's list was.

## Consequences

- Copy a shop's file with `cp -p`. A plain copy gets a new modified time, and players then see that time as last updated, even when the list is older.
- Unpacking an archive keeps the old modified time, so last updated shows that old time.
- To load the same file again as a new arrival, touch it.
