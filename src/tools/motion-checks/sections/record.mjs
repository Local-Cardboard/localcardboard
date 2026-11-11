import {
  page,
  engine,
  state,
  wait,
  setSpeed,
  inPanel,
  barButtons,
  check,
  section,
} from "../harness.mjs";

// ================================================================ step 2: record and scrub
section("record", async () => {
  await engine(() => localStorage.setItem("motion-inspector:panel-slot", "bottom-left"));
  // Agentation's own toolbar must never show, not even while the page loads: watch
  // every frame of the next load for it (its button flashed beside our bar on
  // Ronny's phone, Nov 10, 2026).
  await page.addInitScript(() => {
    const until = performance.now() + 4000;
    const look = () => {
      const host = document.querySelector("agentation-toolbar");
      const bar = host?.shadowRoot?.querySelector("[data-agentation-toolbar]");
      if (
        bar &&
        getComputedStyle(bar).visibility !== "hidden" &&
        getComputedStyle(host).opacity !== "0"
      )
        window.__agentationShowed = true;
      window.__agentationSeen ||= !!bar;
      if (performance.now() < until) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.reload();
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  await page.locator("[data-feedback]").scrollIntoViewIfNeeded();
  check(
    "Agentation's own toolbar never shows while the page loads",
    await page.evaluate(() => window.__agentationSeen === true && !window.__agentationShowed),
    JSON.stringify(
      await page.evaluate(() => ({
        seen: window.__agentationSeen,
        showed: window.__agentationShowed,
      })),
    ),
  );

  await page.keyboard.press("Shift+KeyR");
  await wait(100);
  check(
    "⇧R starts recording; the bar becomes the stop button",
    (await state()).mode === "recording" && (await inPanel(".stop").count()) === 1,
  );
  await page.click(".feedback-trigger");
  await wait(500);
  await page.keyboard.type("Hi!");
  await wait(200);
  await page.click(".feedback-send");
  await page.waitForSelector(".feedback-sent");
  await page.waitForSelector(".feedback-trigger");
  await wait(600);
  await page.keyboard.press("Shift+KeyR");
  await wait(100);
  let st = await state();
  const D = st.replay?.duration ?? 0;
  check(
    "⇧R again stops; the timeline opens at 0",
    st.mode === "replay" && st.replay.time === 0 && D > 2500,
    `duration ${Math.round(D)}ms`,
  );
  check(
    "markers where animations start",
    st.replay.markers.length >= 3,
    st.replay.markers.map(Math.round).join(", "),
  );
  const replayButtons = await barButtons();
  check(
    "timeline bar: back, play, track, inspect, annotate, detail, copy, more",
    JSON.stringify(replayButtons) ===
      JSON.stringify([
        "Discard take",
        "Play",
        "Inspect",
        "Annotate",
        "Detail level: Moderate",
        "Copy animation state",
        "More",
      ]) && (await inPanel(".track").count()) === 1,
    JSON.stringify(replayButtons),
  );
  check(
    "scrubbing: the page is shielded",
    await page.evaluate(
      () => !!document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".shield"),
    ),
  );

  // Walk the take and read the real DOM at each moment.
  const probe = () =>
    engine(() => {
      const fb = document.querySelector("[data-feedback]");
      const input = document.querySelector(".feedback-input");
      const blurs = [...fb.children].map((c) =>
        parseFloat((getComputedStyle(c).filter.match(/blur\(([\d.]+)px\)/) || [0, 0])[1]),
      );
      return {
        trigger: !!document.querySelector(".feedback-trigger"),
        input: input ? input.value : null,
        spinner: !!document.querySelector(".spinner"),
        sent: !!document.querySelector(".feedback-sent"),
        midBlur: blurs.some((b) => b > 0.3 && b < 3.7),
      };
    });
  const seen = [];
  let midBlur = false;
  for (let t = 0; t <= D; t += 40) {
    await engine((t) => window.__motionInspector.seek(t), t);
    const p = await probe();
    midBlur ||= p.midBlur;
    const key = p.sent
      ? "sent"
      : p.spinner
        ? "sending"
        : p.input === "Hi!"
          ? "typed"
          : p.input === ""
            ? "open"
            : p.trigger
              ? "closed"
              : "?";
    if (seen[seen.length - 1] !== key) seen.push(key);
  }
  check(
    "scrubbing rebuilds the real DOM: closed → open → typed → sending → sent → closed",
    ["closed", "open", "typed", "sending", "sent", "closed"].every(
      (k, i, arr) => seen.indexOf(k, i ? seen.indexOf(arr[i - 1]) : 0) >= 0,
    ) &&
      seen[0] === "closed" &&
      seen[seen.length - 1] === "closed",
    seen.join(" → "),
  );
  check("…including mid-crossfade blur frames", midBlur);

  // Drag the track.
  const trackBox = await inPanel(".track").boundingBox();
  await page.mouse.move(
    trackBox.x + 10 + (trackBox.width - 20) * 0.3,
    trackBox.y + trackBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    trackBox.x + 10 + (trackBox.width - 20) * 0.5,
    trackBox.y + trackBox.height / 2,
    { steps: 5 },
  );
  await wait(50);
  const dragged = (await state()).replay.time;
  check(
    "dragging the track scrubs",
    Math.abs(dragged - D * 0.5) < D * 0.03,
    `${Math.round(dragged)}ms of ${Math.round(D)}ms`,
  );
  check(
    "…with the ms readout showing",
    (await inPanel(".ms[data-visible]").count()) === 1 &&
      (await inPanel(".ms").textContent()) === `${Math.round(dragged)}ms`,
  );
  await page.mouse.up();
  await page.keyboard.press("ArrowRight");
  const stepped = (await state()).replay.time;
  check(
    "→ steps one recorded frame",
    stepped > dragged && stepped - dragged < 40,
    `+${(stepped - dragged).toFixed(1)}ms`,
  );
  await page.keyboard.press("ArrowLeft");
  check("← steps back", (await state()).replay.time < stepped);
  await engine((t) => window.__motionInspector.seek(t), D * 0.9);
  const hb = await inPanel("[data-handle='out']").boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 - (trackBox.width - 20) * 0.25, hb.y + hb.height / 2, {
    steps: 4,
  });
  await page.mouse.up();
  const trimmed = (await state()).replay;
  check(
    "the right handle trims the end; the playhead stays inside",
    trimmed.outPoint > D * 0.65 &&
      trimmed.outPoint < D * 0.85 &&
      Math.abs(trimmed.time - trimmed.outPoint) < 1,
    `out ${Math.round(trimmed.outPoint)}ms, playhead ${Math.round(trimmed.time)}ms`,
  );
  await engine(() =>
    window.__motionInspector.setTrim(0, window.__motionInspector.getState().replay.duration),
  );

  // Export at a recorded moment: the sending frame.
  let sendingAt = null;
  for (let t = 0; t <= D && sendingAt === null; t += 40) {
    await engine((t) => window.__motionInspector.seek(t), t);
    if ((await probe()).spinner) sendingAt = t + 120;
  }
  await engine((t) => window.__motionInspector.seek(t), sendingAt);
  await engine(() => window.__motionInspector.setFilter("all"));
  const recExport = await engine(() => window.__motionInspector.buildExport([], "granular"));
  await engine(() => window.__motionInspector.setFilter("involved"));
  check(
    'export header: "at Xms into Yms recording"',
    recExport.startsWith(
      `# Animation State at ${Math.round(sendingAt)}ms into ${Math.round(D)}ms recording`,
    ),
    recExport.split("\n")[0],
  );
  check(
    "…lists the spinner (an @keyframes loop, filter 'all animations') at that moment",
    /spin/.test(recExport),
    "",
  );

  // Annotate a recorded moment through Agentation.
  await page.keyboard.press("Shift+KeyA");
  await wait(400);
  check(
    "⇧A opens Agentation; the shield steps aside",
    (await page.evaluate(
      () => !document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".shield"),
    )) === true,
  );
  await page.locator(".feedback-input").click();
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("spinner should be smaller");
  await page.keyboard.press("Enter");
  await wait(400);
  await page.keyboard.press("Shift+KeyC");
  await wait(500);
  const recCopy = (await engine(() => window.__motionInspector.lastCopy))?.text ?? "";
  check(
    'annotation pinned to the moment, Lapse-style: "— at Xms"',
    new RegExp(`### \\d+\\. "spinner should be smaller" — at ${Math.round(sendingAt)}ms\\n`).test(
      recCopy,
    ),
  );
  check(
    "…and the copy is a recording export",
    recCopy.includes(
      `# Animation State at ${Math.round(sendingAt)}ms into ${Math.round(D)}ms recording`,
    ),
  );
  await page.keyboard.press("Shift+KeyA");
  await wait(300);

  // ⇧I lifts the shield; play runs the take.
  await page.keyboard.press("Shift+KeyI");
  await wait(50);
  check(
    "⇧I: inspect on, no shield",
    (await state()).inspect === true &&
      (await page.evaluate(
        () =>
          !document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".shield"),
      )),
  );
  await page.keyboard.press("Shift+KeyI");
  await engine(() => window.__motionInspector.seek(0));
  await inPanel("button[aria-label='Play']").click();
  await wait(500);
  const playing = (await state()).replay;
  check(
    "play runs the take in real time",
    playing.playing && playing.time > 300 && playing.time < 800,
    `${Math.round(playing.time)}ms after 500ms`,
  );
  await page.keyboard.press("Alt+KeyP");
  check(
    "Alt+P pauses playback on the timeline",
    (await state()).replay.playing === false && (await state()).mode === "replay",
  );

  // Discard: back to the app's own end state, live.
  await inPanel("button[aria-label='Discard take']").click();
  await wait(100);
  const back = await engine(() => ({
    mode: window.__motionInspector.getState().mode,
    frozen: window.__motionInspector.getState().frozen,
    ghosts: document.getAnimations().filter((a) => a.id === "motion-inspector-ghost").length,
    sheet: !!document.querySelector("[data-motion-inspector-replay]"),
    trigger: !!document.querySelector(".feedback-trigger"),
    form: !!document.querySelector(".feedback-form"),
    menuAnims: document.querySelector(".menu").getAnimations().length,
  }));
  check(
    "discard: live again, end state restored, nothing left behind",
    back.mode === "idle" &&
      !back.frozen &&
      back.ghosts === 0 &&
      !back.sheet &&
      back.trigger &&
      !back.form &&
      back.menuAnims === 0,
    JSON.stringify(back),
  );
  await page.click(".feedback-trigger");
  await page.waitForSelector(".feedback-input");
  check(
    "the app still works after scrubbing (React's DOM intact)",
    (await engine(() => document.querySelector("[data-feedback]").dataset.stage)) === "open",
  );
  await page.click(".feedback-cancel");
  await wait(500);

  // Recording time is animation time: a take at 0.25× counts virtual ms.
  await setSpeed(0.25);
  await page.keyboard.press("Shift+KeyR");
  await wait(1200);
  await page.keyboard.press("Shift+KeyR");
  const slowD = (await state()).replay?.duration ?? 0;
  check(
    "a 1.2s take at 0.25× lasts ~300ms of animation time",
    slowD > 250 && slowD < 360,
    `${Math.round(slowD)}ms`,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await setSpeed(1);
});
