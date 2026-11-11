import { page, engine, state, wait, inPanel, check, section } from "../harness.mjs";

// ================================================================ inspect around takes
section("inspect-around-takes", async () => {
  await engine(() => window.__motionInspector.toggleInspect());
  await engine(() => window.__motionInspector.startRecording());
  const inspectWhileRecording = (await state()).inspect;
  await page.click(".account-trigger");
  await wait(500);
  await engine(() => window.__motionInspector.stopRecording());
  await wait(200);
  check(
    "starting a take turns inspect off (it would take the page's clicks)",
    inspectWhileRecording === false,
  );
  await inPanel("button[aria-label='Inspect']").click();
  const timelineInspect = (await state()).inspect;
  await inPanel("button[aria-label='Inspect']").click();
  check(
    "inspect toggles on the timeline (read a name, then annotate)",
    timelineInspect === true && (await state()).inspect === false,
  );
  await inPanel("button[aria-label='Discard take']").click();
  await wait(300);
  await page.click(".account-trigger");
  await wait(700);
});
