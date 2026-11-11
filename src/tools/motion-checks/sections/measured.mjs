import { page, engine, wait, setSpeed, sequenceOf, check, section } from "../harness.mjs";

// ================================================================ script-driven motion, measured
section("measured", async () => {
  // The rAF box writes its transform each frame for 1000ms of the page's clock
  // (#265). The page notes, on that clock, when each write happened and what the
  // last one was: what the Sequence's measured start, end and to must match.
  // Frames come in real time, so at 0.25× a frame is a quarter as long in take time.
  for (const speed of [1, 0.25]) {
    const frame = (1000 / 60) * speed;
    await page.locator("[data-raf-box]").scrollIntoViewIfNeeded();
    await setSpeed(speed);
    const takeStart = await engine(() => {
      const box = document.querySelector("[data-raf-box]");
      window.__rafWrites = [];
      window.__rafWatch = new MutationObserver(() => window.__rafWrites.push(performance.now()));
      window.__rafWatch.observe(box, { attributeFilter: ["style"] });
      window.__motionInspector.startRecording();
      return performance.now();
    });
    await wait(100);
    await page.click("text=Run rAF box");
    await wait(1300 / speed);
    const wrote = await engine(() => {
      window.__rafWatch.disconnect();
      const last = document.querySelector("[data-raf-box]").style.transform;
      return { times: window.__rafWrites, last };
    });
    await engine(() => window.__motionInspector.stopRecording());
    const copy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
    await engine(() => window.__motionInspector.exitReplay());
    await setSpeed(1);
    const sequence = sequenceOf(copy);
    const m = sequence.match(
      /^- \d+ms click button\.button "Run rAF box" \([^)]+\)\n {2}- (\d+)–(\d+)ms div\.raf-box: transform translateX\([\d.]+px\) → (translateX\([\d.]+px\)) \(\d+ms, measured\)$/m,
    );
    const [start, end] = (m ?? []).slice(1, 3).map(Number);
    const [first, last] = [wrote.times[0], wrote.times.at(-1)].map((t) => t - takeStart);
    // A frame is as long as this machine made it: with both densities running, the
    // first or last frame of the box's run can be a long one (the check failed once
    // in five full runs against the nominal 16.7ms, Nov 10, 2026).
    // Plus 1ms: the Sequence prints whole ms (up to 0.5 off), and the page's times are
    // read from a take start taken in another call (it failed at 17ms against a 16.8ms
    // frame twice in about ten full runs, Nov 10, 2026).
    const firstFrame = Math.max(frame, wrote.times[1] - wrote.times[0]) + 1;
    const lastFrame = Math.max(frame, wrote.times.at(-1) - wrote.times.at(-2)) + 1;
    check(
      `${speed}×: a take of the rAF box lists its motion in the Sequence, measured, starting and ending within a frame of when it moved`,
      !!m &&
        Math.abs(start - first) <= firstFrame &&
        Math.abs(end - last) <= lastFrame &&
        m[3] === wrote.last,
      `its first frame took ${firstFrame.toFixed(1)}ms and its last ${lastFrame.toFixed(1)}ms; the page wrote ${first.toFixed(0)}–${last.toFixed(0)}ms, ending at ${wrote.last}: ${sequence}`,
    );
  }
  // Motion's layout morph is script-driven too: the Feedback click lists it.
  await page.locator("[data-feedback]").scrollIntoViewIfNeeded();
  await engine(() => window.__motionInspector.startRecording());
  await page.click(".feedback-trigger");
  await wait(900);
  await engine(() => window.__motionInspector.stopRecording());
  const feedbackCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const clickGroup = sequenceOf(feedbackCopy);
  check(
    "a take of the Feedback click lists div.feedback's morph under the click, measured",
    /^- \d+ms click button\.feedback-trigger[^\n]*\n(?: {2}- [^\n]*\n)* {2}- \d+–\d+ms div\.feedback[^:]*: [^\n]*transform [^\n]*→ none[^\n]*\(\d+ms, measured\)/m.test(
      clickGroup,
    ),
    clickGroup,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await page.click(".feedback-cancel");
  await page.locator(".feedback-trigger").waitFor();
  await wait(800); // the closing morph, so the next section's take doesn't start inside it
});
