# Check Safari behaviour in real Mobile Safari

WebKit on Linux lacked the Safari toolbar, iOS keyboard and gesture timing that affected the mobile screens. Agents use agent-browser across browser engines and check Safari on the Mac’s iOS Simulator. This trades local headless WebKit availability for observations from the browser players use.

## Considered Options

The earlier plan deferred Playwright until the first UI milestone. Keeping its Linux WebKit runner would still leave the iOS behaviours untested, and the frame-capture script duplicated work the browser tool can do.
