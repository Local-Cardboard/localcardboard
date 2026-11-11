import { page, engine, state, wait, check, section, TEST_PAGE } from "../harness.mjs";
import { motionInspector } from "../../../dev/motion-inspector/playwright.ts";

// ================================================================ moving between pages inside the app (#274)
section("pages", async () => {
  const mi = motionInspector(page);
  await mi.ready();
  if ((await state()).mode === "replay") await mi.exitReplay();
  const CAPTURES = "motion-inspector:captures:v1:";
  const FLAG = "motion-inspector:page-load-take";
  const captureCount = (path) =>
    engine(
      ([key]) => JSON.parse(localStorage.getItem(key) ?? '{"captures":[]}').captures.length,
      [CAPTURES + path],
    );
  // A router move: the page stays loaded, as a link would leave it.
  const moveTo = async (path) => {
    await engine((path) => window.next.router.push(path), path);
    await page.waitForFunction((path) => location.pathname === path, path, { timeout: 10_000 });
    await wait(500);
  };
  const motionTestBefore = await captureCount("/motion-test");

  // A note made after the move keeps its motion.
  await moveTo("/preview");
  await page.evaluate(() => localStorage.removeItem("feedback-annotations-/preview"));
  await page.evaluate(() => localStorage.removeItem("motion-inspector:captures:v1:/preview"));
  await page.keyboard.press("Shift+KeyA");
  await wait(400);
  await page.locator("h1").first().click();
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("a note after a router move");
  await page.keyboard.press("Enter");
  await wait(600);
  await page.keyboard.press("Shift+KeyA");
  await wait(500);
  check(
    "a note made after a router move is stored under the page it was made on",
    (await captureCount("/preview")) === 1,
    `/preview ${await captureCount("/preview")}`,
  );
  check(
    "…and not under the page the inspector started on",
    (await captureCount("/motion-test")) === motionTestBefore,
    `/motion-test ${await captureCount("/motion-test")}, was ${motionTestBefore}`,
  );
  await page.reload();
  await mi.ready();
  await wait(1500);
  const copy = await engine(() =>
    window.__motionInspector.buildExport(window.__motionInspector.annotations(), "moderate"),
  );
  check(
    "after a reload the note's block has its capture",
    copy.includes("a note after a router move") && !copy.includes("no animation capture"),
    copy.match(/### 1\..*/)?.[0],
  );
  await page.evaluate(() => {
    localStorage.removeItem("feedback-annotations-/preview");
    localStorage.removeItem("motion-inspector:captures:v1:/preview");
  });

  // ⇧L on a page without the inspector's clock does nothing.
  await page.goto(TEST_PAGE);
  await mi.ready();
  await wait(1500);
  await moveTo("/");
  const home = await engine(() => {
    window.__stillHere = true;
    return {
      clock: "__motionInspector" in window,
      bar: !!document.querySelector("[data-motion-inspector]"),
    };
  });
  check(
    "the bar stays after a router move to a page without the clock",
    home.bar,
    JSON.stringify(home),
  );
  await page.keyboard.press("Shift+KeyL");
  await wait(1500);
  const afterL = await engine(
    (flag) => ({
      stillHere: window.__stillHere === true,
      flag: sessionStorage.getItem(flag),
    }),
    FLAG,
  );
  check(
    "⇧L there neither reloads nor sets the page-load flag",
    afterL.stillHere && afterL.flag === null,
    JSON.stringify(afterL),
  );
  await page.goto(TEST_PAGE);
  await mi.ready();
  await wait(1500);
  check(
    "a later load of the test page is idle",
    (await state()).mode === "idle",
    (await state()).mode,
  );

  // A flag older than the limit is ignored on load, and cleared.
  await engine(
    (flag) => sessionStorage.setItem(flag, JSON.stringify({ speed: 1, at: Date.now() - 60_000 })),
    FLAG,
  );
  await page.reload();
  await mi.ready();
  await wait(1500);
  const stale = await engine(
    (flag) => ({
      mode: window.__motionInspector.getState().mode,
      early: !!window.__motionInspectorEarly,
      flag: sessionStorage.getItem(flag),
    }),
    FLAG,
  );
  check(
    "a stale page-load flag is ignored and cleared",
    stale.mode === "idle" && !stale.early && stale.flag === null,
    JSON.stringify(stale),
  );
});
