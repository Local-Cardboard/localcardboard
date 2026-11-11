import { page, engine, state, wait, inPanel, check, section } from "../harness.mjs";

// ================================================================ a take's notes stay with that take, across reloads
// (Last, with the next one: they reload the page and animate a card.)
section("take-ids", async () => {
  const pinCount = async () => (await state()).replay?.pins?.length ?? 0;
  const take = async () => {
    await engine(() => window.__motionInspector.startRecording());
    await page.click(".account-trigger");
    await wait(500);
    await engine(() => window.__motionInspector.stopRecording());
    await wait(300);
  };
  const annotating = async () =>
    (await inPanel("button[aria-label='Annotate']").getAttribute("aria-pressed")) === "true";
  const annotate = async (text, nth) => {
    if (!(await annotating())) await page.keyboard.press("Shift+KeyA");
    await wait(400);
    // On an element of its own: an earlier section's note on a card would be edited
    // instead. By position: on the timeline the page's frames are held, so
    // Playwright's "stable" test for a locator click never passes.
    const target = await page.evaluate((nth) => {
      const el = document.createElement("div");
      el.dataset.takeIdsTarget = "";
      el.textContent = `take-ids target ${nth}`;
      el.style.cssText = `position:fixed;left:${40 + nth * 120}px;top:200px;width:100px;height:40px;background:#333;z-index:10`;
      document.body.append(el);
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, nth);
    await page.mouse.click(target.x, target.y);
    await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
    await wait(300);
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
    await wait(400);
    if (await annotating()) await page.keyboard.press("Shift+KeyA");
    await wait(400);
  };
  await take();
  await annotate("a note on this take", 1);
  const pinsBefore = await pinCount();
  await engine(() => window.__motionInspector.exitReplay());
  await page.reload();
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  await take();
  await annotate("a note on the new take", 2); // another card: the same one edits its note
  const pinsAfter = await pinCount();
  await engine(() => window.__motionInspector.exitReplay());
  await page.click(".account-trigger"); // close the menu again
  await engine(() =>
    document.querySelectorAll("[data-take-ids-target]").forEach((e) => e.remove()),
  );
  await wait(500);
  check(
    "a new take after a reload doesn't get the last session's notes",
    pinsBefore === 1 && pinsAfter === 1,
    JSON.stringify({ pinsBefore, pinsAfter }),
  );
});
