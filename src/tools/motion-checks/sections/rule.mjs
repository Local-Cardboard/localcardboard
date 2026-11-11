import {
  page,
  engine,
  state,
  wait,
  setSpeed,
  liftCard,
  hoverTake,
  check,
  section,
} from "../harness.mjs";

// ================================================================ the stylesheet rule behind each motion
section("rule", async () => {
  // Each transition or animation in the copy names the rule that sets it (#260).
  const elementLine = (copy, kind) =>
    copy.match(new RegExp(`^${kind}: [^\\n]*`, "m"))?.[0] ?? `no ${kind} line in the copy`;
  const cardCopy = (await hoverTake()).copy;
  check(
    "the hover lift's copy names the global rule that sets its transition, by its selector alone",
    /^Transitions: [^\n]*transform 150ms ease-out — set by \.card$/m.test(cardCopy),
    elementLine(cardCopy, "Transitions"),
  );
  await engine(() => window.__motionInspector.exitReplay());
  // The module's hover rule shortens the base rule's 300ms transition, so it is the
  // one named on the way in; on the way out the base rule (a var() shorthand) is.
  await page.mouse.move(5, 5);
  const nudge = page.locator("text=Hover to nudge");
  await nudge.scrollIntoViewIfNeeded();
  await engine(() => window.__motionInspector.startRecording());
  await nudge.hover();
  await wait(400);
  await page.mouse.move(5, 5);
  await wait(500);
  await engine(() => window.__motionInspector.stopRecording());
  const nudgeCopyAt = async (marker) => {
    const t = (await state()).replay.markers[marker];
    await engine((t) => window.__motionInspector.seek(t), t + 40);
    return engine(() => window.__motionInspector.buildExport([], "moderate"));
  };
  const inCopy = await nudgeCopyAt(0);
  check(
    "a motion set by a CSS-module rule names the rule by its local name and the module's file",
    /^Transitions: transform 120ms ease-out — set by \.nudge:hover in hover-cards\.module\.css$/m.test(
      inCopy,
    ),
    elementLine(inCopy, "Transitions"),
  );
  const outCopy = await nudgeCopyAt(1);
  check(
    "…and the way back names the base rule, whose shorthand holds a var()",
    /^Transitions: transform 300ms ease-out — set by \.nudge in hover-cards\.module\.css$/m.test(
      outCopy,
    ),
    elementLine(outCopy, "Transitions"),
  );
  await engine(() => window.__motionInspector.exitReplay());
  // A live frame, slowed and frozen with no take (Inspect keeps the frozen page's hover).
  await page.mouse.move(5, 5);
  await engine(() => window.__motionInspector.toggleInspect());
  await setSpeed(0.1);
  await liftCard.hover();
  await wait(400);
  await page.keyboard.press("Alt+KeyP");
  const liveCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  await page.keyboard.press("Alt+KeyP");
  await setSpeed(1);
  await engine(() => window.__motionInspector.toggleInspect());
  check(
    "a live copy names the rule too",
    /^Transitions: [^\n]*transform 150ms ease-out — set by \.card$/m.test(liveCopy),
    elementLine(liveCopy, "Transitions"),
  );
  await page.mouse.move(5, 5);
  // The page's intro: `.section` sets the keyframes; `.section:nth-child(2)` only delays one.
  await Promise.all([page.waitForEvent("load"), page.keyboard.press("Shift+KeyL")]);
  await wait(1500);
  await page.keyboard.press("Shift+KeyR");
  await wait(150);
  await engine(() => window.__motionInspector.seek(150));
  const introCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const introLines = introCopy.match(/^Animations: section-in [^\n]*/gm) ?? [];
  check(
    "a keyframes animation names the rule that sets `animation`, not one that only delays it",
    introLines.length > 1 && introLines.every((l) => l.endsWith(" — set by .section")),
    introLines.join(" | ") || elementLine(introCopy, "Animations"),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await page.reload();
  await wait(600);
});
