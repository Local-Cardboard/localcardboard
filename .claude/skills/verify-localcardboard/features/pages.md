# Site pages

The home screen says what Local Cardboard is and that it is coming to Tulsa.

## Sub-features

- `page-home` shows the heading `Local Cardboard` and the coming-soon line.
- `page-missing` answers 404 for a path with no page.

## How to get to it (user POV)

- Open `/` in a browser.
- Open any other path.

## Driving it with lcb-verify

Preconditions:

- `$V launch --web` has run, and `$V doctor` prints `dev site http://127.0.0.1:<port>` as this checkout's.

- **Home screen.** Run `$V page / home`. It prints `GET … -> 200`, and exits 0. The saved HTML contains `<h1>Local Cardboard</h1>` and `Coming soon to Tulsa`; the picture shows the heading and that line.
- **Missing page.** Run `$V page /no-such-page missing`. It prints `-> 404` and `picture in …/<n>-missing.png`, and exits 1, which is the expected result here. The saved HTML contains `This page could not be found`; the picture shows `404` and that line.

## Gotchas

- Production builds run in GitHub Actions. This local recipe checks the development routes.
- A 200 response can still come back without a picture if the capture failed. Check that the PNG exists and open it before citing it.
- A route's first load compiles it and can take many seconds. `page` waits; a hand-written `curl` with a short timeout may not.
- CSS-module class names are renamed when the page is built. Select by role, attribute or `[class*=…]`.
- The site reads no database yet. When a page does, it reads the run's database, which `launch --web` already passes to it.
- Anything a player or shop sees must match `DESIGN.md`. A picture proves the page renders, not that the design is right: Ronny judges the look.
