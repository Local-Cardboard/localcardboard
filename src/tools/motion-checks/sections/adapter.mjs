import { page, state, wait, check, section } from "../harness.mjs";
import { motionInspector } from "../../../dev/motion-inspector/playwright.ts";

// ================================================================ Playwright adapter
section("adapter", async () => {
  const mi = motionInspector(page);
  await mi.ready();
  await mi.setSpeed(0.5);
  const recorded = await mi.record(() => page.click(".account-trigger"), { settleMs: 700 });
  check(
    "adapter: record() around a click lands a take on the timeline",
    recorded.mode === "replay" && recorded.replay.markers.length > 0 && recorded.speed === 0.5,
    JSON.stringify({ mode: recorded.mode, markers: recorded.replay?.markers }),
  );
  const at = await mi.seek(recorded.replay.markers[0] + 60);
  const miExport = await mi.export({ detail: "brief" });
  const miInspect = await mi.inspect(".menu");
  check(
    "adapter: seek, export and inspect at the playhead",
    Math.round(at.replay.time) === Math.round(recorded.replay.markers[0] + 60) &&
      miExport.startsWith(`# Animation State at ${Math.round(at.replay.time)}ms`) &&
      miInspect.label.includes("Account menu") &&
      miInspect.lines.length > 0,
    `${miExport.split("\n")[0]} | ${miInspect.label}`,
  );
  const stepped2 = await mi.step(1);
  check("adapter: step moves one recorded frame", stepped2.replay.time > at.replay.time);
  await mi.exitReplay();
  await mi.setSpeed(1);
  const miVideo = await mi.videoTake(() => page.click(".account-trigger"), { settleMs: 500 });
  check(
    "adapter: videoTake() records a video take around a click (⇧V as a real key press)",
    miVideo.mode === "replay" &&
      miVideo.video?.status === "ready" &&
      miVideo.replay.markers.length > 0,
    JSON.stringify(miVideo.video),
  );
  await mi.exitReplay();
  await page.click(".account-trigger");
  await wait(700);
  // An interaction that leaves a field focused: ⇧V typed into it would be text.
  const miFormVideo = await mi
    .videoTake(
      async () => {
        await page.click(".feedback-trigger");
        await page.waitForSelector(".feedback-input");
        await page.focus(".feedback-input");
        await page.keyboard.type("x");
      },
      { settleMs: 300, timeoutMs: 3000 },
    )
    .then(
      (s) => s.video?.status ?? "no video",
      (e) => e.message.split("\n")[0],
    );
  if ((await state()).mode === "replay") await mi.exitReplay();
  await page.click(".feedback-send");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);
  check(
    "adapter: videoTake() stops even when the interaction leaves a field focused",
    miFormVideo === "ready",
    miFormVideo,
  );
  const miErr = await mi.seek(10).then(
    () => "no error",
    (e) => e.message,
  );
  check(
    "adapter: commands that don't apply explain why",
    /no take on the timeline/.test(miErr),
    miErr,
  );
  await page.click(".account-trigger");
  await wait(700);
});
