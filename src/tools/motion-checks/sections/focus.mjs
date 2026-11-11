import { page, engine, check, section } from "../harness.mjs";

// ================================================================ shortcuts with a choice focused
section("focus", async () => {
  // A focused radio, checkbox or button is no field to type in: the shortcuts still
  // work (a radio checked in #269's exit section left every later ⇧L doing nothing).
  const detail = () => engine(() => window.__motionInspector.getState().detail);
  await page.locator("[data-radio-choice] input[value='b']").check();
  const radioBefore = await detail();
  await page.keyboard.press("Shift+KeyD");
  const radioAfter = await detail();
  check(
    "with a radio focused, ⇧D still changes the detail level",
    radioAfter !== radioBefore,
    `${radioBefore} → ${radioAfter}`,
  );
  await page.locator("[data-radio-choice] input[value='a']").check();
  // A field you type in still keeps them out.
  const field = await engine(() => {
    const input = document.createElement("input");
    input.id = "focus-check-field";
    document.body.append(input);
    input.focus();
    return window.__motionInspector.getState().detail;
  });
  await page.keyboard.press("Shift+KeyD");
  const fieldAfter = await detail();
  await engine(() => document.getElementById("focus-check-field")?.remove());
  check(
    "with a text field focused, ⇧D types instead",
    fieldAfter === field,
    `${field} → ${fieldAfter}`,
  );
  while ((await detail()) !== radioBefore) await page.keyboard.press("Shift+KeyD");
  // A slider or a radio group moves by the arrows: they stay its own while frozen.
  const slider = await engine(() => {
    const input = Object.assign(document.createElement("input"), {
      type: "range",
      id: "focus-check-range",
      value: "50",
    });
    document.body.append(input);
    input.focus();
    window.__motionInspector.freeze();
    return input.value;
  });
  await page.keyboard.press("ArrowRight");
  const slid = await engine(() => {
    const input = document.getElementById("focus-check-range");
    const value = input.value;
    input.remove();
    window.__motionInspector.unfreeze();
    return value;
  });
  check(
    "with a slider focused on a frozen page, → moves the slider",
    Number(slid) > Number(slider),
    `${slider} → ${slid}`,
  );
});
