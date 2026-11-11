import {
  context,
  page,
  engine,
  state,
  wait,
  until,
  inPanel,
  saveAnnotationIfNone,
  check,
  section,
} from "../harness.mjs";

// ================================================================ pinch zoom with a mouse or trackpad
section("zoom", async () => {
  await saveAnnotationIfNone();
  // The page scale is the pinch zoom: the window shows a piece of the page, magnified.
  // Fixed elements are laid out against the whole window, so without help the bar is
  // outside that piece and three times its size.
  const pageCdp = await context.newCDPSession(page);
  const zoom = async (factor) => {
    await pageCdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: factor });
    await wait(300);
  };
  // The mouse is driven in px from the visible area's corner; the page's own
  // coordinates (client px) start at the window's corner.
  const mouseAt = async (clientX, clientY, how = "move", options) => {
    const o = await page.evaluate(() => [visualViewport.offsetLeft, visualViewport.offsetTop]);
    await page.mouse[how](clientX - o[0], clientY - o[1], options);
  };
  // A box of ours as it is on screen: px from the visible area's edges, at screen size.
  const onScreen = (sel) =>
    page.evaluate((sel) => {
      const v = visualViewport;
      const el = document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const round = (n) => Math.round(n * 10) / 10;
      return {
        left: round((r.left - v.offsetLeft) * v.scale),
        right: round((v.offsetLeft + v.width - r.right) * v.scale),
        top: round((r.top - v.offsetTop) * v.scale),
        bottom: round((v.offsetTop + v.height - r.bottom) * v.scale),
        width: round(r.width * v.scale),
        height: round(r.height * v.scale),
      };
    }, sel);
  const near = (a, b, slack = 1.5) =>
    a && b && Object.keys(a).every((k) => Math.abs(a[k] - b[k]) <= slack);
  const inside = (b) => b && b.left >= 0 && b.right >= 0 && b.top >= 0 && b.bottom >= 0;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(600, 300);
  const barRest = await onScreen(".clip");
  // Inspect's outline and card, and Annotate's name chip, on the Account button:
  // boxes as they are on screen, in px from the visible area's corner.
  const overlaysOn = async (key) => {
    await page.keyboard.press(key);
    await wait(400);
    const t = await page.evaluate(() => {
      const r = document.querySelector(".account-trigger").getBoundingClientRect();
      const v = visualViewport;
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        zoomed: v.scale > 1,
        // From the middle of what is on screen to the button, in wheel px.
        pan: [
          (r.left + r.width / 2 - v.offsetLeft - v.width / 2) * v.scale,
          (r.top + r.height / 2 - v.offsetTop - v.height / 2) * v.scale,
        ],
      };
    });
    if (t.zoomed) {
      await page.mouse.wheel(t.pan[0], t.pan[1]); // bring the button on screen
      await wait(300);
    }
    await mouseAt(t.x - 3, t.y);
    await mouseAt(t.x, t.y);
    await wait(500);
    const boxes = await page.evaluate((t) => {
      const v = visualViewport;
      const root = document.querySelector("[data-motion-inspector]").shadowRoot;
      const round = (n) => Math.round(n * 10) / 10;
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          x: round((r.left - v.offsetLeft) * v.scale),
          y: round((r.top - v.offsetTop) * v.scale),
          w: round(r.width * v.scale),
          h: round(r.height * v.scale),
        };
      };
      const outline = root.querySelector(".inspect-box");
      return {
        view: { w: round(v.width * v.scale), h: round(v.height * v.scale) },
        pointer: {
          x: round((t.x - v.offsetLeft) * v.scale),
          y: round((t.y - v.offsetTop) * v.scale),
        },
        target: box(document.querySelector(".account-trigger")),
        outline: box(outline),
        // The line is a box-shadow's spread: an outline can't be thinner than a layout px.
        line: outline
          ? round(parseFloat(getComputedStyle(outline).boxShadow.split(" ").pop()) * v.scale)
          : null,
        card: box(root.querySelector(".inspect-card")),
        chip: box(root.querySelector(".pick-chip")),
      };
    }, t);
    await page.mouse.move(2, 2);
    await page.keyboard.press(key);
    await wait(800); // Annotate off: the bar has morphed back to slim
    return boxes;
  };
  const within = (b, view) =>
    b && b.x >= 0 && b.y >= 0 && b.x + b.w <= view.w && b.y + b.h <= view.h;
  const close = (a, b, slack = 1) => Math.abs(a - b) <= slack;
  // The outline hugs the element with a 1.5px line; the card is 300px wide, 8px
  // under the element; the chip is 14px right of the pointer and 18px below it,
  // or 14px to the other side of it near the window's edge.
  const overlaysRight = (o, cardHeight) =>
    o.outline &&
    o.card &&
    ["x", "y", "w", "h"].every((k) => close(o.outline[k], o.target[k])) &&
    close(o.line, 1.5, 0.1) &&
    close(o.card.w, 300) &&
    close(o.card.x, Math.min(Math.max(8, o.target.x), o.view.w - 308)) &&
    close(o.card.y, o.target.y + o.target.h + 8) &&
    within(o.card, o.view) &&
    (cardHeight === undefined || close(o.card.h, cardHeight));
  const chipRight = (o, rest) =>
    o.chip &&
    (close(o.chip.x, o.pointer.x + 14) || close(o.chip.x + o.chip.w, o.pointer.x - 14)) &&
    (close(o.chip.y, o.pointer.y + 18) || close(o.chip.y + o.chip.h, o.pointer.y - 14)) &&
    within(o.chip, o.view) &&
    (!rest || (close(o.chip.w, rest.chip.w) && close(o.chip.h, rest.chip.h)));
  const inspectRest = await overlaysOn("Shift+KeyI");
  const annotateRest = await overlaysOn("Shift+KeyA");
  check(
    "no zoom: Inspect's outline and card and Annotate's chip are where they were",
    overlaysRight(inspectRest) && chipRight(annotateRest),
    JSON.stringify({ inspectRest, chip: annotateRest.chip, pointer: annotateRest.pointer }),
  );
  await zoom(3);
  const barZoomed = await onScreen(".clip");
  check(
    "3× pinch zoom: the bar is at the bottom centre of what is on screen, at its normal size",
    barRest.bottom === 16 &&
      near(barZoomed, barRest) &&
      // With a mouse the bar follows the zoom; it never steps out.
      !(await page.evaluate(() =>
        document
          .querySelector("[data-motion-inspector]")
          .shadowRoot.querySelector(".panel")
          .hasAttribute("data-moving"),
      )),
    JSON.stringify({ barRest, barZoomed }),
  );
  // Safari sends gesturestart for a trackpad pinch too; with a mouse the bar keeps following.
  await page.evaluate(() => window.dispatchEvent(new Event("gesturestart")));
  await wait(100);
  check(
    "a trackpad pinch's gesturestart doesn't send the bar away",
    !(await page.evaluate(() =>
      document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel")
        .hasAttribute("data-moving"),
    )),
  );
  await page.mouse.move(200, 150);
  await page.mouse.wheel(300, 200); // zoomed in, the wheel pans the visible area first
  await wait(300);
  const panned = await page.evaluate(() => [visualViewport.offsetLeft, visualViewport.offsetTop]);
  const barPanned = await onScreen(".clip");
  check(
    "…and still there after panning",
    panned[0] > 50 && panned[1] > 50 && near(barPanned, barRest),
    JSON.stringify({ panned, barPanned }),
  );
  const inspectZoomed = await overlaysOn("Shift+KeyI");
  check(
    "zoomed: Inspect's card is on screen at its normal size, and the outline hugs the element with a thin line",
    overlaysRight(inspectZoomed, inspectRest.card.h),
    JSON.stringify(inspectZoomed),
  );
  const annotateZoomed = await overlaysOn("Shift+KeyA");
  check(
    "zoomed: Annotate's name chip is by the pointer, on screen, at its normal size",
    chipRight(annotateZoomed, annotateRest),
    JSON.stringify({
      chip: annotateZoomed.chip,
      pointer: annotateZoomed.pointer,
      rest: annotateRest.chip,
    }),
  );
  // Tooltips and menus are part of the bar: they move and scale with it.
  const centreOf = (b) => b.left + b.width / 2;
  const buttonCentre = (label) =>
    page.evaluate((label) => {
      const r = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(`button[aria-label^='${label}']`)
        .getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, label);
  const speedButton = await buttonCentre("Speed");
  const freezeButton = await buttonCentre("Freeze");
  await mouseAt(freezeButton.x, freezeButton.y); // onto the bar first, as a real pointer arrives
  await mouseAt(speedButton.x, speedButton.y);
  await wait(150);
  const zoomTip = await onScreen(".tip");
  const zoomSpeed = await onScreen("button[aria-label^='Speed']");
  check(
    "zoomed: a tooltip sits over its button, on screen",
    inside(zoomTip) && Math.abs(centreOf(zoomTip) - centreOf(zoomSpeed)) <= 2,
    JSON.stringify({ zoomTip, zoomSpeed }),
  );
  await mouseAt(speedButton.x, speedButton.y, "click");
  await wait(300);
  const zoomSpeedMenu = await onScreen(".menu");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+KeyA");
  await wait(500);
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label='More']")
      .click(),
  );
  await wait(300);
  const zoomMoreMenu = await onScreen(".menu-right");
  const zoomWideBar = await onScreen(".clip");
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label='More']")
      .click(),
  );
  await page.keyboard.press("Shift+KeyA");
  await wait(500);
  const besideBar = (menu, bar) => menu && Math.abs(bar.bottom + bar.height + 6 - menu.bottom) <= 2;
  check(
    "zoomed: the speed menu and the ⋯ menu open next to the bar, on screen",
    inside(zoomSpeedMenu) &&
      inside(zoomMoreMenu) &&
      besideBar(zoomSpeedMenu, barRest) &&
      besideBar(zoomMoreMenu, zoomWideBar),
    JSON.stringify({ zoomSpeedMenu, zoomMoreMenu }),
  );
  // A pan with a still mouse: the browser sends no pointer move, but what is under
  // the pointer changed. The name chip stays by the pointer and names the new element.
  await page.keyboard.press("Shift+KeyA");
  await wait(500);
  await mouseAt(
    ...Object.values(
      await page.evaluate(() => {
        const v = visualViewport;
        return { x: v.offsetLeft + 150, y: v.offsetTop + 120 };
      }),
    ),
  );
  await page.mouse.move(150.5, 120.5);
  await wait(300);
  await page.mouse.wheel(-90, 150);
  await wait(400);
  const chipAfterPan = await page.evaluate(() => {
    const v = visualViewport;
    const chip = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".pick-chip")
      ?.getBoundingClientRect();
    // The mouse is 150.5, 120.5 px from the visible area's corner, whatever the pan.
    return chip
      ? {
          dx: Math.round((chip.left - v.offsetLeft - 150.5) * v.scale),
          dy: Math.round((chip.top - v.offsetTop - 120.5) * v.scale),
        }
      : null;
  });
  check(
    "zoomed: after a pan with a still mouse, the name chip is still by the pointer",
    chipAfterPan &&
      (chipAfterPan.dx === 14 || chipAfterPan.dx < -14) &&
      (chipAfterPan.dy === 18 || chipAfterPan.dy < -14),
    JSON.stringify(chipAfterPan),
  );
  // Agentation's own pieces under zoom: its note box and marker at their normal size,
  // on screen; its settings on our bar, as with no zoom.
  const inAgentation = (sel) =>
    page.evaluate((sel) => {
      const v = visualViewport;
      const el = document.querySelector("agentation-toolbar").shadowRoot.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const round = (n) => Math.round(n * 10) / 10;
      return {
        left: round((r.left - v.offsetLeft) * v.scale),
        right: round((v.offsetLeft + v.width - r.right) * v.scale),
        top: round((r.top - v.offsetTop) * v.scale),
        bottom: round((v.offsetTop + v.height - r.bottom) * v.scale),
        width: round(r.width * v.scale),
        height: round(r.height * v.scale),
      };
    }, sel);
  await page.mouse.click(150.5, 120.5);
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(500);
  const zoomNote = await inAgentation("[data-annotation-popup]");
  const zoomPending = await inAgentation("[data-annotation-pending]");
  await page.keyboard.press("Escape");
  await wait(300);
  check(
    "zoomed: Agentation's note box and its marker are on screen at their normal size, by the click",
    inside(zoomNote) &&
      Math.abs(zoomNote.width - 280) <= 2 &&
      zoomPending &&
      zoomPending.width < 30 &&
      // The mouse is driven in layout px from the visible corner: 150.5 is 451.5 on screen.
      Math.abs(zoomPending.left + zoomPending.width / 2 - 451.5) <= 3 &&
      Math.abs(zoomPending.top + zoomPending.height / 2 - 361.5) <= 3 &&
      Math.abs(zoomNote.left + zoomNote.width / 2 - 451.5) <= 160 &&
      zoomNote.top - 361.5 < 60,
    JSON.stringify({ zoomNote, zoomPending }),
  );
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label='More']")
      .click(),
  );
  await wait(250);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  // Measured once they are shown (the reveal is what places them on the bar): a fixed
  // wait came too early under load, with both densities running.
  await until(() =>
    document.querySelector("agentation-toolbar")?.hasAttribute("data-motion-inspector-reveal"),
  );
  await wait(300);
  const settingsOnBar = (panel, bar) =>
    inside(panel) &&
    Math.abs(panel.width - 253) <= 3 &&
    Math.abs(panel.right - bar.right) <= 2 &&
    panel.bottom - (bar.bottom + bar.height) >= 4 &&
    panel.bottom - (bar.bottom + bar.height) <= 12;
  const zoomSettings = await inAgentation("[data-agentation-settings-panel]");
  const zoomSettingsBar = await onScreen(".clip");
  await page.mouse.wheel(60, -40); // and it stays on the bar through a pan
  // Polled, up to 2s: under load, with both densities running, it was still
  // the pan's 60px off the bar after a fixed 400ms (Nov 10, 2026).
  let pannedSettings;
  for (const giveUp = Date.now() + 2000; ;) {
    await wait(100);
    pannedSettings = await inAgentation("[data-agentation-settings-panel]");
    if (settingsOnBar(pannedSettings, zoomSettingsBar) || Date.now() > giveUp) break;
  }
  await inPanel("[data-settings-toggle]").evaluate((b) => b.click());
  await wait(600);
  check(
    "zoomed: Agentation's settings open on our bar at their normal size, and stay there through a pan",
    settingsOnBar(zoomSettings, zoomSettingsBar) && settingsOnBar(pannedSettings, zoomSettingsBar),
    JSON.stringify({ zoomSettings, pannedSettings, bar: zoomSettingsBar }),
  );
  if (
    await engine(
      () =>
        document
          .querySelector("agentation-toolbar")
          .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
          .getAttribute("aria-expanded") === "true",
    )
  ) {
    await page.keyboard.press("Shift+KeyA");
    await wait(500);
  }
  // Drag works against what is on screen: up to the top of it, and the bar settles there.
  const corner = await page.evaluate(() => [visualViewport.offsetLeft, visualViewport.offsetTop]);
  const freezeNow = await buttonCentre("Freeze"); // the view was panned since
  await mouseAt(freezeNow.x, freezeNow.y);
  await page.mouse.down();
  await mouseAt(corner[0] + 1, corner[1] + 1, "move", { steps: 8 }); // past the corner: it stops at the edges
  const barDragged = await onScreen(".clip");
  await page.mouse.up();
  await wait(500);
  const topRest = { ...barRest, top: barRest.bottom, bottom: barRest.top };
  const barTop = await onScreen(".clip");
  check(
    "zoomed: a drag keeps the bar on screen and settles it at the top centre of what is on screen",
    inside(barDragged) &&
      barDragged.left <= 2 &&
      near(barTop, topRest) &&
      (await engine(() => localStorage.getItem("motion-inspector:panel-slot"))) === "top-center" &&
      (await state()).frozen === false,
    JSON.stringify({ barDragged, barTop }),
  );
  // A wheel pan in the middle of a drag: the pointer stays put on screen, so the bar does too.
  const grab = await onScreen(".clip");
  const gx = grab.left + 20;
  const gy = grab.top + 24;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + 60, gy + 80, { steps: 6 });
  await wait(100);
  const midDrag = await onScreen(".clip");
  const viewTop = () => page.evaluate(() => visualViewport.offsetTop);
  const topBefore = await viewTop();
  await page.mouse.wheel(0, 120);
  await wait(300);
  const panBy = (await viewTop()) - topBefore;
  const midPan = await onScreen(".clip");
  await page.mouse.up();
  await wait(500);
  check(
    "zoomed: a wheel pan in the middle of a drag leaves the bar under the pointer",
    panBy > 10 &&
      Math.abs(midPan.left - midDrag.left) <= 2 &&
      Math.abs(midPan.top - midDrag.top) <= 2,
    JSON.stringify({ panBy, midDrag, midPan }),
  );
  await page.mouse.move(200, 150);
  await page.mouse.wheel(-120, -80);
  await wait(300);
  const barTopPanned = await onScreen(".clip");
  await zoom(1);
  const barTopBack = await onScreen(".clip");
  check(
    "top slot: still there after panning, and at its usual place zoomed back out",
    near(barTopPanned, topRest) && near(barTopBack, topRest, 0.5),
    JSON.stringify({ barTopPanned, barTopBack }),
  );
  await zoom(3);
  await engine(() => localStorage.setItem("motion-inspector:panel-slot", "bottom-center"));
  await page.reload();
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  const barLoadedZoomed = await onScreen(".clip");
  await zoom(1);
  const barBack = await onScreen(".clip");
  check(
    "bottom slot: right on a page opened zoomed, and at its usual place zoomed back out",
    near(barLoadedZoomed, barRest) && near(barBack, barRest, 0.5),
    JSON.stringify({ barLoadedZoomed, barBack }),
  );

  // Safari measures boxes from the corner of what is on screen; Chromium from the
  // corner of the whole window. Fake Safari's way (every box moved by the visible
  // area's offset) and check the bar and the outline against the true boxes: seen on
  // Ronny's iPhone, Nov 10, 2026 (no bar when pinched in; the outline 60px too high).
  await page.evaluate(() => {
    const real = Element.prototype.getBoundingClientRect;
    window.__realRect = (el) => real.call(el);
    Element.prototype.getBoundingClientRect = function () {
      const r = real.call(this);
      return new DOMRect(
        r.x - visualViewport.offsetLeft,
        r.y - visualViewport.offsetTop,
        r.width,
        r.height,
      );
    };
    // Points go in the same way.
    for (const proto of [Document.prototype, ShadowRoot.prototype])
      for (const name of ["elementFromPoint", "elementsFromPoint"]) {
        const lookup = proto[name];
        proto[name] = function (x, y) {
          return lookup.call(this, x + visualViewport.offsetLeft, y + visualViewport.offsetTop);
        };
      }
  });
  await zoom(3);
  await page.mouse.move(200, 150);
  await page.mouse.wheel(240, 300);
  await wait(400);
  const safariBar = await page.evaluate(() => {
    const v = visualViewport;
    const r = window.__realRect(
      document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".clip"),
    );
    const round = (n) => Math.round(n * 10) / 10;
    return {
      left: round((r.left - v.offsetLeft) * v.scale),
      right: round((v.offsetLeft + v.width - r.right) * v.scale),
      top: round((r.top - v.offsetTop) * v.scale),
      bottom: round((v.offsetTop + v.height - r.bottom) * v.scale),
      width: round(r.width * v.scale),
      height: round(r.height * v.scale),
      panned: v.offsetTop > 50 && v.offsetLeft > 50,
    };
  });
  check(
    "boxes measured Safari's way: the zoomed bar is still at the bottom centre of what is on screen",
    safariBar.panned && near({ ...safariBar, panned: 0 }, { ...barRest, panned: 0 }),
    JSON.stringify(safariBar),
  );
  // Inspect on, through the engine: Safari's way moves the pointer's coordinates too.
  await page.keyboard.press("Shift+KeyI");
  await wait(300);
  const safariTarget = await page.evaluate(() => {
    const v = visualViewport;
    // Something on screen: the element at the middle of the visible area.
    const el = document.elementFromPoint(v.width / 2, v.height / 2);
    el.setAttribute("data-safari-target", "");
    const r = window.__realRect(el);
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, ox: v.offsetLeft, oy: v.offsetTop };
  });
  await page.evaluate((t) => {
    // The pointer as Safari reports it: from the visible area's corner.
    const at = { clientX: t.x - t.ox, clientY: t.y - t.oy, pointerType: "mouse", bubbles: true };
    window.dispatchEvent(new PointerEvent("pointermove", at));
  }, safariTarget);
  await wait(500);
  const safariOutline = await page.evaluate(() => {
    const box = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".inspect-box");
    const el = document.querySelector("[data-safari-target]");
    el.removeAttribute("data-safari-target");
    if (!box) return null;
    const a = window.__realRect(box);
    const b = window.__realRect(el);
    return [a.left - b.left, a.top - b.top, a.width - b.width, a.height - b.height].map(
      (n) => Math.round(n * 10) / 10,
    );
  });
  check(
    "boxes measured Safari's way: the outline is on its element",
    safariOutline && safariOutline.every((d) => Math.abs(d) <= 1),
    JSON.stringify(safariOutline),
  );
  await page.keyboard.press("Shift+KeyI");
  await zoom(1);
  await page.reload(); // back to the browser's own way of measuring
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);

  // Scrubbing while zoomed: a press on the track seeks to the time drawn there.
  await engine(() => window.__motionInspector.startRecording());
  await page.click(".account-trigger");
  await wait(700);
  await engine(() => window.__motionInspector.stopRecording());
  await wait(500);
  await zoom(3);
  const quarter = await page.evaluate(() => {
    const r = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".track")
      .getBoundingClientRect();
    const pad = 10 / visualViewport.scale; // the track's 10px inner pad, as laid out
    return { x: r.left + pad + (r.width - 2 * pad) * 0.25, y: r.top + r.height / 2 };
  });
  await mouseAt(quarter.x, quarter.y, "click");
  const zoomSeek = (await state()).replay;
  check(
    "zoomed: a press a quarter of the way along the track seeks to a quarter of the take",
    Math.abs(zoomSeek.time / zoomSeek.duration - 0.25) < 0.01,
    `${(zoomSeek.time / zoomSeek.duration).toFixed(3)}`,
  );
  await zoom(1);
  await engine(() => window.__motionInspector.exitReplay());
  await page.click(".account-trigger"); // close the menu again
  await wait(700);
});
