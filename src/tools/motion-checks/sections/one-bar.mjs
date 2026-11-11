import {
  page,
  engine,
  wait,
  inPanel,
  barButtons,
  SLIM,
  EXPANDED,
  same,
  saveAnnotationIfNone,
  check,
  section,
  ANNOTATIONS_KEY,
} from "../harness.mjs";

// ================================================================ one bar: Agentation's controls in ours
section("one-bar", async () => {
  await saveAnnotationIfNone();
  await page.evaluate(() => window.scrollTo(0, 0));
  const annotationCount = () =>
    engine((key) => JSON.parse(localStorage.getItem(key) ?? "[]").length, ANNOTATIONS_KEY);
  const count0 = await annotationCount();
  check(
    "annotate shows the annotation count",
    count0 > 0 &&
      (await inPanel("[aria-label='Annotate'] .badge").textContent()) === String(count0),
    `${count0}`,
  );
  check(
    "a saved annotation on this page: detail, copy and ⋯ show with Annotate off",
    same(await barButtons(), EXPANDED),
    `${await barButtons()}`,
  );
  await inPanel("button[aria-label='More']").click();
  await wait(200);
  const moreItems = await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ].map((b) => b.textContent),
  );
  check(
    "⋯ menu: clear annotations and Agentation settings",
    moreItems.includes(`Clear ${count0} annotation${count0 === 1 ? "" : "s"}`) &&
      moreItems.includes("Agentation settings"),
    JSON.stringify(moreItems),
  );
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  await wait(600);
  const settingsLayout = await page.evaluate(() => {
    const r = document.querySelector("agentation-toolbar").shadowRoot;
    const sp = r.querySelector("[data-agentation-settings-panel]");
    const ours = document.querySelector("[data-motion-inspector]").shadowRoot;
    const bar = ours.querySelector(".clip").getBoundingClientRect();
    const s = sp.getBoundingClientRect();
    return {
      open:
        sp.getAttribute("aria-hidden") === "false" && getComputedStyle(sp).visibility === "visible",
      barHidden:
        getComputedStyle(r.querySelector("[data-agentation-toolbar]")).visibility === "hidden",
      rightGap: Math.round(bar.right - s.right),
      gapAbove: Math.round(bar.top - s.bottom),
      morePressed:
        ours.querySelector("[data-settings-toggle]").getAttribute("aria-expanded") === "true",
      annotatePressed:
        ours.querySelector("button[aria-label='Annotate']").getAttribute("aria-pressed") === "true",
    };
  });
  check(
    "…settings open as a popover on our bar, without Agentation's own bar",
    settingsLayout.open &&
      settingsLayout.barHidden &&
      settingsLayout.rightGap === 0 &&
      settingsLayout.gapAbove >= 4 &&
      settingsLayout.gapAbove <= 12,
    JSON.stringify(settingsLayout),
  );
  check(
    "…⋯ shows it's open, annotate doesn't",
    settingsLayout.morePressed && !settingsLayout.annotatePressed,
  );
  await page.mouse.click(40, 200);
  await wait(500);
  const afterOutside = await page.evaluate(() => {
    const host = document.querySelector("agentation-toolbar");
    return {
      revealed: host.hasAttribute("data-motion-inspector-reveal"),
      feedback: host.shadowRoot
        .querySelector('[aria-keyshortcuts*="Shift+F"]')
        .getAttribute("aria-expanded"),
      popup:
        !!document.querySelector("[data-annotation-popup]") ||
        !!host.shadowRoot.querySelector("[data-annotation-popup]"),
    };
  });
  check(
    "…a click outside closes settings and turns annotate back off",
    !afterOutside.revealed && afterOutside.feedback === "false" && !afterOutside.popup,
    JSON.stringify(afterOutside),
  );
  await page.evaluate(() =>
    [...document.querySelector("[data-motion-inspector]").shadowRoot.querySelectorAll("button")]
      .find((b) => b.getAttribute("aria-label") === "More")
      .click(),
  );
  await wait(200);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  await wait(600);
  await inPanel("[data-settings-toggle]").click();
  await wait(500);
  check(
    "…⋯ closes settings again (without opening its menu)",
    await page.evaluate(() => {
      const host = document.querySelector("agentation-toolbar");
      return (
        !host.hasAttribute("data-motion-inspector-reveal") &&
        !document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".menu")
      );
    }),
  );
  await page.evaluate(() =>
    [...document.querySelector("[data-motion-inspector]").shadowRoot.querySelectorAll("button")]
      .find((b) => b.getAttribute("aria-label") === "More")
      .click(),
  );
  await wait(200);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  await wait(600);
  await page.keyboard.press("Escape");
  await wait(500);
  check(
    "Escape closes settings and puts focus back on ⋯",
    await page.evaluate(() => {
      const ours = document.querySelector("[data-motion-inspector]").shadowRoot;
      return (
        !document
          .querySelector("agentation-toolbar")
          .hasAttribute("data-motion-inspector-reveal") &&
        ours.activeElement?.hasAttribute("data-settings-toggle")
      );
    }),
  );
  await page.evaluate(() =>
    document.querySelector("[data-motion-inspector]").shadowRoot.activeElement?.blur(),
  );
  const anchored = await page.evaluate(
    () =>
      innerHeight -
      document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel")
        .getBoundingClientRect().bottom,
  );
  check(
    "bar is anchored 16px from the bottom with CSS (follows Safari's toolbar)",
    Math.round(anchored) === 16 &&
      (await page.evaluate(
        () =>
          getComputedStyle(
            document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".panel"),
          ).bottom,
      )) === "16px",
    `${anchored}`,
  );
  await inPanel("button[aria-label='Annotate']").click(); // leave feedback mode
  await wait(300);
  if (
    await engine(
      () =>
        document
          .querySelector("agentation-toolbar")
          .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
          .getAttribute("aria-expanded") === "true",
    )
  ) {
    await inPanel("button[aria-label='Annotate']").click();
    await wait(300);
  }
  await inPanel("button[aria-label='More']").click();
  await wait(200);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent.startsWith("Clear"))
      .click(),
  );
  await wait(900);
  check(
    "⋯ → Clear removes Agentation's annotations",
    (await annotationCount()) === 0 &&
      (await inPanel("[aria-label='Annotate'] .badge").count()) === 0,
  );
  check("…and the bar is slim again", same(await barButtons(), SLIM), `${await barButtons()}`);
  check(
    "…and leaves annotate mode off, as it was",
    await engine(
      () =>
        document
          .querySelector("agentation-toolbar")
          .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
          .getAttribute("aria-expanded") === "false",
    ),
  );
});
