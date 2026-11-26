---
status: accepted
date: Nov 25, 2026
---

# Agents look at pages with agent-browser, and Safari is checked in real Safari on Ronny's Mac

Agents open, drive and picture the site's pages with agent-browser, Vercel's browser CLI for agents. It is a global tool on the server, not a repo dependency, and the repo holds no Playwright code: `playwright-core`, `npm run motion:frames` and the search prototype's one-off check scripts are gone. The verify skill's `page` takes its picture with agent-browser, and clicks and typing go through its `snapshot -i` refs. Chromium and Firefox run on the server. A Safari check runs in real Safari on Ronny's Mac, reached through T3 Code's linked environment: Mobile Safari in the iOS Simulator (`-p ios`), or desktop Safari (`-p safari`) once that is proven. Freezing an animation at set times, motion:frames' job, is `eval` with `document.getAnimations()` (pause each, set its `currentTime`) followed by `screenshot`.

**Why:** Ronny chose it on Nov 25, 2026. Playwright's WebKit on the server is the Linux port, not Safari: no Safari toolbar, no on-screen keyboard, none of iOS's late pinch reports. agent-browser reaches real Safari, and one tool covers every engine. Measured that day:

- agent-browser 0.45.0 drives Chromium on the server, and Firefox 161 through `--config ~/.agent-browser/firefox.json`.
- On Ronny's Mac it drove real Mobile Safari in the iOS Simulator (`-p ios`, through Appium): it loaded the search prototype, tapped the search bar, filled "sol ring" and got the Sol Ring result, with screenshots.
- Desktop Safari (`-p safari`) is not yet proven: it timed out while Ronny's own Safari was open.
- Its `eval` froze CSS animations at exact times, as above.
- `diff screenshot --baseline` compares a screenshot with a saved one.

**Considered options:**

- Rejected: keeping Playwright for WebKit only. Linux WebKit isn't Safari, and Ronny chose the Mac.
- Rejected: keeping `npm run motion:frames`. agent-browser's `eval` and `screenshot` freeze and picture a frame without repo code.

The costs:

- A Safari check needs the Mac awake and on the tailnet. The server no longer has a headless WebKit to fall back on.
- On iOS, `snapshot` doesn't work, so a check selects with CSS selectors and `eval`; and `open` reports a read error even when the page loads.
- `close` leaves Appium running on the Mac. `--device` matches simulator names loosely, so the simulator needs a unique name, and `AGENT_BROWSER_IOS_UDID` is ignored.
- agent-browser's iOS page (agent-browser.dev/ios) says otherwise on four of these: that `snapshot -i` works on iOS, that `close` stops Appium, that `--device` takes a UDID, and that `AGENT_BROWSER_IOS_UDID` picks the device. Its source at commit `a67ba08` agrees with what was measured: `snapshot` needs the Chrome connection, `--device` matches by name substring (so "iPhone 17" picks "iPhone 17e"), and nothing reads the UDID variable. After an upgrade, check these four against the new release before trusting the page.
- The first iOS run builds WebDriverAgent, for about 8 minutes.
- Every command of a Safari check needs `-p ios` or `-p safari`. Without it agent-browser silently runs headless Chrome, so a check confirms the user agent.
