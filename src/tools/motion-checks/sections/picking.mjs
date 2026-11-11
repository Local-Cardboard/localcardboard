import {
  page,
  engine,
  state,
  wait,
  setSpeed,
  inPanel,
  shadowText,
  liftCard,
  outlinedBy,
  check,
  section,
  ANNOTATIONS_KEY,
} from "../harness.mjs";

// ================================================================ picking: one rule (picker.ts)
section("picking", async () => {
  // The smallest visible thing under the pointer. The test page's picking section
  // marks every target with data-pick; `outlinedAt` names the one Inspect outlines.
  await page.locator("[data-pick='icon']").scrollIntoViewIfNeeded();
  await wait(100);
  const pickBox = (name) =>
    engine((name) => {
      const r = document.querySelector(`[data-pick="${name}"]`).getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    }, name);
  const middleOf = (b) => [b.x + b.w / 2, b.y + b.h / 2];
  const outlinedAt = async (x, y) => {
    await page.mouse.move(x, y);
    await wait(100);
    return outlinedBy(".inspect-box");
  };
  await engine(() => window.__motionInspector.toggleInspect());
  const icon = await pickBox("icon");
  const inLens = await outlinedAt(...middleOf(await pickBox("lens")));
  const onHandle = await outlinedAt(...middleOf(await pickBox("handle")));
  const inCorner = await outlinedAt(icon.x + icon.w - 3, icon.y + 3);
  check(
    "pointing at a part inside the icon outlines that part, not the icon",
    inLens === "lens" && onHandle === "handle" && inCorner === "icon",
    JSON.stringify({ inLens, onHandle, inCorner }),
  );
  const onFading = await outlinedAt(...middleOf(await pickBox("fading")));
  check(
    "pointing at the fading element with clicks off outlines it",
    onFading === "fading",
    `${onFading}`,
  );
  const onCover = await outlinedAt(...middleOf(await pickBox("cover")));
  check(
    "the covered element is never outlined; what covers it is",
    onCover === "cover",
    `${onCover}`,
  );
  const unseen = [];
  for (const name of ["hidden", "transparent", "in-transparent"])
    unseen.push(await outlinedAt(...middleOf(await pickBox(name))));
  check(
    "an element that is hidden or fully transparent (itself or through an ancestor) is never outlined",
    unseen.every((name) => name === "base"),
    JSON.stringify(unseen),
  );
  const barBox = await inPanel(".clip").boundingBox();
  const onBar = await outlinedAt(barBox.x + barBox.width / 2, barBox.y + barBox.height / 2);
  await page.keyboard.press("Shift+KeyA");
  await wait(400);
  await page.mouse.click(...middleOf(await pickBox("base")));
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  const popupBox = await page.locator("[data-annotation-popup]").boundingBox();
  const onPopup = await outlinedAt(popupBox.x + 12, popupBox.y + 12);
  check(
    "pointing at the inspector's bar or Agentation's interface outlines nothing",
    onBar === null && onPopup === null,
    JSON.stringify({ onBar, onPopup }),
  );
  await page.keyboard.press("Escape");
  await wait(300);

  // A near miss picks a thin or tiny shape (4px with a mouse), and only those.
  const stroke = await pickBox("stroke");
  const besideStroke = await outlinedAt(stroke.x + 6, stroke.y - 2);
  check(
    "aiming 2px beside the thin stroke outlines the stroke, not the icon",
    besideStroke === "stroke",
    `${besideStroke}`,
  );
  const dot = await pickBox("dot");
  const besideDot = await outlinedAt(dot.x - 3, dot.y + dot.h / 2);
  check("aiming 3px beside the tiny shape outlines it", besideDot === "dot", `${besideDot}`);
  const tray = await pickBox("tray");
  const besideTray = await outlinedAt(tray.x - 2, tray.y + tray.h / 2);
  check(
    "aiming 2px outside a large element (over 16px on both sides) does not pick it",
    besideTray === "other",
    `${besideTray}`,
  );
  const insideDot = await outlinedAt(dot.x + dot.w - 1, dot.y + dot.h / 2); // 3px from the second dot
  check(
    "a point inside one small element and within forgiveness of another picks the one it is inside",
    insideDot === "dot",
    `${insideDot}`,
  );
  // From below and from the right too: a hit test leaves out a box's bottom and right edges.
  const rule = await pickBox("rule");
  const aboveRule = await outlinedAt(rule.x + 20, rule.y - 2);
  const belowRule = await outlinedAt(rule.x + 20, rule.y + rule.h + 2);
  const rightOfDot2 = await pickBox("dot-2");
  const besideDot2 = await outlinedAt(rightOfDot2.x + rightOfDot2.w + 3, dot.y + dot.h / 2);
  check(
    "a near miss works from every side: above and below a hairline, right of a dot",
    aboveRule === "rule" && belowRule === "rule" && besideDot2 === "dot-2",
    JSON.stringify({ aboveRule, belowRule, besideDot2 }),
  );
  // A link that wraps: its box spans both lines, but the words before it are the paragraph's.
  const wrap = await pickBox("wrap-text");
  const beforeLink = await outlinedAt(wrap.x + 8, wrap.y + 8);
  check(
    "words beside a link that wraps are the paragraph's, not the link's box",
    beforeLink === "wrap-text",
    `${beforeLink}`,
  );
  // Tiny things a near miss must not reach: a transparent one, a covered one, and
  // one that belongs to Agentation's interface (its markers carry this attribute).
  await engine(() => {
    const tiny = "position: absolute; top: 20px; width: 6px; height: 6px; background: #e8590c;";
    const wrap = document.createElement("div");
    wrap.id = "near-miss-fixture";
    wrap.dataset.pick = "fixture";
    wrap.style.cssText =
      "position: fixed; left: 20px; top: 200px; width: 240px; height: 46px; background: #eee;";
    wrap.innerHTML = `
      <i data-pick="tiny-unseen" style="${tiny} left: 20px; opacity: 0"></i>
      <i data-pick="tiny-covered" style="${tiny} left: 90px"></i>
      <b data-pick="tiny-cover" style="position: absolute; left: 80px; top: 10px; width: 26px; height: 26px; background: #333"></b>
      <i data-pick="tiny-tool" data-annotation-marker style="${tiny} left: 160px"></i>`;
    document.body.appendChild(wrap);
  });
  const nearUnseen = await outlinedAt(20 + 20 - 3, 200 + 23);
  const nearCovered = await outlinedAt(20 + 80 - 3, 200 + 23); // 3px outside its cover too
  const nearTool = await outlinedAt(20 + 160 - 3, 200 + 23);
  check(
    "a near miss never reaches something invisible, covered, or part of Agentation's interface",
    nearUnseen === "fixture" && nearCovered === "fixture" && nearTool === "fixture",
    JSON.stringify({ nearUnseen, nearCovered, nearTool }),
  );
  await engine(() => document.getElementById("near-miss-fixture").remove());

  // ---- Annotate picks by the same rule: for the length of one click the inspector
  // answers Agentation's "what is at this point" with the picker's element.
  const overlayCount = (selector) =>
    engine(
      (selector) =>
        document.querySelector("[data-motion-inspector]").shadowRoot.querySelectorAll(selector)
          .length,
      selector,
    );
  // Agentation's own hover outline and label, where they show.
  const agentationHover = () =>
    engine(
      () =>
        [
          ...document
            .querySelector("agentation-toolbar")
            .shadowRoot.querySelectorAll('[class*="hoverHighlight"], [class*="hoverTooltip"]'),
        ].filter((el) => getComputedStyle(el).display !== "none").length,
    );
  const lastAnnotation = async () =>
    (await engine((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), ANNOTATIONS_KEY)).at(-1);
  const lastCapture = async () =>
    (await engine(() => window.__motionInspector.captures.all())).at(-1);
  // Agentation saves the box of the element it annotated, in page coordinates.
  const annotationOn = async (annotation, name) => {
    const b = await pickBox(name);
    const top = b.y + (await engine(() => scrollY));
    const a = annotation?.boundingBox;
    return (
      !!a &&
      Math.abs(a.x - b.x) < 1 &&
      Math.abs(a.y - top) < 1 &&
      Math.abs(a.width - b.w) < 1 &&
      Math.abs(a.height - b.h) < 1
    );
  };
  const annotateAt = async (x, y, note) => {
    await page.mouse.click(x, y);
    await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
    await wait(300);
    await page.keyboard.type(note);
    await page.keyboard.press("Enter");
    await wait(400);
  };
  const lookupRestored = () => engine(() => !Object.hasOwn(document, "elementFromPoint"));

  await engine(() => window.__motionInspector.toggleInspect()); // Annotate alone
  const fading = await pickBox("fading");
  const annotateOutline = await outlinedAt(...middleOf(fading));
  const chip = (await shadowText(".pick-chip")) ?? "";
  check(
    "with Annotate on, hovering shows one outline and a name chip, and none of Agentation's own",
    annotateOutline === "fading" &&
      (await overlayCount(".inspect-box")) === 1 &&
      chip.startsWith("div.pick-fading") &&
      (await agentationHover()) === 0,
    JSON.stringify({ annotateOutline, chip, agentationHover: await agentationHover() }),
  );
  check("…and no state card with Annotate alone", (await overlayCount(".inspect-card")) === 0);
  await annotateAt(...middleOf(fading), "leaving too fast");
  const fadingNote = await lastAnnotation();
  const fadingCapture = await lastCapture();
  check(
    "a click saves the annotation on the outlined element (the fading one, clicks off), and the capture is of it",
    fadingNote?.comment === "leaving too fast" &&
      (await annotationOn(fadingNote, "fading")) &&
      fadingNote.element.includes("Leaving") &&
      fadingCapture?.target?.selector === '[data-pick="fading"]',
    `${fadingNote?.element} ${JSON.stringify(fadingNote?.boundingBox)}, capture ${fadingCapture?.target?.selector}`,
  );
  const restoredBlocking = await lookupRestored();
  await annotateAt(stroke.x + 6, stroke.y - 2, "thicker");
  const strokeNote = await lastAnnotation();
  check(
    "a click 2px beside the thin stroke annotates the stroke",
    strokeNote?.comment === "thicker" && (await annotationOn(strokeNote, "stroke")),
    `${strokeNote?.element} ${JSON.stringify(strokeNote?.boundingBox)}`,
  );
  await engine(() => window.__motionInspector.toggleInspect());
  await wait(100); // the overlay starts listening once Inspect is on
  await page.mouse.move(5, 5);
  await outlinedAt(...middleOf(await pickBox("cover"))); // the fading one now carries a marker
  await wait(300);
  const both = {
    outlines: await overlayCount(".inspect-box"),
    cards: await overlayCount(".inspect-card"),
    chips: await overlayCount(".pick-chip"),
    agentation: await agentationHover(),
  };
  check(
    "with Inspect and Annotate both on: one outline, and the state card in place of the chip",
    both.outlines === 1 && both.cards === 1 && both.chips === 0 && both.agentation === 0,
    JSON.stringify(both),
  );
  await engine(() => window.__motionInspector.toggleInspect());

  // On a slowed page the outline follows the lifting card every frame, the pointer still.
  await page.mouse.move(5, 5);
  await liftCard.scrollIntoViewIfNeeded();
  await setSpeed(0.1);
  const cardBox = await liftCard.boundingBox();
  await page.mouse.move(cardBox.x + 8, cardBox.y + cardBox.height - 8); // its padding
  const tops = () =>
    engine(() => ({
      outline: document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".inspect-box")
        ?.getBoundingClientRect().top,
      card: document.querySelector(".card").getBoundingClientRect().top,
    }));
  await wait(400);
  const early = await tops();
  await wait(600);
  const late = await tops();
  check(
    "on a slowed page the outline tracks a moving element with the pointer still",
    Math.abs(early.outline - early.card) < 0.3 &&
      Math.abs(late.outline - late.card) < 0.3 &&
      early.card - late.card > 0.3,
    JSON.stringify({ early, late }),
  );
  // A note on a small part carries the motion of the group it rides in.
  const titleBox = await liftCard.locator("h3").boundingBox();
  await annotateAt(titleBox.x + 10, titleBox.y + titleBox.height / 2, "title rides the lift");
  const titleCapture = await lastCapture();
  check(
    "an annotation on a small part of a moving group carries the group's motion in its capture",
    titleCapture?.target?.tagClass === "h3" &&
      titleCapture.snapshot.elements.some(
        (el) =>
          el.relation === "ancestor" &&
          el.tagClass === "div.card" &&
          el.anims.some((a) => a.name === "transform"),
      ),
    `${titleCapture?.target?.tagClass}: ${titleCapture?.snapshot.elements.map((el) => `${el.relation} ${el.tagClass}`).join(", ")}`,
  );
  await setSpeed(1);
  await page.mouse.move(5, 5);
  await wait(300);

  // With "block interactions" off the click travels on to the page; the lookup is put back all the same.
  const setBlocking = (on) =>
    engine((on) => {
      const root = document.querySelector("agentation-toolbar").shadowRoot;
      const label = [...root.querySelectorAll("label")].find(
        (l) => l.textContent === "Block page interactions",
      );
      const box = root.getElementById(label.htmlFor);
      if (box.checked !== on) box.click();
      return box.checked;
    }, on);
  const blockingOff = await setBlocking(false);
  await wait(200);
  await page.locator("[data-pick='icon']").scrollIntoViewIfNeeded();
  await annotateAt(...middleOf(await pickBox("dot")), "bigger dot");
  const dotNote = await lastAnnotation();
  const restoredTravelling = await lookupRestored();
  check(
    "the document's own lookup is restored after the click, with block interactions on and off",
    restoredBlocking &&
      blockingOff === false &&
      dotNote?.comment === "bigger dot" &&
      (await annotationOn(dotNote, "dot")) &&
      restoredTravelling,
    JSON.stringify({ restoredBlocking, blockingOff, restoredTravelling, dot: dotNote?.element }),
  );
  await setBlocking(true);
  await wait(200);

  // ⌘/Ctrl-click multi-select stays Agentation's own: its hover shows, ours steps aside.
  // (Two targets that carry no marker yet: a marker would take the click.)
  const cover = await pickBox("cover");
  const base = await pickBox("base");
  await page.mouse.move(...middleOf(cover));
  await wait(200);
  const plainHover = {
    ours: await overlayCount(".inspect-box"),
    agentation: await agentationHover(),
  };
  await page.keyboard.down("Control");
  await wait(200);
  const multiHover = {
    ours: await overlayCount(".inspect-box"),
    agentation: await agentationHover(),
  };
  await page.mouse.click(...middleOf(cover));
  await page.mouse.click(base.x + 10, base.y + 10);
  await page.keyboard.up("Control");
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("these two");
  await page.keyboard.press("Enter");
  await wait(400);
  const multiNote = await lastAnnotation();
  check(
    "Ctrl-click multi-select is still Agentation's own, with its own hover outline",
    plainHover.ours === 1 &&
      plainHover.agentation === 0 &&
      multiHover.ours === 0 &&
      multiHover.agentation > 0 &&
      multiNote?.comment === "these two" &&
      multiNote.isMultiSelect === true,
    JSON.stringify({
      plainHover,
      multiHover,
      multi: multiNote?.isMultiSelect,
      comment: multiNote?.comment,
    }),
  );

  // Drag-area select is Agentation's own too: a drag across the two rows.
  const rows = [await pickBox("row-above"), await pickBox("row-below")];
  await page.mouse.move(rows[0].x - 6, rows[0].y - 6);
  await page.mouse.down();
  await page.mouse.move(rows[1].x + rows[1].w + 6, rows[1].y + rows[1].h + 6, { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("dragged over");
  await page.keyboard.press("Enter");
  await wait(400);
  const dragNote = await lastAnnotation();
  check(
    "drag-area select is still Agentation's own, and the lookup is put back after it",
    dragNote?.comment === "dragged over" && (await lookupRestored()),
    `${dragNote?.comment}: ${dragNote?.element}`,
  );
  // Each still prints a block of its own (#264). Both are matched to the last click
  // before the note box opened (capturedAt "click", measured Nov 10, 2026).
  await page.keyboard.press("Shift+KeyC");
  await wait(500);
  const pickedCopy = (await engine(() => window.__motionInspector.lastCopy))?.text ?? "";
  // A note on several elements names them all, in Agentation's words (Greptile, #267);
  // a drag over an area it calls "Area selection".
  const ownBlock = (comment, elements) =>
    pickedCopy.split(`"${comment}"`).length === 2 &&
    new RegExp(`### \\d+\\. "${comment}"[^\\n]*\\n- Elements: ${elements}`).test(pickedCopy);
  const savedAt = await engine(() =>
    window.__motionInspector.captures
      .all()
      .filter((c) => c.comment === "these two" || c.comment === "dragged over")
      .map((c) => `${c.comment}: ${c.capturedAt}`),
  );
  check(
    "multi-select and drag-area notes each print one block of their own in the copy",
    ownBlock("these two", "2 elements: \\S") &&
      ownBlock("dragged over", "\\S") &&
      savedAt.length === 2,
    `${savedAt.join(", ")} | ${pickedCopy.match(/- Elements?: [^\n]*/g)?.join(" | ")}`,
  );

  // A note on selected text quotes the selection in its block (Ronny, Nov 10, 2026):
  // Agentation's own block used to, and the copy is ours alone now.
  // Agentation reads the page's selection at the click that makes the note.
  const above = await pickBox("row-above");
  await engine(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('[data-pick="row-above"]'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.mouse.click(...middleOf(above));
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("this word");
  await page.keyboard.press("Enter");
  await wait(400);
  const textNote = await lastAnnotation();
  await page.keyboard.press("Shift+KeyC");
  await wait(500);
  const textCopy = (await engine(() => window.__motionInspector.lastCopy))?.text ?? "";
  check(
    "a note on selected text quotes the selection in its block",
    !!textNote?.selectedText &&
      textCopy.includes(`- Selected text: ${JSON.stringify(textNote.selectedText)}`),
    `${textNote?.comment}: selected ${JSON.stringify(textNote?.selectedText)} | ${textCopy.match(/- Selected text: [^\n]*/)?.[0]}`,
  );
  await engine(() => getSelection()?.removeAllRanges());

  // ---- ↑ steps out to the parent, ↓ back in (Annotate is on, Inspect off)
  const lens = await pickBox("lens");
  await page.mouse.move(5, 5);
  const firstPick = await outlinedAt(...middleOf(lens));
  await page.keyboard.press("ArrowUp");
  await wait(100);
  const steppedOut = await outlinedBy(".inspect-box");
  const steppedChip = (await shadowText(".pick-chip")) ?? "";
  await page.keyboard.press("ArrowDown");
  await wait(100);
  const steppedIn = await outlinedBy(".inspect-box");
  await page.keyboard.press("ArrowDown");
  await wait(100);
  const atFirstPick = await outlinedBy(".inspect-box");
  check(
    "↑ outlines the parent and the chip names it; ↓ returns to the first pick; ↓ there does nothing",
    firstPick === "lens" &&
      steppedOut === "icon" &&
      steppedChip.startsWith("svg.pick-icon") &&
      steppedIn === "lens" &&
      atFirstPick === "lens",
    JSON.stringify({ firstPick, steppedOut, steppedChip, steppedIn, atFirstPick }),
  );
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowUp");
  await wait(100);
  const outermost = await engine(() => {
    const box = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".inspect-box")
      ?.getBoundingClientRect();
    let el = document.querySelector("[data-pick='icon']");
    while (el.parentElement !== document.body) el = el.parentElement;
    const r = el.getBoundingClientRect();
    return !!box && ["left", "top", "width", "height"].every((k) => Math.abs(r[k] - box[k]) < 0.5);
  });
  check("↑ repeated stops at the last element below the page body", outermost);
  const trayBox = await pickBox("tray");
  const movedAway = await outlinedAt(trayBox.x + 4, trayBox.y + 4); // clear of the dots and their marker
  const movedBack = await outlinedAt(...middleOf(lens));
  check(
    "moving the pointer to another element resets the step",
    movedAway === "tray" && movedBack === "lens",
    JSON.stringify({ movedAway, movedBack }),
  );
  // A click after stepping out annotates the element stepped to. In the note box,
  // ↑ moves the text cursor: from the end of the second line to the end of the first.
  await page.keyboard.press("ArrowUp");
  await wait(100);
  await page.mouse.click(...middleOf(lens));
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("one");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("two");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  await wait(400);
  const iconNote = await lastAnnotation();
  check(
    "with Annotate on, a click after ↑ saves the annotation on the parent",
    await annotationOn(iconNote, "icon"),
    `${iconNote?.element} ${JSON.stringify(iconNote?.boundingBox)}`,
  );
  check(
    "with the annotation's note box focused, ↑ and ↓ are left to the box",
    iconNote?.comment === "one!\ntwo",
    JSON.stringify(iconNote?.comment),
  );
  // The arrows are taken only while picking; the wheel always scrolls the page.
  await engine(() => {
    window.__arrowsSeen = [];
    document.addEventListener("keydown", (e) => {
      if (e.key.startsWith("Arrow")) window.__arrowsSeen.push(e.key);
    });
  });
  await page.mouse.move(...middleOf(await pickBox("cover")));
  const scrollBefore = await engine(() => scrollY);
  await page.keyboard.press("ArrowUp");
  await page.mouse.wheel(0, -120);
  await wait(300);
  const whilePicking = {
    arrows: await engine(() => window.__arrowsSeen.length),
    scrolled: scrollBefore - (await engine(() => scrollY)),
  };
  await page.keyboard.press("Shift+KeyA");
  await wait(300);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  await wait(100);
  const bothOff = await engine(() => window.__arrowsSeen.join(","));
  check(
    "with Inspect and Annotate both off, ↑ and ↓ reach the page; the wheel scrolls throughout",
    whilePicking.arrows === 0 && whilePicking.scrolled > 50 && bothOff === "ArrowUp,ArrowDown",
    JSON.stringify({ whilePicking, bothOff }),
  );
  await page.locator("[data-pick='icon']").scrollIntoViewIfNeeded();
  // Hold S + click scopes what the picker gives.
  await page.keyboard.down("s");
  await page.mouse.click(...middleOf(await pickBox("lens")));
  await page.keyboard.up("s");
  await wait(100);
  const scopedPart = await outlinedBy(".scope-box");
  check(
    "hold S + click scopes the picked element (the lens, not the icon)",
    (await state()).scopeCount === 1 && scopedPart === "lens",
    `${scopedPart}`,
  );
  await page.keyboard.down("s");
  await page.mouse.click(10, 300);
  await page.keyboard.up("s");
  // An open shadow root in the page: the picker looks inside it.
  await engine(() => {
    const host = document.createElement("div");
    host.id = "pick-shadow-host";
    host.style.cssText = "position: fixed; left: 20px; top: 200px; width: 120px; height: 60px;";
    host.attachShadow({ mode: "open" }).innerHTML =
      '<div style="width: 120px; height: 60px; background: #ccc"><b id="inside" style="display: block; width: 40px; height: 20px; background: #333"></b></div>';
    document.body.appendChild(host);
  });
  await engine(() => window.__motionInspector.toggleInspect());
  await page.mouse.move(30, 210);
  await wait(400);
  const inShadow = await page.evaluate(
    () =>
      document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".inspect-card")
        ?.textContent ?? "",
  );
  check(
    "the picker looks through an open shadow root",
    inShadow.startsWith("b#inside"),
    inShadow.slice(0, 40),
  );
  await engine(() => window.__motionInspector.toggleInspect());
  await engine(() => document.getElementById("pick-shadow-host").remove());
  await page.mouse.move(5, 5);
});
