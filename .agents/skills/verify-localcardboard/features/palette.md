# Search palette

The home screen at `/` still says only that Local Cardboard is coming to Tulsa. Search is in a prototype of the home screen at `/prototypes/landing`. Its search palette suggests card names as the player types. Choosing a card shows its printings, split into those in stock and those with no stock. It also shows the shops in the search area that have the selected printing, with shop price, finish, condition, copies and distance. The search area starts at 25 miles around downtown Tulsa. The palette's Sets and Shops tabs find sets and shops by name.

## Sub-features

- `page-home` shows the home screen's heading and coming-soon line.
- `palette-open` opens the palette from the search field, the `/` key, `Control+K` and each card tile.
- `palette-suggest` lists card names under `Search results` while the player types, from `/api/suggest`.
- `palette-printings` shows a chosen card's printings, in stock and with no stock, and the shops in the search area that have the selected printing.
- `palette-back` returns from the printings to the suggestions.
- `palette-clear` empties the field.
- `palette-shops` finds shops by name in the Shops tab.
- `palette-sets` finds sets by name or code in the Sets tab.
- `palette-recent` seeds `Recently viewed` with Lightning Bolt, a `t:goblin c:r` search and Sol Ring on a first visit.
- `palette-fallback` keeps suggesting names while the search daemon is down.

## How to get to it (user POV)

- Open `/` for the home screen.
- Open `/prototypes/landing` and choose the `Search for a card` field.
- Press `/` or `Control+K` while focus is outside a text field.
- Choose a card tile under `Explore cards`, such as `Search for Sol Ring`.

## Driving it with lcb-verify

Preconditions:

- `$V launch --daemon --web` has run, and `$V doctor` exits 0 with `searching on daemon` and a `browser` line that names agent-browser's version.
- `$V daemon` reports the served count before the journey. Call it A.
- Read `<port>` from doctor's `dev site` line and `<run folder>` from its `run folder` line.

- **Home screen.** Run `$V page / home`. Expect `GET http://127.0.0.1:<port>/ -> 200`, exit 0, and an HTML file that contains `<h1 class="font-heading">Local Cardboard</h1>` and `Coming soon to Tulsa`. Open the picture. It shows the heading and that line.
- **Prototype home screen.** Run `$V browser open '/prototypes/landing?recent=none'`. Expect `✓ Local Cardboard`. Run `$V shot landing`. The accessibility tree has `heading "Explore cards"`, `button "Search for Lightning Bolt"` and `button "Search for a card"`, and the picture shows six card images and the shops.
- **Open from the field.** Run `$V browser find role button click --name "Search for a card"`. Expect `✓ Done`. Run `$V browser wait '[role=dialog]'`.
- **Suggestions.** Run `$V browser find role combobox fill lightn`, then `$V browser wait --text "Search results"`. Run `$V shot palette-lightn`. The tree has `listbox "Suggestions"`, a `group "Search results"`, and options that include `"Lightning Bolt"` and `"Lightning Greaves"`. The `browser` evidence files around the fill count at least 1 request on their `search daemon:` lines.
- **Printings and shops.** Run `$V browser find role option click --name "Lightning Bolt" --exact`, then `$V browser wait --text "In stock"`. Run `$V shot bolt-printings`. The tree has `button "Back to search"`, `combobox "Filter Lightning Bolt printings by set or artist"`, `tab "In stock <n>"`, `tab "No stock <m>"`, one `gridcell` per printing, and one button per shop, such as `button "Dragonslayer Games $7.58 Foil · NM · 1 copy · 5.5 mi"`.
- **Stored stock agrees.** Read the selected gridcell's set name and number from the tree, such as `gridcell "Secret Lair Drop #86, Alexis Ziritt, foil" [selected`. Run `$V sql bolt-printing-stock "SELECT s.name, l.finish, l.condition, l.quantity, l.shop_price, round((ST_Distance(s.location, ST_MakePoint(-95.9928, 36.154)::geography) / 1609.344)::numeric, 1) AS miles FROM stock_line l JOIN shop s ON s.id = l.shop_id JOIN card_printing p ON p.scryfall_id = l.scryfall_id JOIN card_set c ON c.code = p.set_code WHERE p.name = 'Lightning Bolt' AND c.name = '<set name>' AND p.collector_number = '<number>' AND l.in_stock AND s.listed ORDER BY miles"`. The rows within 25 miles are the shop buttons, with the same shop price, finish, condition, copies and distance.
- **Back to search.** Run `$V browser find text "Back to search" click --exact`, then `$V browser wait --text "Search results"`. The suggestions for `lightn` show again. Pressing Escape in the printings goes back too.
- **Clear.** Run `$V browser find role button click --name "Clear search"`. Run `$V browser get value '[role=combobox]'`. Expect an empty line.
- **Shops tab.** Run `$V browser find text Shops click --exact`, then `$V browser find role combobox fill trade` and `$V browser wait --text "Trade Routes"`. Run `$V shot palette-shops`. The tree has `tab "Shops" [selected` and `option "Trade Routes Tulsa, OK"`.
- **Sets tab.** Run `$V browser find text Sets click --exact`, then `$V browser find role combobox fill blb` and `$V browser wait --text "Bloomburrow"`. Run `$V shot palette-sets`. The first option is `option "Bloomburrow BLB"`.
- **Keyboard.** Run `$V browser press Escape`, then `$V browser wait --fn "!document.querySelector('[role=dialog]')"`, which prints `true` once the dialog has closed. Run `$V browser press /`, then `$V browser wait '[role=dialog]'`. Run `$V shot palette-keyboard`. The tree has `dialog "Search"` with an empty `combobox`.
- **Card tile.** Run `$V browser open '/prototypes/landing?recent=none'`, then `$V browser find role button click --name "Search for Sol Ring"` and `$V browser wait --text "Search results"`. Run `$V shot palette-sol-ring`. The combobox holds `Sol Ring`, and the selected option is `"Sol Ring"`.
- **Recently viewed.** Run `$V browser eval 'localStorage.clear()'`, then `$V browser open /prototypes/landing`. Run `$V browser find role button click --name "Search for a card"`, then `$V browser wait --text "Recently viewed"` and `$V shot palette-recent`. The tree has `group "Recently viewed"` with options `"Lightning Bolt"`, `"t:goblin c:r"` and `"Sol Ring"`.
- **Daemon count.** Run `$V daemon` and call the served count B. B minus A minus 1 is at least 1 and `web.log` has no fallback warning, which shows the daemon supplied the palette's suggestions.
- **Suggestions on Postgres.** Run `$V daemon stop`. With the palette still open, run `$V browser find role combobox fill counterspe`, then `$V browser wait --text "Search results"` and `$V shot palette-postgres`. The tree has `option "Counterspell"`. Run `$V run site-warning -- grep -n 'Postgres answers instead' <run folder>/web.log`. Expect a `can't reach the search daemon` line from this step, unless the site warned less than a minute before. Run `$V daemon start` to put the baseline back.

## Gotchas

- Open `/prototypes/landing?recent=none` for the journey. Without it, a first visit asks for Lightning Bolt and Sol Ring to seed `Recently viewed`, and `Lightning Bolt` then shows in two groups.
- `find role tab click --name Shops` and `find role button click --name "Back to search"` fail with `covered by <::after>`, because the tabs and the back button have a larger click area drawn over them. Use `find text Shops click --exact` and `find text "Back to search" click --exact`.
- `wait --text` matches the whole page, including the card tiles and shops behind the palette. Wait for text that shows only in the palette, such as `Search results`, `In stock` or a shop missing from the home screen's shop list, like `Trade Routes`.
- The printings, stock and shops in the palette, and the card tiles, come from Postgres. Only the suggestions go to the daemon.
- The search area starts at 25 miles around downtown Tulsa (`36.154,-95.9928`). The `Search area: within 25 miles of Tulsa` button changes it to 10 or 50 miles or anywhere. A shop outside the area never shows in a printing's shop list.
- The browser caches `/api/suggest` answers for an hour. Type a new name to make the page ask the site again, such as after `$V daemon stop` for the fallback.
- Pressing Enter on search syntax only puts the text in the search field. The prototype runs no full search yet.
- The dev site compiles a route on its first request, which can take seconds. The `wait` steps cover that.
- A picture proves the page renders, not that the design is right. Ronny judges the look against `DESIGN.md`.
