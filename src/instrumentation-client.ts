// Runs in the browser before the app's own code (Next's instrumentation-client
// convention). Development only: the motion inspector, for reviewing a
// prototype's animation (src/dev/motion-inspector/README.md). Its clock has to
// be patched before any app code saves a timer, so it loads here, synchronously,
// with require() inside the check: production builds drop the branch and never
// include the inspector.

if (process.env.NODE_ENV === "development") {
  /* eslint-disable @typescript-eslint/no-require-imports -- loaded only in development, see above */
  const { wantsMotionInspector } =
    require("./dev/motion-inspector/wants") as typeof import("./dev/motion-inspector/wants");
  if (wantsMotionInspector(window.location, window.matchMedia("(min-width: 1024px)").matches)) {
    // The clock, before the app and any animation library save their timers.
    // The root layout renders the bar once the page has hydrated (boot.tsx).
    require("./dev/motion-inspector/install");
  }
  /* eslint-enable @typescript-eslint/no-require-imports */
}
