import { page, wait, setSpeed, check, section, BASE, TEST_PAGE } from "../harness.mjs";

// ================================================================ the search bar's icon on a slowed page (/preview)
section("search-icon", async () => {
  // The cards finish the shuffle run they are in before the icon takes a new
  // state. On a slowed page that wait was once counted slow twice (16× at 0.25×),
  // so the icon switched in a later run, or long after a run ended. And the greys
  // change in step with the cards' movement only while every one of the shuffle's
  // animations is at the same moment (search-icon.module.css, part 3). Watched
  // every real frame.
  await page.goto(`${BASE}/preview`);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  await setSpeed(0.25);
  const field = page.locator("input[value='Sol Ring']").first();
  await field.focus();
  await page.keyboard.press("Enter");
  const frames = await field.evaluate(async (input) => {
    const real = window.__motionInspectorReal;
    const icon = input.closest("form").querySelector("[data-state]");
    const RUN_MS = 400;
    const seen = [];
    const start = real.now();
    while (real.now() - start < 15_000) {
      await new Promise((r) => real.requestAnimationFrame(r));
      const shuffle = [...icon.querySelectorAll("[data-move], [data-face]")]
        .flatMap((el) => el.getAnimations())
        .filter((a) => "animationName" in a);
      const times = shuffle.map((a) => Number(a.currentTime));
      const running = shuffle.some((a) => a.playState === "running");
      seen.push({
        state: icon.dataset.state,
        phase: running ? (times[0] % RUN_MS) / RUN_MS : null,
        apart: Math.max(...times) - Math.min(...times),
        animations: shuffle.length,
      });
      if (icon.dataset.state !== seen[0].state) break;
    }
    return seen;
  });
  await setSpeed(1);
  await page.goto(TEST_PAGE);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  // The search starts the shuffle (after the cards have gathered, which is still).
  // The switch away should come as a run ends, not after frames of a finished,
  // still stack.
  const from = frames[0]?.state;
  const ofFrom = frames.filter((f) => f.state === from);
  const lastRunning = ofFrom.findLastIndex((f) => f.phase !== null);
  const ran = lastRunning >= 0;
  const stillFrames = ofFrom.length - 1 - lastRunning;
  const switched = from === "load" && frames.at(-1)?.state !== from;
  check(
    "slowed 0.25×, the search icon takes its new state as its shuffle run ends, not long after",
    switched && ran && stillFrames <= 3,
    JSON.stringify({ from, to: frames.at(-1)?.state, ran, stillFrames, frames: frames.length }),
  );
  const apart = Math.max(...frames.map((f) => f.apart));
  check(
    "the search icon's greys and movement stay on one clock: its 12 shuffle animations are never apart",
    frames.length > 0 && frames.every((f) => f.animations === 12) && apart === 0,
    JSON.stringify({ apart, animations: frames[0]?.animations, frames: frames.length }),
  );
});
