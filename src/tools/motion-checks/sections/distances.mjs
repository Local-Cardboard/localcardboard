import {
  page,
  engine,
  wait,
  setSpeed,
  liftCard,
  liftLine,
  hoverTake,
  check,
  section,
} from "../harness.mjs";

// ================================================================ true distances at any density and zoom
section("distances", async () => {
  // Chromium reports a CSS transition's transform keyframes in device pixels: the test
  // page's 2px hover lift read as 4px at density 2, and scrubbed to 3.98px.
  const says2px = (copy) => /transform: [^\n]*\[none → translateY\(-2px\)\]/.test(copy);
  const lifted = await hoverTake();
  check(
    "a scrubbed hover lifts the card 2px, and the copy says 2px",
    Math.abs(lifted.lift - 2) < 0.25 && says2px(lifted.copy),
    `${lifted.lift.toFixed(2)}px, ${liftLine(lifted.copy)}`,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await engine(() => (document.querySelector(".cards").style.zoom = "2"));
  const zoomed = await hoverTake();
  check(
    "…and the same with CSS zoom 2 on a parent",
    Math.abs(zoomed.lift - 2) < 0.25 && says2px(zoomed.copy),
    `${zoomed.lift.toFixed(2)}px, ${liftLine(zoomed.copy)}`,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await engine(() => (document.querySelector(".cards").style.zoom = ""));
  // A live copy, slowed and frozen with no take. Inspect is on so that the frozen
  // page keeps its hover (the shield would take it).
  await page.mouse.move(5, 5);
  await engine(() => window.__motionInspector.toggleInspect());
  await setSpeed(0.1);
  await liftCard.hover();
  await wait(400); // 40ms into the 150ms lift
  await page.keyboard.press("Alt+KeyP");
  const liveLift = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check("a live copy, slowed and frozen, says 2px too", says2px(liveLift), liftLine(liveLift));
  await page.keyboard.press("Alt+KeyP");
  await setSpeed(1);
  await engine(() => window.__motionInspector.toggleInspect());
  await page.mouse.move(5, 5);
  await wait(300);
});
