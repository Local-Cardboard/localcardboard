import { page, engine, state, wait, sequenceOf, check, section } from "../harness.mjs";

// ================================================================ leaving a take leaves the page as it was (#269)
section("exit", async () => {
  // The page's intro finished long ago. Leaving a take put the freeze sheet's
  // `animation: none` back and restarted every finished CSS animation from 0.
  await page.locator(".account-trigger").scrollIntoViewIfNeeded();
  await wait(1200);
  const sectionOpacities = () =>
    engine(() =>
      Array.from(document.querySelectorAll(".section"), (e) => getComputedStyle(e).opacity),
    );
  const lowest = (list) => Math.min(...list.map(Number));
  const takeAndLeave = async () => {
    await engine(() => window.__motionInspector.startRecording());
    await page.click(".account-trigger");
    await wait(500);
    await engine(() => window.__motionInspector.stopRecording());
    await engine(() => window.__motionInspector.seek(100));
    await engine(() => window.__motionInspector.exitReplay());
  };
  const before = await sectionOpacities();
  check("the intro has finished before the take", lowest(before) === 1, before.join(" "));
  await takeAndLeave();
  const readings = [];
  for (const after of [0, 30, 170]) {
    await wait(after);
    readings.push(lowest(await sectionOpacities()));
  }
  check(
    "leaving the timeline keeps every section's opacity at 1: at once, 30ms and 200ms after",
    readings.every((o) => o === 1),
    readings.join(" "),
  );

  // A take started straight after leaving another has no intro to list (its click closes the menu).
  await engine(() => window.__motionInspector.startRecording());
  await page.click(".account-trigger");
  await wait(500);
  await engine(() => window.__motionInspector.stopRecording());
  const next = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "a take started straight after leaving another opens with no `no input` group",
    !/no input in the 1\.5s before/.test(next) && !/section\.section/.test(sequenceOf(next)),
    sequenceOf(next),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await wait(700);

  // A radio checked in a take: scrubbing back puts the one the browser unchecked back.
  const radios = () =>
    engine(() => ({
      a: document.querySelector("[data-radio-choice] [value=a]").checked,
      b: document.querySelector("[data-radio-choice] [value=b]").checked,
    }));
  await page.locator("[data-radio-choice]").scrollIntoViewIfNeeded();
  await engine(() => window.__motionInspector.startRecording());
  await wait(200);
  await page.click("[data-radio-choice] [value=b]");
  await wait(300);
  await engine(() => window.__motionInspector.stopRecording());
  const { duration } = (await state()).replay;
  await engine(() => window.__motionInspector.seek(0));
  const atStart = await radios();
  check(
    "a radio checked in a take: at 0ms A is checked and B is not",
    atStart.a && !atStart.b,
    JSON.stringify(atStart),
  );
  await engine((t) => window.__motionInspector.seek(t), duration);
  const atEnd = await radios();
  check("…and at the end B is checked and A is not", atEnd.b && !atEnd.a, JSON.stringify(atEnd));
  await engine(() => window.__motionInspector.seek(0));
  await engine(() => window.__motionInspector.exitReplay());
  const left = await radios();
  check(
    "…and leaving the timeline leaves B checked, as the page ended",
    left.b && !left.a,
    JSON.stringify(left),
  );
  await page.click("[data-radio-choice] [value=a]");

  // A group mounted during the take, with A checked in its markup: the same.
  await engine(() => window.__motionInspector.startRecording());
  await engine(() => {
    const box = document.createElement("div");
    box.dataset.lateRadios = "";
    box.style.cssText = "position:fixed;left:0;bottom:0;z-index:10";
    box.innerHTML =
      '<input type="radio" name="late" value="a" checked><input type="radio" name="late" value="b">';
    document.body.append(box);
  });
  await wait(300);
  await engine(() => document.querySelector("[data-late-radios] [value=b]").click());
  await wait(200);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(150));
  const lateAt = await engine(() => ({
    a: document.querySelector("[data-late-radios] [value=a]")?.checked,
    b: document.querySelector("[data-late-radios] [value=b]")?.checked,
  }));
  check(
    "a radio group mounted in the take: before the choice A is checked and B is not",
    lateAt.a === true && lateAt.b === false,
    JSON.stringify(lateAt),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await engine(() => document.querySelector("[data-late-radios]")?.remove());
});
