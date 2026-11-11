import { browser, check, section, TEST_PAGE } from "../harness.mjs";

// ================================================================ reduced motion keeps the fades
section("reduced-motion", async () => {
  const calm = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    reducedMotion: "reduce",
  });
  const cp = await calm.newPage();
  await cp.goto(TEST_PAGE);
  await cp.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await cp.waitForTimeout(1200);
  await cp.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label^='Speed']")
      .click(),
  );
  await cp.waitForTimeout(100);
  const calmMotion = await cp.evaluate(() => {
    const r = document.querySelector("[data-motion-inspector]").shadowRoot;
    const fades = (el) => {
      const c = getComputedStyle(el);
      return c.animationName !== "none" && parseFloat(c.animationDuration) > 0;
    };
    return {
      content: fades(r.querySelector(".content")),
      menu: fades(r.querySelector(".menu")),
      morph: getComputedStyle(r.querySelector(".clip")).transitionDuration,
      panel: getComputedStyle(r.querySelector(".panel")).transitionProperty,
    };
  });
  check(
    "reduced motion: the menu and the bar's content still fade; the morph and all movement are off",
    calmMotion.content &&
      calmMotion.menu &&
      calmMotion.morph === "0s" &&
      calmMotion.panel === "opacity",
    JSON.stringify(calmMotion),
  );
  await calm.close();
});
