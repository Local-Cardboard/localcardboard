import { context, page, engine, wait, check, section } from "../harness.mjs";

// ================================================================ a stopped take lets go of the page's animations
section("take-cleanup", async () => {
  // The listeners takes put on a long-lived script animation, counted after three takes.
  const cdp = await context.newCDPSession(page);
  await engine(() => {
    window.__endless = document
      .querySelector(".card")
      .animate([{ outlineColor: "transparent" }, { outlineColor: "transparent" }], {
        duration: 1000,
        iterations: Infinity,
      });
  });
  const listenersOnEndless = async () => {
    const { result } = await cdp.send("Runtime.evaluate", { expression: "window.__endless" });
    const { listeners } = await cdp.send("DOMDebugger.getEventListeners", {
      objectId: result.objectId,
    });
    return listeners.filter((l) => ["finish", "cancel", "remove"].includes(l.type)).length;
  };
  for (let i = 0; i < 3; i++) {
    await engine(() => window.__motionInspector.startRecording());
    await wait(200);
    await engine(() => window.__motionInspector.stopRecording());
    await wait(100);
    await engine(() => window.__motionInspector.exitReplay());
    await wait(100);
  }
  const left = await listenersOnEndless();
  await engine(() => window.__endless.cancel());
  await cdp.detach();
  check(
    "a stopped take leaves no listeners on the page's animations",
    left === 0,
    `${left} listeners`,
  );
});
