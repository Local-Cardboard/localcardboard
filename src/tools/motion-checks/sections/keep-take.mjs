import {
  page,
  engine,
  state,
  wait,
  until,
  shadowHas,
  shadowText,
  check,
  section,
} from "../harness.mjs";
import { motionInspector } from "../../../dev/motion-inspector/playwright.ts";

// ================================================================ nothing throws a take away by mistake (#273)
section("keep-take", async () => {
  const mi = motionInspector(page);
  await mi.ready();
  if ((await state()).mode === "replay") await mi.exitReplay();
  await page.evaluate(() => window.scrollTo(0, 0));
  // A take on the timeline; the click opens the account menu, the next one closes it.
  const take = () => mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  const replaySummary = (st) =>
    JSON.stringify({ mode: st.mode, duration: st.replay?.duration, video: st.video?.status });

  // ⇧V cancelled at the share prompt leaves the take where it was.
  const before = await take();
  await engine(() => {
    window.__realGetDisplayMedia = navigator.mediaDevices.getDisplayMedia;
    navigator.mediaDevices.getDisplayMedia = () =>
      Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
  });
  await page.keyboard.press("Shift+KeyV");
  await wait(300);
  const refused = await mi.state();
  await engine(() => {
    navigator.mediaDevices.getDisplayMedia = window.__realGetDisplayMedia;
  });
  check(
    "⇧V with the share prompt refused leaves the take on the timeline",
    refused.mode === "replay" && refused.replay.duration === before.replay.duration,
    replaySummary(refused),
  );
  await mi.exitReplay();
  await page.click(".account-trigger"); // close the menu again
  await wait(600);

  // ⇧V twice at once: the second does nothing while the first take's video is processing.
  await page.keyboard.press("Shift+KeyV");
  await until(() => window.__motionInspector.getState().video?.status === "recording", 8000);
  await wait(200);
  await page.click(".account-trigger");
  await wait(600);
  const double = await engine(() => {
    window.__motionInspector.videoShortcut(); // stop: the video is processing
    const s1 = window.__motionInspector.getState();
    window.__motionInspector.videoShortcut(); // at once again
    const s2 = window.__motionInspector.getState();
    return { first: [s1.mode, s1.video?.status], second: [s2.mode, s2.video?.status] };
  });
  check(
    "⇧V while the video is processing does nothing (the video take stays)",
    double.first[0] === "replay" &&
      double.first[1] === "processing" &&
      double.second[0] === "replay" &&
      ["processing", "ready"].includes(double.second[1]),
    JSON.stringify(double),
  );
  await until(() => window.__motionInspector.getState().video?.status === "ready", 8000);
  const afterDouble = await state();
  check(
    "…and the clip still becomes ready on the same take",
    afterDouble.mode === "replay" && afterDouble.video?.status === "ready",
    replaySummary(afterDouble),
  );
  await mi.exitReplay();
  await page.click(".account-trigger");
  await wait(600);

  // A script's command that fails changes nothing.
  const kept = await take();
  const noScope = await mi.startRecording({ scope: [".nope"] }).then(
    () => "no error",
    (e) => e.message.split("\n")[0],
  );
  const afterNoScope = await mi.state();
  check(
    "startRecording with a selector that matches nothing errors and keeps the take",
    /no element matches \.nope/.test(noScope) &&
      afterNoScope.mode === "replay" &&
      afterNoScope.replay.duration === kept.replay.duration,
    `${noScope} | ${replaySummary(afterNoScope)}`,
  );
  const badScope = await mi.call("startRecording", { scope: "x" }).then(
    () => "no error",
    (e) => e.message.split("\n")[0],
  );
  const afterBadScope = await mi.state();
  check(
    "a scope that isn't a list of selectors is an error, and the take stays",
    /scope must be a list of selectors/.test(badScope) && afterBadScope.mode === "replay",
    `${badScope} | ${replaySummary(afterBadScope)}`,
  );
  await mi.play();
  const playingBefore = (await state()).replay.playing;
  const playedOn = await mi.startRecording({ scope: [".nope"] }).then(
    () => "no error",
    async () => (await state()).replay?.playing,
  );
  check(
    "a playing take keeps playing after a startRecording that fails (Greptile, #267)",
    playingBefore && playedOn === true,
    `playing before ${playingBefore}, after ${playedOn}`,
  );
  const playing = (await state()).replay.playing;
  const badSeek = await mi.call("seek", { ms: "abc" }).then(
    () => "no error",
    (e) => e.message.split("\n")[0],
  );
  const afterSeek = await state();
  check(
    "seek with a bad time errors and playback goes on",
    playing && /ms must be a number/.test(badSeek) && afterSeek.replay.playing === true,
    `${badSeek} | playing before ${playing}, after ${afterSeek.replay?.playing}`,
  );
  await mi.pause();
  await mi.exitReplay();
  await page.click(".account-trigger");
  await wait(600);

  // The scope clears when a take ends: a script's, then hold S + click.
  const scoped = await mi.record(() => page.click(".account-trigger"), {
    scope: [".account-trigger"],
    settleMs: 500,
  });
  const afterScoped = await state();
  check(
    "a scoped take is scoped, and its scope is gone when it ends",
    scoped.replay.scoped === 1 &&
      afterScoped.scopeCount === 0 &&
      !(await shadowHas(".scope-box")) &&
      (await shadowText(".btn.rec .badge")) === null,
    `scoped ${scoped.replay.scoped}, scopeCount ${afterScoped.scopeCount}, badge ${await shadowText(".btn.rec .badge")}`,
  );
  await mi.exitReplay();
  check(
    "leaving the timeline after a scoped take: no scope badge",
    (await shadowText(".btn.rec .badge")) === null,
    `badge ${await shadowText(".btn.rec .badge")}`,
  );
  const plain = await mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  check(
    "the next take after a scripted scope is the whole page",
    plain.replay.scoped === 0 && plain.scopeCount === 0,
    `scoped ${plain.replay.scoped}`,
  );
  await mi.exitReplay();
  const trigger = await page.locator(".account-trigger").boundingBox();
  await page.keyboard.down("s");
  await page.mouse.move(trigger.x + 5, trigger.y + 5);
  await wait(100);
  await page.mouse.click(trigger.x + 5, trigger.y + 5);
  await page.keyboard.up("s");
  await wait(100);
  const picked = (await state()).scopeCount;
  await mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  const afterHold = await state();
  check(
    "a hold-S scope is scoped for its take, then cleared (no badge)",
    picked === 1 &&
      afterHold.replay.scoped === 1 &&
      afterHold.scopeCount === 0 &&
      (await shadowText(".btn.rec .badge")) === null,
    `picked ${picked}, scoped ${afterHold.replay.scoped}, scopeCount ${afterHold.scopeCount}`,
  );
  await mi.exitReplay();
  const plain2 = await mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  check(
    "…and the next take is the whole page",
    plain2.replay.scoped === 0,
    `scoped ${plain2.replay.scoped}`,
  );
  await mi.exitReplay();
  // A take that records nothing is thrown away, and the scope waits for the next one.
  const empty = await engine(() => {
    const mi = window.__motionInspector;
    mi.toggleScope(document.querySelector(".feedback-demo"));
    mi.startRecording();
    mi.stopRecording();
    const s = mi.getState();
    mi.toggleScope(document.querySelector(".feedback-demo")); // clear it again
    return { mode: s.mode, scopeCount: s.scopeCount };
  });
  check(
    "a take that records nothing keeps the scope for the next one",
    empty.mode === "idle" && empty.scopeCount === 1,
    JSON.stringify(empty),
  );
  // Leave the account menu closed, whichever way the takes toggled it.
  if (await engine(() => document.querySelector(".account-trigger").ariaExpanded === "true")) {
    await page.click(".account-trigger");
    await wait(600);
  }
  // A scope is found in the page the next take records: the take's end, which leaving
  // the timeline restores, not the playhead's (Greptile on #267). The Feedback click
  // swaps its trigger for a form; on the timeline the playhead starts at 0, trigger shown.
  const feedbackTake = async () => {
    await page.reload();
    await mi.ready();
    await mi.record(() => page.click(".feedback-trigger"), { settleMs: 700 });
  };
  const settle = async () => {
    if ((await state()).mode === "recording") await mi.stopRecording();
    if ((await state()).mode === "replay") await mi.exitReplay();
  };
  await feedbackTake();
  const atStart = await engine(() => !!document.querySelector(".feedback-trigger"));
  const gone = await engine(() =>
    window.__motionInspector.command("startRecording", { scope: [".feedback-trigger"] }).then(
      () => "started",
      (e) => String(e.message ?? e),
    ),
  );
  const stayed = await mi.state();
  check(
    "a scope that is only on the timeline's playhead is an error, and the take stays",
    atStart && /no element matches \.feedback-trigger/.test(gone) && stayed.mode === "replay",
    `trigger at playhead ${atStart}, ${gone}, ${stayed.mode}`,
  );
  await settle();
  await feedbackTake();
  const form = await engine(() =>
    window.__motionInspector.command("startRecording", { scope: [".feedback-form"] }).then(
      (r) => r,
      (e) => ({ error: String(e.message ?? e) }),
    ),
  );
  const scopedTo = await engine(() => {
    const s = window.__motionInspector.getState();
    return { mode: s.mode, scopeCount: s.scopeCount };
  });
  await settle();
  check(
    "a scope on what the take ends with scopes the next take",
    !form?.error && scopedTo.mode === "recording" && scopedTo.scopeCount === 1,
    JSON.stringify({ form, scopedTo }),
  );
  // Close the form again for the sections after this one.
  await page.reload();
  await mi.ready();
});
