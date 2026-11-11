import { page, engine, wait, hoverTake, check, section } from "../harness.mjs";

// ================================================================ values read as translate
section("values", async () => {
  // A computed matrix that is a plain move prints as its translate (#259).
  const { hoverAt } = await hoverTake();
  await engine((t) => window.__motionInspector.seek(t), hoverAt + 60); // mid-way up the 150ms lift
  const copy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const line = copy.match(/transform: [^\n]*/)?.[0] ?? "no transform in the copy";
  check(
    "a mid-move frame's copy prints the lift as translateY, with no matrix(",
    /^transform: translateY\(-[\d.]+px\) \[none → translateY\(-2px\)\]/.test(line) &&
      !copy.includes("matrix("),
    line,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await page.mouse.move(5, 5);
  await wait(300);
});
