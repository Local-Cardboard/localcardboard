import { page, wait, check, section, BASE, TEST_PAGE } from "../harness.mjs";

// ---------------------------------------------------------------- wiring: which pages get the inspector
section("wiring", async () => {
  const hasEngine = () => page.evaluate(() => "__motionInspector" in window);
  const hasBar = () =>
    page.evaluate(() => document.querySelector("[data-motion-inspector]") !== null);
  await page.goto(`${BASE}/`);
  await page.waitForLoadState("load");
  await wait(300);
  check("the site's home page gets no inspector", !(await hasEngine()) && !(await hasBar()));
  await page.goto(`${BASE}/?motion`);
  await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
  check("?motion turns it on for any page", await hasEngine());
  await page.goto(`${BASE}/preview`);
  await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
  check("/preview gets the engine and the bar", await hasEngine());

  await page.goto(TEST_PAGE);
  await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
  await wait(1500); // let Agentation mount and the 1s patch check run
});
