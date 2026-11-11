import { page, engine, state, wait, sequenceOf, check, section } from "../harness.mjs";

// ================================================================ cases from the final review of M11 (PR #267)
section("apex", async () => {
  // An animation the page plays a second time is a second motion in the take.
  await engine(() => window.__motionInspector.startRecording());
  await engine(async () => {
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const make = (id) => {
      const el = document.createElement("div");
      el.id = id;
      document.body.append(el);
      return el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
    };
    const finished = make("apex-finished");
    const cancelled = make("apex-cancelled");
    await pause(100);
    cancelled.cancel();
    await pause(300);
    finished.play();
    cancelled.play();
    await pause(400);
  });
  await engine(() => window.__motionInspector.stopRecording());
  const again = sequenceOf(
    await engine(() => window.__motionInspector.buildExport([], "moderate")),
  );
  const runsOf = (id) => again.split("\n").filter((l) => l.includes(`#${id}`)).length;
  check(
    "an animation played again after it finished, or after cancel(), is listed twice",
    runsOf("apex-finished") === 2 &&
      runsOf("apex-cancelled") === 2 &&
      !again.split("\n").some((l) => l.includes("#apex-finished") && l.includes("interrupted")),
    again.slice(0, 600),
  );
  await engine(() => window.__motionInspector.exitReplay());

  // A run that held its end (fill: forwards) lets go when the page plays it again: the
  // take shows the held end up to the restart, the element's own value in the second
  // run's delay, and the held end again after it.
  const again2 = await engine(async () => {
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const el = document.createElement("div");
    el.id = "apex-held-end";
    document.body.append(el);
    const mi = window.__motionInspector;
    const opacityAt = (t) => {
      mi.seek(t);
      return getComputedStyle(el).opacity;
    };
    mi.startRecording();
    const t0 = performance.now();
    const a = el.animate([{ opacity: 0.2 }, { opacity: 0.6 }], {
      duration: 100,
      delay: 1000,
      fill: "forwards",
    });
    await pause(1700);
    a.play();
    const restart = performance.now() - t0;
    await pause(300);
    const live = getComputedStyle(el).opacity;
    await pause(1400);
    mi.stopRecording();
    return {
      live,
      held: opacityAt(restart - 300),
      inDelay: opacityAt(restart + 300),
      after: opacityAt(restart + 1500),
    };
  });
  check(
    "a first run's held end shows up to the restart, lets go in the second run's delay, and holds after it",
    again2.live === "1" &&
      again2.held === "0.6" &&
      again2.inDelay === "1" &&
      again2.after === "0.6",
    JSON.stringify(again2),
  );
  await engine(() => window.__motionInspector.exitReplay());

  // A finished animation set to rate 0 reads as running but stays at its end: the take keeps the held end.
  const stopped = await engine(async () => {
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const el = document.createElement("div");
    document.body.append(el);
    const mi = window.__motionInspector;
    mi.startRecording();
    const a = el.animate([{ opacity: 0.2 }, { opacity: 0.6 }], { duration: 100, fill: "forwards" });
    await pause(400);
    a.playbackRate = 0;
    await pause(400);
    const out = { state: a.playState, live: getComputedStyle(el).opacity };
    mi.stopRecording();
    mi.seek(700);
    return { ...out, inTake: getComputedStyle(el).opacity };
  });
  check(
    "a finished animation the page sets to rate 0 keeps its held end in the take",
    stopped.live === "0.6" && stopped.inTake === "0.6",
    JSON.stringify(stopped),
  );
  await engine(() => window.__motionInspector.exitReplay());

  // A CSS animation the page paused stays paused after leaving a take.
  await engine(() => {
    const style = document.createElement("style");
    style.textContent =
      "@keyframes apex-spin { to { rotate: 360deg } } #apex-loop, #apex-held { animation: apex-spin 4s linear infinite } #apex-held.held { animation-play-state: paused }";
    document.head.append(style);
    for (const id of ["apex-loop", "apex-held"]) {
      const el = document.createElement("div");
      el.id = id;
      document.body.append(el);
    }
    document.getElementById("apex-loop").getAnimations()[0].pause();
    document.getElementById("apex-held").className = "held"; // paused by the style, not the page
  });
  await wait(100);
  await engine(() => window.__motionInspector.startRecording());
  await wait(300);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.exitReplay());
  await wait(100);
  const loop = await engine(() => {
    const a = document.getElementById("apex-loop").getAnimations()[0];
    return a ? a.playState : "none";
  });
  check(
    "a CSS animation the page paused is still paused after leaving a take",
    loop === "paused",
    loop,
  );
  // One its style paused goes on when the style lets it: a pause() of ours would hold it for good.
  const held = await engine(async () => {
    const el = document.getElementById("apex-held");
    const before = el.getAnimations()[0]?.playState;
    el.className = "";
    await new Promise((resolve) => setTimeout(resolve, 100));
    return [before, el.getAnimations()[0]?.playState];
  });
  check(
    "a CSS animation its style paused runs again when the style lets it, after a take",
    held[0] === "paused" && held[1] === "running",
    held.join(" → "),
  );

  // A click made with Enter has no pointer: while S is held it changes no scope and reaches the page.
  const trigger = await page.locator(".account-trigger").boundingBox();
  await page.keyboard.down("s");
  await page.mouse.click(trigger.x + 5, trigger.y + 5);
  await page.keyboard.up("s");
  const before = (await state()).scopeCount;
  await engine(() => {
    const button = document.createElement("button");
    button.id = "apex-button";
    button.textContent = "Apex";
    button.addEventListener("click", () => (button.dataset.clicked = "yes"));
    document.body.append(button);
    button.focus();
  });
  await page.keyboard.down("s");
  await page.keyboard.press("Enter");
  await page.keyboard.up("s");
  const after = (await state()).scopeCount;
  const clicked = await engine(() => document.getElementById("apex-button").dataset.clicked);
  check(
    "with S held, Enter on a focused button leaves the scope alone and clicks the button",
    before === 1 && after === 1 && clicked === "yes",
    `scope ${before} → ${after}, clicked ${clicked}`,
  );
});
