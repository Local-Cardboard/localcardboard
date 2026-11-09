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
  if (wantsMotionInspector(window.location)) {
    // Order matters: agentation first, so its own toolbar keeps real timers;
    // then the clock, before the app and any animation library save theirs.
    require("agentation");
    require("./dev/motion-inspector/install");
    const { mountWhenLoaded } =
      require("./dev/motion-inspector/boot") as typeof import("./dev/motion-inspector/boot");
    mountWhenLoaded();
  }
  /* eslint-enable @typescript-eslint/no-require-imports */
}
