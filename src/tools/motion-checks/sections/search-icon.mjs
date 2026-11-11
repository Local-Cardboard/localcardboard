import { page, wait, setSpeed, check, section, BASE, TEST_PAGE } from "../harness.mjs";

// ================================================================ the search bar's icon on a slowed page (/preview)
section("search-icon", async () => {
  // The deck finishes the shuffle it is in before it takes a new state. On a slowed
  // page that wait was counted slow twice (16× at 0.25×), so the icon switched in
  // a later run, or long after a single run ended. Watched every real frame.
  await page.goto(`${BASE}/preview`);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  await setSpeed(0.25);
  const field = page.locator("input[value='Sol Ring']").first();
  await field.focus();
  await page.keyboard.press("Enter");
  const frames = await field.evaluate(async (input) => {
    const real = window.__motionInspectorReal;
    const svg = input.closest("form").querySelector("svg[data-state]");
    const seen = [];
    const start = real.now();
    while (real.now() - start < 15_000) {
      await new Promise((r) => real.requestAnimationFrame(r));
      const run = svg
        .getAnimations({ subtree: true })
        .find((a) => "animationName" in a && a.playState === "running");
      const d = run?.effect?.getComputedTiming().duration;
      seen.push({
        state: svg.dataset.state,
        phase: run && d > 0 ? (Number(run.currentTime) % d) / d : null,
      });
      if (svg.dataset.state !== seen[0].state) break;
    }
    return seen;
  });
  await setSpeed(1);
  await page.goto(TEST_PAGE);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  // The first switch away from the shuffling it starts in (the focus starts a shuffle):
  // it should come as that run ends, not after frames of a finished, still deck.
  const from = frames[0]?.state;
  const ran = frames.some((f) => f.state === from && f.phase !== null);
  const stillFrames = frames.filter((f) => f.state === from && f.phase === null).length;
  const switched = ["shuffle", "load"].includes(from) && frames.at(-1)?.state !== from;
  check(
    "slowed 0.25×, the search icon takes its new state as its shuffle ends, not long after",
    switched && ran && stillFrames <= 3,
    JSON.stringify({ from, to: frames.at(-1)?.state, ran, stillFrames, frames: frames.length }),
  );
});
