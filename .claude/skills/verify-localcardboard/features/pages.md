# Site pages

The site has two pages today. The home screen says what Local Cardboard is and that it is coming to Tulsa. The motion test page is a development tool for the motion inspector and the deck-search icon; a production build answers 404 for it.

## Sub-features

- `page-home` shows the heading `Local Cardboard` and the coming-soon line.
- `page-motion-test` loads in development with the motion inspector's bar and the search icon demo.
- `page-missing` answers 404 for a path with no page.

## How to get to it (user POV)

- Open `/` in a browser.
- Open `/motion-test` in a browser, on a development server.
- Open any other path.

## Driving it with lcb-verify

Preconditions:

- `$V launch --web` has run, and `$V doctor` prints `dev site http://127.0.0.1:<port>` as this checkout's.

- **Home screen.** Run `$V page / home`. It prints `GET … -> 200`, and exits 0. The saved HTML contains `<h1>Local Cardboard</h1>` and `Coming soon to Tulsa`; the picture shows the heading and that line.
- **Motion test page.** Run `$V page /motion-test motion`. It prints `-> 200`. The saved HTML has the title `Motion test page`; the picture shows the test page's demos.
- **Search icon.** Run `MOTION_CHECK_URL=http://127.0.0.1:<port> npm run motion:frames -- /motion-test 'click:[role=search] input' --at=0,200,400 --out=<run folder>/evidence/icon.png`, with the port and the run folder `$V doctor` prints. The strip has three frames: the search field shows a magnifier at 0 ms and a fan of cards at 200 and 400 ms.
- **Missing page.** Run `$V page /no-such-page missing`. It prints `-> 404` and `no picture: the page didn't load`, and exits 1, which is the expected result here.

## Gotchas

- The dev site is a development build: the motion inspector's bar is on the page, and `/motion-test` exists. A production build has neither, and runs only in GitHub Actions (`docs/agents/commands.md`), so "404 in production" can't be driven here.
- A route's first load compiles it and can take many seconds. `page` waits; a hand-written `curl` with a short timeout may not.
- CSS-module class names are renamed when the page is built. Select by role, attribute or `[class*=…]`.
- The site reads no database yet. When a page does, it reads the run's database, which `launch --web` already passes to it.
- Anything a player or shop sees must match `DESIGN.md`. A picture proves the page renders, not that the design is right: Ronny judges the look.
