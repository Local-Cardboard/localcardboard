import { page, engine, state, wait, check, section } from "../harness.mjs";
import { motionInspector } from "../../../dev/motion-inspector/playwright.ts";

// ================================================================ a held arrow keeps stepping (#276)
section("held-arrow", async () => {
  const mi = motionInspector(page);
  await mi.ready();
  if ((await state()).mode === "replay") await mi.exitReplay();
  await page.evaluate(() => window.scrollTo(0, 0));
  await mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  const time = async () => (await state()).replay.time;
  const seekTo = (ms) => engine((t) => window.__motionInspector.seek(t), ms);
  // The first keydown is a press, the six after it have repeat: true (Playwright sets it while the key stays down).
  const hold = async (key, repeats) => {
    for (let i = 0; i <= repeats; i++) await page.keyboard.down(key);
    await page.keyboard.up(key);
  };
  const pressed = async (key, n) => {
    for (let i = 0; i < n; i++) await page.keyboard.press(key);
  };

  await seekTo(0);
  await pressed("ArrowRight", 7);
  const sevenPresses = await time();
  await seekTo(0);
  await hold("ArrowRight", 6);
  const held = await time();
  check(
    "a held → on the timeline steps once per repeat (six repeats after the press = seven steps)",
    sevenPresses > 0 &&
      sevenPresses < (await state()).replay.outPoint - 1 && // not just the end of the take
      Math.abs(held - sevenPresses) < 0.5,
    `held ${held.toFixed(1)}ms, seven presses ${sevenPresses.toFixed(1)}ms`,
  );
  await seekTo(sevenPresses);
  await hold("ArrowLeft", 6);
  const back = await time();
  check("a held ← steps back the same way", back < 0.5, `back at ${back.toFixed(1)}ms`);

  // Other shortcuts keep ignoring repeats: ⇧S held changes the speed once.
  await mi.exitReplay();
  await page.keyboard.down("Shift");
  await page.keyboard.down("KeyS");
  const first = (await state()).speed;
  for (let i = 0; i < 5; i++) await page.keyboard.down("KeyS");
  const afterRepeats = (await state()).speed;
  await page.keyboard.up("KeyS");
  await page.keyboard.up("Shift");
  const once = await engine(() => window.__motionInspector.getState().speed);
  check(
    "a held ⇧S changes the speed once",
    first !== 1 && afterRepeats === first && once === first,
    `1 → ${first} → ${afterRepeats} after five repeats`,
  );
  await engine(() => window.__motionInspector.setSpeed(1));

  // A frozen live page: a held → keeps stepping it too.
  await page.click(".account-trigger"); // close the menu: its fade runs
  await wait(120);
  await page.keyboard.press("Alt+KeyP");
  const opacity = () =>
    engine(() => Number(getComputedStyle(document.querySelector(".menu")).opacity));
  const op0 = await opacity();
  await page.keyboard.press("ArrowRight");
  const op1 = await opacity();
  await hold("ArrowRight", 5);
  const op2 = await opacity();
  check(
    "frozen: a held → keeps stepping the live page",
    op0 - op1 > 0 && op1 - op2 > 2 * (op0 - op1),
    `opacity ${op0.toFixed(4)} → ${op1.toFixed(4)} after one press → ${op2.toFixed(4)} after a hold`,
  );
  await page.keyboard.press("Alt+KeyP");
  await wait(600);
});
