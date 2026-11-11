import {
  page,
  engine,
  state,
  wait,
  sequenceOf,
  spansIn,
  motionSpans,
  inPanel,
  shadowHas,
  shadowText,
  check,
  section,
} from "../harness.mjs";

// ================================================================ step 3 and fixes
section("step-3", async () => {
  // Frozen: → steps the page one frame; inspect shows the element under the pointer.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click(".account-trigger");
  await wait(700);
  await page.click(".account-trigger");
  await wait(120);
  await page.keyboard.press("Alt+KeyP");
  const op0 = await engine(() => Number(getComputedStyle(document.querySelector(".menu")).opacity));
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  const op1 = await engine(() => Number(getComputedStyle(document.querySelector(".menu")).opacity));
  check(
    "frozen: → steps the page one frame at a time",
    op1 < op0 && (await state()).frozen,
    `opacity ${op0.toFixed(4)} → ${op1.toFixed(4)} after 6 frames`,
  );
  const liveExport = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "triggers: click → data-state change → transitions, evidence-graded",
    /## Triggers \(evidence-graded, not causation claims\)\n\n- click on "Account" @ -?\d+ms\n  - data-state changed on Account menu \(open → closed\) \(\+\d+ms, handler\) → "opacity", "transform" started/.test(
      liveExport,
    ),
    liveExport.split("## Triggers")[1]?.split("\n\n")[1],
  );
  await page.keyboard.press("Shift+KeyI");
  const mBox = await page.locator(".menu").boundingBox();
  await page.mouse.move(mBox.x + mBox.width / 2, mBox.y + 2); // its padding, not an item
  await wait(400);
  const inspectCard = (await shadowText(".inspect-card")) ?? "";
  check(
    "inspect: card for the closing menu under the pointer (pointer-events: none)",
    inspectCard.startsWith('div.menu "Account menu"') && /opacity @ \d+%/.test(inspectCard),
    inspectCard.slice(0, 120),
  );
  const focusExport = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "the copy's interaction state names the focused element by its label",
    focusExport.includes('- Focused: button.account-trigger "Account"'),
    focusExport.match(/Interaction state:[^#]*/)?.[0],
  );
  check("inspect: no shield, the frozen page gets hover and clicks", !(await shadowHas(".shield")));
  await page.keyboard.press("Shift+KeyI");
  await page.keyboard.press("Alt+KeyP");
  await wait(800);

  // ⇧F: ambient filter.
  await page.keyboard.press("Shift+KeyF");
  await page.keyboard.press("Shift+KeyF");
  await wait(50);
  check(
    "⇧F cycles the ambient filter and says so",
    (await state()).filter === "all" &&
      (await shadowText(".tip")) === "Ambient filter: all animations⇧F",
  );
  const allExport = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "'all animations' lists the ambient pulse",
    /## Ambient animations \(filter: all animations\)\n\n- span\.sync-dot/.test(allExport),
  );
  await page.keyboard.press("Shift+KeyF");
  check(
    "…and back to involved (summarized, Lapse wording)",
    (await state()).filter === "involved" &&
      /filter 'active' or 'all animations' lists them\./.test(
        await engine(() => window.__motionInspector.buildExport([], "moderate")),
      ),
  );

  // Hold S + click: scope the next take.
  await page.locator("[data-feedback]").scrollIntoViewIfNeeded();
  const demo = await page.locator(".feedback-demo").boundingBox();
  await page.keyboard.down("s");
  await page.mouse.move(demo.x + 10, demo.y + 10);
  await wait(100);
  check("hold S: the element under the pointer is outlined", await shadowHas(".scope-box.picking"));
  await page.mouse.click(demo.x + 10, demo.y + 10);
  await page.keyboard.up("s");
  await wait(50);
  check(
    "S + click scopes an element (the click doesn't reach the app)",
    (await state()).scopeCount === 1 &&
      (await shadowHas(".scope-box")) &&
      (await shadowText(".badge")) === "1",
  );
  await page.keyboard.press("Shift+KeyR");
  await wait(100);
  check(
    "scoped take: animations outside the scope hold still",
    (await engine(() =>
      document
        .querySelector(".sync-dot")
        .getAnimations()
        .every((a) => a.playState === "paused"),
    )) === true,
  );
  await page.click(".feedback-trigger");
  await wait(500);
  await page.keyboard.type("Hi!");
  await page.click(".feedback-send");
  await page.waitForSelector(".feedback-sent");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);
  await page.keyboard.press("Shift+KeyR");
  await wait(100);
  let st = await state();
  check(
    "scoped take: pulse resumes after stopping, header says scoped",
    st.replay.scoped === 1 &&
      /scoped to 1 element\)/.test(
        await engine(() => window.__motionInspector.buildExport([], "brief")),
      ),
  );
  await engine(() => window.__motionInspector.seek(350));
  const takeCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const spans = motionSpans(takeCopy);
  check(
    "a take's copy holds a Sequence, not Triggers: the click on Feedback, then what it started, in time order",
    !takeCopy.includes("## Triggers") &&
      // The button Motion mounts again at the end is another element: one of them says its place.
      /^- \d+ms click button\.feedback-trigger(:nth-child\(1\))? "Feedback" \(handler\)\n  - \d+–\d+ms button\.feedback-trigger(:nth-child\(1\))? "Feedback": opacity 1 → 0; filter blur\(0px\) → blur\(4px\) /.test(
        sequenceOf(takeCopy),
      ) &&
      spans.length > 2 &&
      spans.every(([start], i) => i === 0 || start >= spans[i - 1][0]),
    sequenceOf(takeCopy),
  );
  // Trimmed to start after the click's own motions end: only what moves in the range.
  const clickGroup = sequenceOf(takeCopy).split(/\n(?=- )/)[0];
  const clickEnd = Math.max(...spansIn(clickGroup).map(([, end]) => end));
  await engine((from) => window.__motionInspector.setTrim(from, Infinity), clickEnd + 20);
  const trimmedCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const { inPoint, outPoint } = (await state()).replay;
  const trimmedSpans = motionSpans(trimmedCopy);
  check(
    "after trimming, the Sequence holds only motions inside the trim range",
    new RegExp(
      `^## Sequence, trimmed to ${Math.round(inPoint)}–${Math.round(outPoint)}ms`,
      "m",
    ).test(trimmedCopy) &&
      !/click button\.feedback-trigger/.test(sequenceOf(trimmedCopy)) &&
      trimmedSpans.length > 0 &&
      trimmedSpans.every(([start, end]) => end >= inPoint && start <= outPoint),
    `${Math.round(inPoint)}–${Math.round(outPoint)}ms: ${sequenceOf(trimmedCopy)}`,
  );
  await engine(() => window.__motionInspector.setTrim(0, Infinity));
  const briefCopy = await engine(() => window.__motionInspector.buildExport([], "brief"));
  check(
    "brief withholds the Sequence",
    briefCopy.includes("sequence, source files") && !briefCopy.includes("## Sequence"),
  );

  // Bigger track, Shift for fine scrubbing.
  const tb = await inPanel(".track").boundingBox();
  check(
    "the track is wide enough to scrub precisely",
    tb.width >= 300,
    `${Math.round(tb.width)}px`,
  );
  const D3 = st.replay.duration;
  const msPerPx = D3 / (tb.width - 20);
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
  await page.mouse.down();
  const tA = (await state()).replay.time;
  await page.keyboard.down("Shift");
  await page.mouse.move(tb.x + tb.width / 2 + 80, tb.y + tb.height / 2, { steps: 4 });
  const tB = (await state()).replay.time;
  await page.keyboard.up("Shift");
  await page.mouse.up();
  check(
    "Shift-drag scrubs 8× finer",
    Math.abs(tB - tA - (80 * msPerPx) / 8) < msPerPx * 1.5,
    `80px moved ${(tB - tA).toFixed(1)}ms (1:1 would be ${(80 * msPerPx).toFixed(0)}ms)`,
  );

  // Annotate from the bar: our bar is never annotated; pins on the track.
  await inPanel("button[aria-label='Annotate']").click();
  await wait(400);
  await inPanel("button[aria-label^='Detail level']").click();
  await wait(400);
  check(
    "annotation mode: clicking the bar doesn't annotate it",
    !(await page.evaluate(() => !!document.querySelector("[data-annotation-popup]"))),
  );
  await engine(() => window.__motionInspector.cycleDetail()); // undo the detail click (cycle back round)
  await engine(() => window.__motionInspector.cycleDetail());
  await engine(() => window.__motionInspector.cycleDetail());
  await engine(() => window.__motionInspector.seek(350));
  await page.locator(".feedback-input").click({ position: { x: 30, y: 70 } }); // step 2's marker sits at the center
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("pin me");
  await page.keyboard.press("Enter");
  await wait(400);
  check(
    "the annotation shows as a pin on the track",
    JSON.stringify((await state()).replay.pins.map((p) => [Math.round(p.time), p.comment])) ===
      JSON.stringify([[350, "pin me"]]) && (await inPanel(".pin").count()) === 1,
  );
  await inPanel("button[aria-label='Annotate']").click();
  await wait(300);
  check(
    "…and the annotate button turns annotation mode off again",
    (await engine(() =>
      document
        .querySelector("agentation-toolbar")
        .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
        .getAttribute("aria-expanded"),
    )) === "false",
  );
  await engine(() => window.__motionInspector.seek(0));
  await inPanel(".pin").click();
  check("clicking a pin jumps to its moment", Math.round((await state()).replay.time) === 350);

  // Inspect while scrubbing: card from the recording; clicks stay off the app.
  await page.keyboard.press("Shift+KeyI");
  await page.locator(".feedback-input").hover();
  await wait(400);
  check(
    "scrub inspect: card for the hovered element",
    ((await shadowText(".inspect-card")) ?? "").startsWith("textarea.feedback-input"),
  );
  await page.locator(".feedback-cancel").click();
  await wait(200);
  check(
    "scrub inspect: clicks don't reach the app (its state is at the end of the take)",
    (await engine(() => document.querySelector("[data-feedback]").dataset.stage)) === "open",
  );
  await page.keyboard.press("Shift+KeyI");
  await inPanel("button[aria-label='Discard take']").click();
  await wait(200);
  // The take's own scope cleared when it ended; scope again, then clear it by the background.
  await engine(() =>
    window.__motionInspector.toggleScope(document.querySelector(".feedback-demo")),
  );
  const rescoped = (await state()).scopeCount;
  await page.keyboard.down("s");
  await page.mouse.click(10, 300);
  await page.keyboard.up("s");
  check(
    "S + click on the page background clears the scope",
    rescoped === 1 && (await state()).scopeCount === 0,
  );
});
