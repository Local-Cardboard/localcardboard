import {
  page,
  engine,
  state,
  wait,
  until,
  inPanel,
  barButtons,
  SLIM,
  same,
  check,
  section,
} from "../harness.mjs";

// ================================================================ step 5: video takes (⇧V)
section("video", async () => {
  await page.evaluate(() => window.scrollTo(0, 0));
  const beforeVideo = await barButtons();
  await page.keyboard.press("Shift+KeyV");
  await until(() => window.__motionInspector.getState().video?.status === "recording");
  check("⇧V works from the five-button bar", same(beforeVideo, SLIM), `${beforeVideo}`);
  check(
    "⇧V starts a video take (tab capture) with the DOM recorder underneath",
    (await state()).mode === "recording",
  );
  await wait(300);
  await page.click(".account-trigger");
  await wait(700);
  await page.keyboard.press("Shift+KeyV");
  await until(() => window.__motionInspector.getState().video?.status === "ready", 8000);
  await until(
    () =>
      !!document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector("video[data-ready]"),
    8000,
  );
  const vt = await state();
  check(
    "⇧V stops it onto the timeline, with markers from the DOM take",
    vt.mode === "replay" && vt.replay.markers.length > 0,
    JSON.stringify(vt.replay.markers),
  );
  const vMid = vt.replay.markers[0] + 100;
  await engine((t) => window.__motionInspector.seek(t), vMid);
  await until(() => {
    const v = document.querySelector("[data-motion-inspector]").shadowRoot.querySelector("video");
    const want = window.__motionInspector.videoTimeAt(
      window.__motionInspector.getState().replay.time,
    );
    return !v.seeking && Math.abs(v.currentTime - want) < 0.005;
  }, 4000);
  check("scrubbing seeks the video to the playhead", true);
  const vExport = await engine(() =>
    window.__motionInspector.command("export", { detail: "moderate" }),
  );
  check(
    "video take export: header says so, and the DOM state is there",
    /^# Animation State at \d+ms into \d+ms recording \(video take\)/.test(vExport) &&
      vExport.includes("Account menu"),
    vExport.split("\n")[0],
  );
  await page.keyboard.press("Shift+KeyV");
  await wait(100);
  const peek = await page.evaluate(() => ({
    hidden: document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("video")
      .hasAttribute("data-hidden"),
    showing: window.__motionInspector.getState().video.visible,
  }));
  check("⇧V on the timeline switches to the replayed page", peek.hidden && !peek.showing);
  await inPanel("button[aria-label='Discard take']").click();
  await wait(300);
  check(
    "discarding a video take removes the video",
    (await state()).video === null &&
      (await page.evaluate(
        () => !document.querySelector("[data-motion-inspector]").shadowRoot.querySelector("video"),
      )),
  );
  await page.click(".account-trigger"); // close the menu again
  await wait(700);
});
