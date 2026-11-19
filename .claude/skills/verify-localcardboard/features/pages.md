# Site pages

The site has two pages today. The home screen says what Local Cardboard is and that it is coming to Tulsa. The motion test page is a development tool for the motion inspector and the deck-search icon; a production build answers 404 for it.

## Sub-features

- `page-home` shows the heading `Local Cardboard` and the coming-soon line.
- `page-home-motion` opens the inspector on the development home screen when requested.
- `page-motion-test` loads in development with the motion inspector's bar and the search icon demo.
- `page-missing` answers 404 for a path with no page.

## How to get to it (user POV)

- Open `/` in a browser.
- Open `/?motion` in a browser, on a development server, to show the inspector.
- Open `/motion-test` in a browser, on a development server.
- Open any other path.

## Driving it with lcb-verify

Preconditions:

- `$V launch --web` has run, and `$V doctor` prints `dev site http://127.0.0.1:<port>` as this checkout's.

- **Home screen.** Run `$V page / home`. It prints `GET … -> 200`, and exits 0. The saved HTML contains `<h1>Local Cardboard</h1>` and `Coming soon to Tulsa`; the picture shows the heading and that line.
- **Home with inspector.** Run `$V page '/?motion' home-motion`. Expect 200 and a picture with the inspector bar at the bottom.
- **Motion test page.** Run `$V page /motion-test motion`. Expect 200 and an HTML title of `Motion test page`. Open the PNG and check for the demos and the inspector bar.
- **Search icon.** Use the port and run folder from `$V doctor` in these commands. The first picture shows the resting magnifier. The second strip shows the transition after focus and the open fan at 400 ms.

  ```sh
  MOTION_CHECK_URL=http://127.0.0.1:<port> npm run motion:frames -- /motion-test --selector='[role=search]' --at=0 --out='<run folder>/evidence/icon-rest.png'
  MOTION_CHECK_URL=http://127.0.0.1:<port> npm run motion:frames -- /motion-test 'click:[role=search] input' --selector='[role=search]' --at=0,200,400 --out='<run folder>/evidence/icon-focus.png'
  ```
- **Missing page.** Run `$V page /no-such-page missing`. It prints `-> 404` and `no picture: the page didn't load`, and exits 1, which is the expected result here.

## Gotchas

- A fresh browser shows the inspector automatically on `/motion-test` and needs `?motion` to enable it on the home screen. Production builds run in GitHub Actions. This local recipe checks the development routes.
- A 200 response can still come back without a picture if the capture failed. Check that the PNG exists and open it before citing it.
- A route's first load compiles it and can take many seconds. `page` waits; a hand-written `curl` with a short timeout may not.
- CSS-module class names are renamed when the page is built. Select by role, attribute or `[class*=…]`.
- The site reads no database yet. When a page does, it reads the run's database, which `launch --web` already passes to it.
- Anything a player or shop sees must match `DESIGN.md`. A picture proves the page renders, not that the design is right: Ronny judges the look.
