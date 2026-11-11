import {
  page,
  engine,
  wait,
  setSpeed,
  sequenceOf,
  sequenceInputs,
  check,
  section,
} from "../harness.mjs";

// ================================================================ one click, one trigger (#261)
section("one-trigger", async () => {
  // Clicking Feedback mounts the form under the still pointer, and the browser
  // logs a hover on it. At 0.1× that hover lands within a virtual millisecond
  // of the click's change, which used to blame it every time.
  await page.locator("[data-feedback]").scrollIntoViewIfNeeded();
  const demo = await page.locator(".feedback-demo").boundingBox();
  await page.mouse.move(demo.x + 10, demo.y + 10);
  await setSpeed(0.1);
  await engine(() => window.__motionInspector.startRecording());
  await wait(100);
  await page.click(".feedback-trigger");
  await wait(1500);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(100));
  const text = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const inputs = sequenceInputs(text);
  check(
    "a click that mounts an element under the still pointer is one trigger, the click",
    inputs.length === 1 &&
      /^- \d+ms click button\.feedback-trigger "Feedback" \(handler\)$/.test(inputs[0]),
    inputs.join(" | ") || "no Sequence",
  );
  await engine(() => window.__motionInspector.exitReplay());
  await setSpeed(1);
  await page.waitForSelector(".feedback-cancel");
  await wait(500);
  await page.click(".feedback-cancel");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);

  // The same with Enter, the pointer resting on the button: a click the keyboard
  // fires reports the pointer at (0, 0), which isn't where it is.
  await page.hover(".feedback-trigger");
  await page.focus(".feedback-trigger");
  await setSpeed(0.1);
  await engine(() => window.__motionInspector.startRecording());
  await wait(100);
  await page.keyboard.press("Enter");
  await wait(1500);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(100));
  const byKey = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const keyInputs = sequenceInputs(byKey);
  check(
    "…and with Enter on the button, one trigger, not the hover",
    keyInputs.length === 1 && !keyInputs[0].includes("hover"),
    keyInputs.join(" | ") || "no Sequence",
  );
  await engine(() => window.__motionInspector.exitReplay());
  await setSpeed(1);
  await page.waitForSelector(".feedback-cancel");
  await wait(500);
  await page.click(".feedback-cancel");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);

  // Enter again, after the pointer came in at the button's edge and moved to its
  // middle: the log holds a position only where the pointer crossed into an
  // element, so the page-made hover is away from the last one logged (Greptile, #267).
  const trigger = await page.locator(".feedback-trigger").boundingBox();
  await page.mouse.move(trigger.x - 20.3, trigger.y + 5.2);
  await page.mouse.move(trigger.x + 0.4, trigger.y + 5.2);
  await page.mouse.move(trigger.x + trigger.width / 2 + 0.3, trigger.y + trigger.height / 2 + 0.6, {
    steps: 3,
  });
  await page.focus(".feedback-trigger");
  await setSpeed(0.1);
  await engine(() => window.__motionInspector.startRecording());
  await wait(100);
  await page.keyboard.press("Enter");
  await wait(1500);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(100));
  const afterMove = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const movedInputs = sequenceInputs(afterMove);
  check(
    "…and with Enter after the pointer moved inside the button, one trigger, not the hover",
    movedInputs.length === 1 && !movedInputs[0].includes("hover"),
    movedInputs.join(" | ") || "no Sequence",
  );
  await engine(() => window.__motionInspector.exitReplay());
  await setSpeed(1);
  await page.waitForSelector(".feedback-cancel");
  await wait(500);
  await page.click(".feedback-cancel");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);

  // A wheel scroll that brings a card under the still pointer: its hover lift is
  // the hover's, not the click's from just before it.
  const cardTop = await engine(
    () => document.querySelector(".card").getBoundingClientRect().top + window.scrollY,
  );
  await engine((y) => window.scrollTo(0, y - 400), cardTop);
  await wait(300);
  const card = await page.locator(".card").first().boundingBox();
  await page.mouse.move(card.x + card.width / 2, card.y - 150);
  await engine(() => window.__motionInspector.startRecording());
  await wait(200);
  await page.mouse.click(card.x + card.width / 2, card.y - 150);
  await wait(300);
  await page.mouse.wheel(0, 200);
  await wait(800);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(640));
  const byWheel = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const wheelSequence = sequenceOf(byWheel);
  check(
    "a card a wheel scroll brings under the still pointer lifts on the hover",
    /^- \d+ms hover p "12 active" \([a-z ]+\)\n  - \d+–\d+ms div\.card(:nth-child\(\d+\))? "Projects 12 active": box-shadow .*; transform /m.test(
      wheelSequence,
    ),
    wheelSequence || "no Sequence",
  );
  await engine(() => window.__motionInspector.exitReplay());
  await engine(() => window.scrollTo(0, 0));
  await wait(300);
});
