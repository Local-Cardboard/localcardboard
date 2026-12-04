# Site pages

The home screen says what Local Cardboard is and that it is coming to Tulsa. The site runs as a development server, or as a production build served on its own.

## Sub-features

- `page-home` shows the heading `Local Cardboard` and the coming-soon line.
- `page-missing` answers 404 for a path with no page.
- `page-build` builds the site for production, and serves that build.

## How to get to it (user POV)

- Open `/` in a browser.
- Open any other path.
- Run `npm run build`, then `npm run start -- -H 127.0.0.1 -p <port>` and open the same paths.

## Driving it with lcb-verify

Preconditions:

- `$V launch --web` has run, and `$V doctor` prints `dev site http://127.0.0.1:<port>` as this checkout's. The production build needs only `$V launch`.

- **Home screen.** Run `$V page / home`. It prints `GET … -> 200`, and exits 0. The saved HTML contains `<h1 class="font-heading">Local Cardboard</h1>` and `Coming soon to Tulsa`; the picture shows the heading and that line.
- **Missing page.** Run `$V page /no-such-page missing`. It prints `-> 404` and `picture in …/<n>-missing.png`, and exits 1, which is the expected result here. The saved HTML contains `This page could not be found`; the picture shows `404` and that line.
- **Production build.** Run `$V run build -- npm run -s build`. Exit code 0, `✓ Compiled successfully`, and a route list with `○ /` and `○ /_not-found`, both prerendered as static content, and `ƒ /api/suggest`, answered on demand.
- **Serve the build.** Pick a free port from 3100 to 3199, one `ss -ltn 'sport = :<port>'` lists nothing for, such as 3190. Run `$V run start -- sh -c 'setsid npm run -s start -- -H 127.0.0.1 -p 3190 & pid=$!; curl -s --retry 15 --retry-connrefused --retry-delay 1 -o /dev/null -w "/ %{http_code}\n" http://127.0.0.1:3190/; curl -s http://127.0.0.1:3190/ | grep -Fo "<h1 class=\"font-heading\">Local Cardboard</h1>"; curl -s -o /dev/null -w "/no-such-page %{http_code}\n" http://127.0.0.1:3190/no-such-page; kill -- -$pid; wait $pid'`. Expect `/ 200`, `<h1 class="font-heading">Local Cardboard</h1>` and `/no-such-page 404`, then exit code 143: the server stopping on the signal the step sends. Afterwards `ss -ltn 'sport = :3190'` lists nothing.

## Gotchas

- CI builds the site too. The production build recipe proves the build serves the same pages locally.
- `npm run start` listens on 127.0.0.1 only, from its `-H 127.0.0.1` in `package.json`. Pass a port other than 3000, which is the dev site Ronny looks at.
- Stopping npm alone leaves the production server running. The recipe starts it in a process group of its own (`setsid`) and stops that whole group, never a process by its port, which could be another run's.
- A 200 response can still come back without a picture if the capture failed. Check that the PNG exists and open it before citing it.
- A route's first load compiles it and can take many seconds. `page` waits; a hand-written `curl` with a short timeout may not.
- CSS-module class names are renamed when the page is built. Select by role, attribute or `[class*=…]`.
- No page reads the database yet. `/api/suggest` does ([Card search](./search.md)): it reads the run's database, which `launch --web` passes to the dev site. A production build reads the database `DATABASE_URL` names when `npm run start` runs, so start it with `eval "$($V env)"` or through `$V run`.
- Anything a player or shop sees must match `DESIGN.md`. A picture proves the page renders, not that the design is right: Ronny judges the look.
