import { page, engine, wait, setSpeed, sequenceOf, check, section } from "../harness.mjs";

// ================================================================ a take lists only what the page did (#270)
section("take-lists", async () => {
  const mi = (fn, arg) => engine(fn, arg);
  // A take, left on the timeline, copied at Moderate.
  const copyOf = () => mi(() => window.__motionInspector.buildExport([], "moderate"));

  // Finding 3: Motion's feature test animates a <div> that was never in the page.
  await Promise.all([page.waitForEvent("load"), page.keyboard.press("Shift+KeyL")]);
  await wait(1500);
  await page.keyboard.press("Shift+KeyR");
  await wait(150);
  const loadCopy = await copyOf();
  const plainDiv = sequenceOf(loadCopy)
    .split("\n")
    .filter((l) => /\bdiv: /.test(l));
  check(
    "a page-load take lists no motion on a plain div",
    plainDiv.length === 0 && /section\.section/.test(sequenceOf(loadCopy)),
    plainDiv[0] ?? sequenceOf(loadCopy).slice(0, 200),
  );
  await mi(() => window.__motionInspector.exitReplay());
  await page.reload();
  await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
  await wait(1500);

  // An element never in the page is skipped; one removed later in the take still counts.
  await mi(() => window.__motionInspector.startRecording());
  await mi(() => {
    const fade = [{ opacity: 0 }, { opacity: 1 }];
    const never = document.createElement("div");
    never.id = "never-in-page";
    never.animate(fade, { duration: 600 });
    const gone = document.createElement("div");
    gone.id = "removed-later";
    gone.textContent = "removed later";
    document.body.append(gone);
    gone.animate(fade, { duration: 600 });
    setTimeout(() => gone.remove(), 200);
  });
  await wait(800);
  await mi(() => window.__motionInspector.stopRecording());
  const elementCopy = await copyOf();
  check(
    "an animation on an element that was never in the page is left out",
    !/never-in-page/.test(elementCopy),
    sequenceOf(elementCopy).slice(0, 200),
  );
  check(
    "…but an element removed later in the take still counts",
    /removed-later/.test(elementCopy),
    sequenceOf(elementCopy).slice(0, 200),
  );
  await mi(() => window.__motionInspector.exitReplay());

  // Finding 4: a freeze in a take has no frames, and is not a dropped-frame cluster.
  await mi(() => window.__motionInspector.startRecording());
  await wait(400);
  await mi(() => window.__motionInspector.freeze());
  await wait(700);
  await mi(() => window.__motionInspector.unfreeze());
  await wait(400);
  await mi(() => window.__motionInspector.stopRecording());
  const frozenCopy = await copyOf();
  check(
    "a take with a 0.7s freeze in it reads No dropped-frame clusters detected",
    frozenCopy.includes("- No dropped-frame clusters detected"),
    frozenCopy.match(/- Dropped-frame clusters: [^\n]*/)?.[0],
  );
  await mi(() => window.__motionInspector.exitReplay());

  // Stepping a frozen page is frozen time too, and a step runs at no speed.
  await mi(() => window.__motionInspector.startRecording());
  await wait(300);
  await mi(() => {
    window.__motionInspector.freeze();
    window.__motionInspector.setSpeed(0.1);
  });
  for (let i = 0; i < 3; i++) {
    await wait(350);
    await mi(() => window.__motionInspector.stepFrozen());
  }
  await mi(() => {
    window.__motionInspector.unfreeze();
    window.__motionInspector.setSpeed(1);
  });
  await wait(300);
  await mi(() => window.__motionInspector.stopRecording());
  const steppedCopy = await copyOf();
  check(
    "stepping a frozen page in a take is no dropped-frame cluster, and names no speed it never ran at",
    steppedCopy.includes("- No dropped-frame clusters detected") &&
      /recorded at 1×, display/.test(steppedCopy),
    steppedCopy.match(/## Performance.*|- Dropped-frame clusters: [^\n]*/g)?.join(" | "),
  );
  await mi(() => window.__motionInspector.exitReplay());

  // Finding 5: the header names every speed the take was recorded at.
  await mi(() => window.__motionInspector.startRecording());
  await wait(300);
  await setSpeed(0.1);
  await wait(600);
  await setSpeed(1);
  await wait(300);
  await mi(() => window.__motionInspector.stopRecording());
  const speedCopy = await copyOf();
  check(
    "a take at 1×, then 0.1×, then 1× says both speeds in its header",
    /## Performance \(\w+[^,]*, recorded at 1× and 0\.1×,/.test(speedCopy),
    speedCopy.match(/## Performance.*/)?.[0],
  );
  await mi(() => window.__motionInspector.exitReplay());
  await mi(() => window.__motionInspector.startRecording());
  await wait(300);
  await mi(() => window.__motionInspector.stopRecording());
  const oneSpeed = await copyOf();
  check(
    "a take at one speed names only that speed",
    /recorded at 1×, display/.test(oneSpeed),
    oneSpeed.match(/## Performance.*/)?.[0],
  );
  await mi(() => window.__motionInspector.exitReplay());
});
