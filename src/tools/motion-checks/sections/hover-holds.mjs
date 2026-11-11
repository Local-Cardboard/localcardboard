import {
  page,
  engine,
  state,
  wait,
  sequenceOf,
  liftOf,
  cardLift,
  liftLine,
  hoverTake,
  check,
  section,
} from "../harness.mjs";

// ================================================================ a finished hover holds in a take
section("hover-holds", async () => {
  // Replay can't put the pointer back over an element, so the card dropped back to
  // rest when its lift's ghost ended (README.md, "Held end values").
  const seekTo = (t) => engine((t) => window.__motionInspector.seek(t), t);
  const moderateCopy = () => engine(() => window.__motionInspector.buildExport([], "moderate"));
  const heldTake = await hoverTake(() => wait(1500));
  await seekTo(heldTake.hoverAt + 400);
  const heldLift = await cardLift();
  const heldCopy = await moderateCopy();
  const cardInspect = () =>
    engine(() => window.__motionInspector.command("inspect", { selector: ".card" }));
  const heldCard = await cardInspect();
  check(
    "400ms after the hover in a take, the card is still lifted",
    Math.abs(heldLift - 2) < 0.01,
    `${heldLift.toFixed(2)}px`,
  );
  check(
    "…and its transition reads as finished, not running, in the copy and on the inspect card",
    heldCopy.includes("Nothing is animating at this frame.") &&
      heldCard.lines.some((l) => l.includes("transform @ done")),
    `${liftLine(heldCopy)}, card: ${heldCard.lines.join(" | ")}`,
  );
  await seekTo(heldTake.hoverAt + 1300);
  const lateLift = await cardLift();
  const lateCopy = await moderateCopy();
  const lateCard = await cardInspect();
  check(
    "a second after it finished, the held value is no longer in the copy or on the inspect card",
    Math.abs(lateLift - 2) < 0.01 &&
      // The Sequence lists the lift; the moment's own sections don't hold it.
      !lateCopy.replace(sequenceOf(lateCopy), "").includes("translateY(-2px)") &&
      lateCard.lines[0] === "Not animating at this frame",
    `${lateLift.toFixed(2)}px, ${liftLine(lateCopy)}, card: ${lateCard.lines[0]}`,
  );
  await seekTo((await state()).replay.duration);
  check("…and it holds until the take ends", Math.abs((await cardLift()) - 2) < 0.01);
  await engine(() => window.__motionInspector.exitReplay());

  await hoverTake(async () => {
    await wait(400);
    await page.mouse.move(5, 5);
    await wait(500);
  });
  const leftAt = (await state()).replay.markers[1];
  await seekTo(leftAt - 30);
  const beforeLeaving = await cardLift();
  await seekTo(leftAt + 300);
  const afterLeaving = await cardLift();
  await seekTo((await state()).replay.duration);
  const atTheEnd = await cardLift();
  check(
    "once the pointer leaves the card in the take, it is back at rest from then on",
    Math.abs(beforeLeaving - 2) < 0.01 && afterLeaving === 0 && atTheEnd === 0,
    JSON.stringify({ leftAt, beforeLeaving, afterLeaving, atTheEnd }),
  );
  await engine(() => window.__motionInspector.exitReplay());

  // The same for a look that keyboard focus reached through a transition. The focus
  // is taken away before scrubbing, as it is when Ronny goes on to use the bar.
  await engine(() => document.querySelector(".account-trigger").focus());
  await engine(() => window.__motionInspector.startRecording());
  await page.keyboard.press("Tab");
  const focusVisible = await engine(() =>
    document.activeElement.matches(".focus-lift:focus-visible"),
  );
  await wait(500);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => document.activeElement.blur());
  const focusedAt = (await state()).replay.markers[0];
  await seekTo(focusedAt + 400);
  const focusLift = await liftOf(".focus-lift");
  check(
    "a keyboard-focused look reached through a transition holds the same way",
    focusVisible && Math.abs(focusLift - 2) < 0.01,
    `focus-visible ${focusVisible}, ${focusLift.toFixed(2)}px`,
  );
  await engine(() => window.__motionInspector.exitReplay());
});
