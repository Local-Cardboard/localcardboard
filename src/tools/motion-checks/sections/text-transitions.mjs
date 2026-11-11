import { page, engine, state, wait, setSpeed, same, check, section } from "../harness.mjs";

// ================================================================ text keeps its size and weight (#268)
section("text-transitions", async () => {
  // Chromium reports a CSS transition on font-size as `0px → 0px`, font-weight as
  // `400 → 400` and font-variation-settings as `normal → normal`, at any density, so a
  // take's text vanished (or never changed weight). The inspector reads the true ends.
  const toggle = page.locator("[data-text-toggle]");
  const textStyle = () =>
    engine(() => {
      const read = (sel) => {
        const el = document.querySelector(sel);
        const style = getComputedStyle(el);
        return {
          size: parseFloat(style.fontSize),
          weight: parseFloat(style.fontWeight),
          variation: parseFloat(style.fontVariationSettings.replace(/^"wght" /, "")),
          height: el.getBoundingClientRect().height,
        };
      };
      return {
        size: read("[data-text-size]"),
        weight: read("[data-text-weight]"),
        variable: read("[data-text-variable]"),
      };
    });
  await toggle.scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await engine(() => {
    window.__textEvents = [];
    for (const type of ["transitionend", "transitioncancel"])
      document
        .querySelector("[data-text-size]")
        .addEventListener(type, (e) => window.__textEvents.push(`${type} ${e.propertyName}`));
  });
  await engine(() => window.__motionInspector.startRecording());
  await toggle.click();
  await wait(700);
  await engine(() => window.__motionInspector.stopRecording());
  check(
    "reading the true ends sends the page one transitionend and no cancel",
    same(await engine(() => window.__textEvents), ["transitionend font-size"]),
    JSON.stringify(await engine(() => window.__textEvents)),
  );
  const clickAt = (await state()).replay.markers[0];
  await engine((t) => window.__motionInspector.seek(t + 200), clickAt);
  const mid = await textStyle();
  const copy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "mid-way in a take the text size is between 16 and 20px, and the text is still there",
    mid.size.size > 16.5 && mid.size.size < 19.5 && mid.size.height > 10,
    `${mid.size.size}px, ${mid.size.height}px tall`,
  );
  check(
    "…the weight is between 400 and 700 (the variation too)",
    mid.weight.weight > 450 &&
      mid.weight.weight < 650 &&
      mid.variable.variation > 450 &&
      mid.variable.variation < 650,
    `${mid.weight.weight}, ${mid.variable.variation}`,
  );
  const line = (property) =>
    copy.match(new RegExp(`${property} [^\\n]*→[^\\n]*`))?.[0] ?? `no ${property} in the copy`;
  check(
    "the copy reads font-size 20px → 16px",
    /font-size 20px → 16px/.test(copy),
    line("font-size"),
  );
  check(
    '…font-weight 400 → 700 and font-variation-settings "wght" 400 → "wght" 700',
    /font-weight 400 → 700/.test(copy) &&
      /font-variation-settings "wght" 400 → "wght" 700/.test(copy),
    `${line("font-weight")} | ${line("font-variation-settings")}`,
  );
  await engine((t) => window.__motionInspector.seek(t + 10000), clickAt);
  const end = await textStyle();
  check(
    "at the end of the take the text is 16px and 700",
    end.size.size === 16 && end.weight.weight === 700 && end.variable.variation === 700,
    JSON.stringify(end),
  );
  await engine(() => window.__motionInspector.seek(0));
  const start = await textStyle();
  check(
    "scrubbed back to the start of the take it is 20px and 400",
    start.size.size === 20 && start.weight.weight === 400 && start.variable.variation === 400,
    JSON.stringify(start),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await wait(800);

  // A live frame, slowed and frozen with the change under way (the way back).
  await setSpeed(0.1);
  // The take's finished transitions stay finished at the new speed (about one run in
  // three, Chromium worked their time out again from their start and they ran once more).
  const revived = await engine(() => ({
    size: getComputedStyle(document.querySelector("[data-text-size]")).fontSize,
    running: document
      .getAnimations()
      .filter((a) => a.transitionProperty?.startsWith("font") && a.playState === "running").length,
  }));
  check(
    "a speed change after a take starts none of its finished text transitions again",
    revived.size === "16px" && revived.running === 0,
    JSON.stringify(revived),
  );
  await toggle.click();
  await wait(1500); // 150ms into the 400ms transitions
  await page.keyboard.press("Alt+KeyP");
  const live = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const liveLine = (property) =>
    live.match(new RegExp(`${property}: [^\\n]*`))?.[0] ?? `no ${property} in the live copy`;
  check(
    "a live copy, slowed and frozen, says font-size 16px → 20px, font-weight 700 → 400",
    /font-size: [\d.]+px \[16px → 20px\]/.test(live) &&
      /font-weight: [\d.]+ \[700 → 400\]/.test(live),
    `${liveLine("font-size")} | ${liveLine("font-weight")}`,
  );
  await page.keyboard.press("Alt+KeyP");
  await setSpeed(1);
  await wait(700);
});
