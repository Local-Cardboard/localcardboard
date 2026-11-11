import { engine, wait, check, section } from "../harness.mjs";

// ================================================================ the virtual timers behave like the browser's (#272)
section("timers", async () => {
  const result = await engine(() => {
    const mi = window.__motionInspector;
    mi.freeze();
    let runs = 0;
    let windowThis = false;
    let ranOnce = 0;
    // Capped, so a step that wrongly runs it again can't hang the page this check runs on.
    const again = function () {
      windowThis = this === window;
      if (++runs < 50) setTimeout(again, 0);
    };
    setTimeout(again, 0);
    setTimeout(() => ranOnce++, 0);
    mi.stepFrozen();
    const afterOne = { runs, ranOnce, windowThis };
    mi.stepFrozen();
    const afterTwo = runs;
    mi.unfreeze();
    return { afterOne, afterTwo };
  });
  check(
    "a frozen step runs a timer that sets itself again once, and the next step runs it again",
    result.afterOne.runs === 1 && result.afterOne.ranOnce === 1 && result.afterTwo === 2,
    JSON.stringify(result),
  );
  check("a timer's callback gets window as this", result.afterOne.windowThis);
  await wait(500); // let the capped chain run out (the browser spaces nested timers 4ms apart)
  await engine(() => {
    window.__motionInspector.freeze();
    for (let i = 0; i < 3000; i++) Date.now();
    window.__motionInspector.unfreeze();
  });
  const drift = await engine(
    () =>
      new Promise((resolve) => {
        const d0 = Date.now();
        const p0 = performance.now();
        setTimeout(() => resolve({ date: Date.now() - d0, perf: performance.now() - p0 }), 400);
      }),
  );
  check(
    "Date.now moves with performance.now after being called while frozen",
    Math.abs(drift.date - drift.perf) < 50 && drift.date > 300,
    JSON.stringify(drift),
  );
  const atOnce = await engine(
    () =>
      new Promise((resolve) => {
        let fired = 0;
        setTimeout(() => fired++, Infinity);
        setTimeout(() => fired++, 2 ** 31);
        setTimeout(() => resolve(fired), 100);
      }),
  );
  check("a delay of Infinity or 2³¹ms fires at once", atOnce === 2, `${atOnce} of 2 fired`);
});
