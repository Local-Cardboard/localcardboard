import {
  browser,
  barButtons,
  SLIM,
  EXPANDED,
  same,
  outlinedBy,
  check,
  section,
  BASE,
  TEST_PAGE,
} from "../harness.mjs";

// ---------------------------------------------------------------- touch: 44px targets, 16px margins at 375px
section("touch", async () => {
  const phone = await browser.newContext({
    viewport: { width: 375, height: 700 },
    hasTouch: true,
    isMobile: true,
  });
  const mp = await phone.newPage();
  await mp.goto(TEST_PAGE);
  await mp.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await mp.waitForTimeout(800);
  const touchLayout = () =>
    mp.evaluate(() => {
      const r = document.querySelector("[data-motion-inspector]").shadowRoot;
      const clip = r.querySelector(".clip").getBoundingClientRect();
      const small = [...r.querySelectorAll(".content button")]
        .filter((b) => b.offsetParent)
        .map((b) => b.getBoundingClientRect())
        .filter((b) => b.width < 44 || b.height < 44).length;
      const track = r.querySelector(".track");
      return {
        small,
        left: Math.round(clip.left),
        right: Math.round(innerWidth - clip.right),
        height: Math.round(clip.height),
        track: track ? Math.round(track.getBoundingClientRect().width) : null,
      };
    });
  const idleTouch = await touchLayout();
  const idleTouchButtons = await barButtons(mp);
  await mp.locator("[data-motion-inspector] button[aria-label='Annotate']").tap();
  await mp.waitForTimeout(700);
  const expandedTouch = await touchLayout();
  const expandedTouchButtons = await barButtons(mp);
  await mp.locator("[data-motion-inspector] button[aria-label='Annotate']").tap();
  await mp.waitForTimeout(500);
  await mp.evaluate(() => window.__motionInspector.startRecording());
  await mp.waitForTimeout(300);
  await mp.evaluate(() => window.__motionInspector.stopRecording());
  await mp.waitForTimeout(600);
  const timelineTouch = await touchLayout();
  // Press and hold, then drag: 8× finer. Real touch events through CDP, so pointerType is "touch".
  const cdp = await phone.newCDPSession(mp);
  const tb2 = await mp.evaluate(() => {
    const r = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".track")
      .getBoundingClientRect();
    return { x: r.left, y: r.top + r.height / 2, w: r.width };
  });
  const touch = (type, x) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: tb2.y }],
    });
  const x0 = tb2.x + tb2.w * 0.5;
  await touch("touchStart", x0);
  await mp.waitForTimeout(450);
  const tHold = await mp.evaluate(() => window.__motionInspector.getState().replay.time);
  const fineShown = await mp.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".track")
      .hasAttribute("data-fine"),
  );
  for (let i = 1; i <= 8; i++) await touch("touchMove", x0 + i * 5);
  await touch("touchEnd");
  await mp.waitForTimeout(100);
  const st2 = await mp.evaluate(() => window.__motionInspector.getState().replay);
  const msPerPx2 = st2.duration / (tb2.w - 20);
  check(
    "touch: press and hold, then drag, scrubs 8× finer",
    fineShown && Math.abs(st2.time - tHold - (40 * msPerPx2) / 8) < msPerPx2 * 1.5,
    `40px moved ${(st2.time - tHold).toFixed(1)}ms (1:1 would be ${(40 * msPerPx2).toFixed(0)}ms)`,
  );
  await mp.locator("[data-motion-inspector] button[aria-label='Play']").tap();
  await mp.waitForTimeout(50);
  check(
    "touch: tapping a button doesn't flash its tooltip",
    (await mp.evaluate(
      () =>
        document.querySelector("[data-motion-inspector]").shadowRoot.querySelectorAll(".tip")
          .length,
    )) === 0,
  );
  check(
    "touch: every bar button is 44px+, with 16px+ margins at 375px (idle, expanded and timeline)",
    [idleTouch, expandedTouch, timelineTouch].every(
      (t) => t.small === 0 && t.left >= 16 && t.right >= 16,
    ) && idleTouch.height === 48,
    JSON.stringify({ idleTouch, expandedTouch, timelineTouch }),
  );
  check(
    "touch: the idle bar is slim, and at 375px the expanded bar keeps detail inside ⋯",
    same(idleTouchButtons, SLIM) &&
      same(
        expandedTouchButtons,
        EXPANDED.filter((b) => !b.startsWith("Detail")),
      ) &&
      expandedTouch.left > 16 &&
      expandedTouch.left < idleTouch.left,
    JSON.stringify({ idleTouchButtons, expandedTouchButtons }),
  );
  check(
    "touch: on a phone the timeline is two rows, the track full width over the controls",
    timelineTouch.height > 80 && timelineTouch.track >= 300,
    JSON.stringify(timelineTouch),
  );
  // iOS 26 Safari: the fixed layout runs under its floating toolbar while the visual viewport
  // stops above it. Fake a 90px overlap and check that the bar (and the settings anchor) lift.
  const barBottom = () =>
    mp.evaluate(
      () =>
        innerHeight -
        document
          .querySelector("[data-motion-inspector]")
          .shadowRoot.querySelector(".panel")
          .getBoundingClientRect().bottom,
    );
  const restBottom = await barBottom();
  await mp.evaluate(() => {
    Object.defineProperty(visualViewport, "height", {
      get: () => innerHeight - 90,
      configurable: true,
    });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await mp.waitForTimeout(400); // sampled once things are quiet, then eased in
  const liftedBottom = await barBottom();
  const settingsLift = await mp.evaluate(() =>
    getComputedStyle(document.querySelector("agentation-toolbar"))
      .getPropertyValue("--mi-lift")
      .trim(),
  );
  check(
    "touch: the bar lifts above a toolbar that overlaps the fixed layout (iOS 26 Safari)",
    Math.round(restBottom) === 16 && Math.round(liftedBottom) === 106 && settingsLift === "90px",
    `${restBottom} → ${liftedBottom}, settings ${settingsLift}`,
  );
  await mp.evaluate(() => {
    delete visualViewport.height;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await mp.waitForTimeout(600); // quiet for 150ms, then a 240ms ease
  const stillBottom = await barBottom();
  await mp.evaluate(() => {
    Object.defineProperty(visualViewport, "height", {
      get: () => innerHeight - 400,
      configurable: true,
    }); // a glitch, not a toolbar
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await mp.waitForTimeout(300);
  const glitchBottom = await barBottom();
  await mp.evaluate(() => {
    delete visualViewport.height;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  check(
    "touch: the lift goes when the overlap goes, and ignores implausible jumps",
    Math.round(stillBottom) === 16 && Math.round(glitchBottom) === 16,
    `${stillBottom} / ${glitchBottom}`,
  );
  await mp.setViewportSize({ width: 380, height: 700 }); // rotation-like width change resets it
  await mp.waitForTimeout(500);
  check(
    "touch: a width change (rotation) re-measures the lift",
    Math.round(await barBottom()) === 16,
    `${await barBottom()}`,
  );
  await mp.setViewportSize({ width: 375, height: 700 });
  await mp.waitForTimeout(300);
  // Typing: the bar steps aside for the keyboard, and comes back after.
  await mp.locator("[data-motion-inspector] button[aria-label='Discard take']").tap();
  await mp.waitForTimeout(400);
  const hiddenWhile = async (fn) => {
    await mp.evaluate(fn);
    await mp.waitForTimeout(250);
    return mp.evaluate(() => {
      const p = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel");
      return p.hasAttribute("data-hidden") && getComputedStyle(p).opacity === "0";
    });
  };
  const hiddenTyping = await hiddenWhile(() => {
    const t = document.createElement("textarea");
    t.id = "smoke-field";
    document.body.appendChild(t);
    t.focus();
  });
  const hiddenAfter = await hiddenWhile(() => document.getElementById("smoke-field").blur());
  check(
    "touch: the bar hides while typing in a field and comes back after",
    hiddenTyping && !hiddenAfter && Math.round(await barBottom()) === 16,
    `${hiddenTyping} ${hiddenAfter}`,
  );
  // Inspect on touch: a tap stands in for hover. First tap on an element inspects it
  // (no click); a second tap on the same element clicks it.
  await mp.evaluate(() => window.scrollTo(0, 0));
  await mp.locator("[data-motion-inspector] button[aria-label='Inspect']").tap();
  await mp.waitForTimeout(150);
  const acct = await mp.locator("button", { hasText: "Account" }).first().boundingBox();
  const menuOpen = () =>
    mp.evaluate(
      () => document.querySelector("[data-account-menu]")?.getAttribute("data-state") === "open",
    );
  await mp.touchscreen.tap(acct.x + acct.width / 2, acct.y + acct.height / 2);
  await mp.waitForTimeout(400);
  const tapCard = await mp.evaluate(
    () =>
      document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".inspect-card")
        ?.textContent ?? "",
  );
  const openAfterFirst = await menuOpen();
  await mp.touchscreen.tap(acct.x + acct.width / 2, acct.y + acct.height / 2);
  await mp.waitForTimeout(400);
  const openAfterSecond = await menuOpen();
  check(
    "touch inspect: a tap shows the card without clicking; a second tap clicks",
    tapCard.includes("Account") && !openAfterFirst && openAfterSecond,
    JSON.stringify({ tapCard: tapCard.slice(0, 40), openAfterFirst, openAfterSecond }),
  );
  await mp.touchscreen.tap(acct.x + acct.width / 2, acct.y + acct.height / 2); // close it again
  await mp.waitForTimeout(300);
  // A finger gets 12px of forgiveness around a tiny shape.
  await mp.locator("[data-pick='dot']").scrollIntoViewIfNeeded();
  const tapped = await mp.evaluate(() => {
    const r = document.querySelector("[data-pick='dot']").getBoundingClientRect();
    return { x: r.left - 10, y: r.top + r.height / 2 };
  });
  await mp.touchscreen.tap(tapped.x, tapped.y);
  await mp.waitForTimeout(300);
  const tapOutline = await outlinedBy(".inspect-box", mp);
  check("touch: a tap 10px from the tiny shape picks it", tapOutline === "dot", `${tapOutline}`);
  // A keyboard connected to the phone: ↑ and ↓ step the tapped element's outline, as on the Mac.
  const lensTap = await mp.evaluate(() => {
    const r = document.querySelector("[data-pick='lens']").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const coverSpot = await mp.evaluate(() => {
    const r = document.querySelector("[data-pick='cover']").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const tapThenOutline = async (spot) => {
    await mp.touchscreen.tap(spot.x, spot.y);
    await mp.waitForTimeout(300);
    return outlinedBy(".inspect-box", mp);
  };
  const pressThenOutline = async (key) => {
    await mp.keyboard.press(key);
    await mp.waitForTimeout(200);
    return outlinedBy(".inspect-box", mp);
  };
  const touchSteps = {
    tapped: await tapThenOutline(lensTap),
    up: await pressThenOutline("ArrowUp"),
    down: await pressThenOutline("ArrowDown"),
    upAgain: await pressThenOutline("ArrowUp"),
    elsewhere: await tapThenOutline(coverSpot),
    back: await tapThenOutline(lensTap),
  };
  check(
    "touch with a keyboard: ↑ and ↓ step the tapped element's outline, and a tap elsewhere resets the step",
    JSON.stringify(touchSteps) ===
      JSON.stringify({
        tapped: "lens",
        up: "icon",
        down: "lens",
        upAgain: "icon",
        elsewhere: "cover",
        back: "lens",
      }),
    JSON.stringify(touchSteps),
  );
  // While annotating, the first tap goes through: Agentation opens its note box on the tapped element.
  await mp.locator("[data-motion-inspector] button[aria-label='Annotate']").tap();
  await mp.waitForTimeout(500);
  const coverTap = await mp.evaluate(() => {
    const r = document.querySelector("[data-pick='cover']").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await mp.touchscreen.tap(coverTap.x, coverTap.y);
  const tapWentThrough = await mp
    .waitForSelector("[data-annotation-popup] textarea", { state: "visible", timeout: 2000 })
    .then(
      () => true,
      () => false,
    );
  check("touch: taps go through while annotating", tapWentThrough);
  await mp.keyboard.press("Escape");
  await mp.waitForTimeout(300);
  // Annotate off again through Agentation's own toggle: the bar is away while its note box has the keyboard.
  await mp.evaluate(() =>
    document
      .querySelector("agentation-toolbar")
      .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
      .click(),
  );
  await mp.waitForTimeout(400);
  await mp.evaluate(() => window.scrollTo(0, 0));
  await mp.waitForTimeout(200);
  // A scroll starts on a new element but never clicks: it must not eat the next tap on the bar.
  const sy = 400;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 120, y: sy }],
  });
  for (let i = 1; i <= 6; i++)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: 120, y: sy - i * 25 }],
    });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await mp.waitForTimeout(1200); // a tap during the fling only stops the scroll (browser behavior)
  await mp.locator("[data-motion-inspector] button[aria-label='Inspect']").tap();
  await mp.waitForTimeout(300);
  check(
    "touch inspect: after a scroll, the next tap on the bar still works",
    (await mp.evaluate(() => window.__motionInspector.getState().inspect)) === false,
  );

  // Pinch zoom on touch: the bar stays at the bottom centre of what is on screen, at
  // its normal size, as with a mouse (Ronny, Nov 10, 2026).
  const touchBar = () =>
    mp.evaluate(() => {
      const v = visualViewport;
      const r = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".clip")
        .getBoundingClientRect();
      const round = (n) => Math.round(n * 10) / 10;
      return {
        left: round((r.left - v.offsetLeft) * v.scale),
        right: round((v.offsetLeft + v.width - r.right) * v.scale),
        bottom: round((v.offsetTop + v.height - r.bottom) * v.scale),
        width: round(r.width * v.scale),
        height: round(r.height * v.scale),
      };
    });
  await mp.evaluate(() => window.scrollTo(0, 0));
  await mp.waitForTimeout(300);
  const touchBarRest = await touchBar();
  // While the view is moving the bar steps out (on a phone it can't follow the
  // fingers without wobbling), and it eases back in once the view is still.
  const barAway = () =>
    mp.evaluate(() =>
      document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel")
        .hasAttribute("data-moving"),
    );
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.5 });
  await mp.waitForTimeout(60);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await mp.waitForTimeout(60);
  const outWhileZooming = await barAway();
  await mp.waitForTimeout(600);
  const backWhenStill =
    !(await barAway()) &&
    (await mp.evaluate(
      () =>
        getComputedStyle(
          document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".panel"),
        ).opacity,
    )) === "1";
  check(
    "touch: the bar steps out while the zoom is changing and is back once it is still",
    outWhileZooming && backWhenStill,
    JSON.stringify({ outWhileZooming, backWhenStill }),
  );
  // From the frame review of Ronny's iPhone recording (Nov 10, 2026): the bar must be
  // gone before the page moves, must not move while it is away, and must not come back
  // while fingers are down.
  const barStyle = () =>
    mp.evaluate(() => {
      const p = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel");
      return {
        away: p.hasAttribute("data-moving"),
        opacity: getComputedStyle(p).opacity,
        scale: p.style.getPropertyValue("--vs"),
      };
    });
  const fingers = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await mp.waitForTimeout(600);
  await fingers("touchStart", [
    [120, 300],
    [240, 420],
  ]);
  await mp.waitForTimeout(40);
  const twoDown = await barStyle();
  await mp.waitForTimeout(500);
  const twoHeld = await barStyle();
  await fingers("touchEnd", []);
  await mp.waitForTimeout(500);
  const twoUp = await barStyle();
  check(
    "touch: two fingers down hide the bar at once, with no fade, until they lift",
    twoDown.away && twoDown.opacity === "0" && twoHeld.away && !twoUp.away && twoUp.opacity === "1",
    JSON.stringify({ twoDown, twoHeld, twoUp }),
  );
  // The fingers' element leaves the page mid-touch: its touchend never reaches the
  // window, and the bar must come back all the same.
  await mp.evaluate(() => {
    const d = document.createElement("div");
    d.id = "mi-gone-mid-touch";
    d.style.cssText = "position:fixed;inset:0;z-index:2147483646";
    document.body.append(d);
  });
  await fingers("touchStart", [
    [120, 300],
    [240, 420],
  ]);
  await mp.waitForTimeout(40);
  const goneDown = await barStyle();
  await mp.evaluate(() => document.getElementById("mi-gone-mid-touch").remove());
  await fingers("touchEnd", []);
  await mp.waitForTimeout(500);
  const goneUp = await barStyle();
  check(
    "touch: the bar comes back when the touched element left the page before the fingers lifted",
    goneDown.away && !goneUp.away && goneUp.opacity === "1",
    JSON.stringify({ goneDown, goneUp }),
  );
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await mp.waitForTimeout(600);
  const zoomedStill = await barStyle();
  await fingers("touchStart", [[200, 300]]);
  await fingers("touchMove", [[200, 290]]);
  await fingers("touchMove", [[200, 280]]);
  await mp.waitForTimeout(40);
  const panning = await barStyle();
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 3 });
  await mp.waitForTimeout(500);
  const heldAtThree = await barStyle();
  const shell = () =>
    mp.evaluate(() => {
      const r = document.querySelector("[data-motion-inspector]").shadowRoot;
      const t = getComputedStyle(r.querySelector(".shell")).transform;
      return {
        opacity: Number(getComputedStyle(r.querySelector(".panel")).opacity),
        scale: t === "none" ? 1 : Number(t.slice(7).split(",")[0]),
      };
    });
  const shellAway = await shell();
  await fingers("touchEnd", []);
  // The return, sampled as it happens: it fades and grows in together.
  const returning = [];
  for (let i = 0; i < 40; i++) {
    returning.push(await shell());
    await mp.waitForTimeout(12);
  }
  await mp.waitForTimeout(400);
  const fingerUp = await barStyle();
  const shellBack = await shell();
  check(
    "touch: the bar comes back eased, growing in from slightly small as it fades in",
    shellAway.scale === 0.96 &&
      shellBack.scale === 1 &&
      shellBack.opacity === 1 &&
      returning.some((f) => f.opacity > 0.05 && f.opacity < 0.95 && f.scale > 0.96 && f.scale < 1),
    JSON.stringify({
      shellAway,
      mid: returning.filter((f) => f.opacity > 0 && f.opacity < 1).slice(0, 6),
    }),
  );
  // Safari keeps resizing its toolbar after the fingers lift: the view changes with
  // no touch and no change of zoom. The bar glides to its new place; it doesn't blink out.
  await mp.setViewportSize({ width: 375, height: 640 });
  await mp.waitForTimeout(50);
  const afterResize = await barStyle();
  await mp.waitForTimeout(600);
  const glided = await touchBar();
  await mp.setViewportSize({ width: 375, height: 700 });
  await mp.waitForTimeout(600);
  check(
    "touch: a change of view with no touch and the same zoom moves the bar without hiding it",
    !afterResize.away && afterResize.opacity === "1" && Math.abs(glided.bottom - 16) <= 1.5,
    JSON.stringify({ afterResize, glided }),
  );
  check(
    "touch: a zoomed pan hides the bar; it stays put and away while the finger is down, then returns placed for the new zoom",
    !zoomedStill.away &&
      zoomedStill.scale === "0.5" &&
      panning.away &&
      heldAtThree.away &&
      heldAtThree.scale === "0.5" &&
      !fingerUp.away &&
      Math.abs(Number(fingerUp.scale) - 1 / 3) < 0.001,
    JSON.stringify({ zoomedStill, panning, heldAtThree, fingerUp }),
  );
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await mp.waitForTimeout(600);
  const touchScale = await mp.evaluate(() => visualViewport.scale);
  const touchBarZoomed = await touchBar();
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await mp.waitForTimeout(500);
  const touchBarBack = await touchBar();
  const sameBar = (a, b) => Object.keys(a).every((k) => Math.abs(a[k] - b[k]) <= 1.5);
  check(
    "touch: under 2× pinch zoom the bar is at the bottom centre of what is on screen, at its normal size, and back in place after",
    touchScale === 2 &&
      touchBarRest.bottom === 16 &&
      touchBarRest.height === 48 &&
      sameBar(touchBarZoomed, touchBarRest) &&
      sameBar(touchBarBack, touchBarRest),
    JSON.stringify({ touchBarRest, touchBarZoomed, touchBarBack }),
  );

  // A tap that inspects under 2× zoom: the outline hugs what was tapped, and the card
  // is on screen at its normal size (#247: the card, chip and outline stay in view at
  // normal size under pinch zoom on touch too).
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await mp.waitForTimeout(600);
  await mp.evaluate(() => window.__motionInspector.toggleInspect());
  // A third of the way down the middle of what is on screen (touch points are given
  // in screen px, from the visible area's corner).
  const tapAt = await mp.evaluate(() => ({
    x: (visualViewport.width / 2) * visualViewport.scale,
    y: (visualViewport.height / 3) * visualViewport.scale,
  }));
  await fingers("touchStart", [[tapAt.x, tapAt.y]]);
  await fingers("touchEnd", []);
  await mp.waitForTimeout(500);
  const tapOverlays = await mp.evaluate(() => {
    const v = visualViewport;
    const root = document.querySelector("[data-motion-inspector]").shadowRoot;
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    };
    const outline = box(root.querySelector(".inspect-box"));
    const card = box(root.querySelector(".inspect-card"));
    const same = (el) => {
      const r = el.getBoundingClientRect();
      return ["x", "y", "w", "h"].every(
        (k) => Math.abs({ x: r.left, y: r.top, w: r.width, h: r.height }[k] - outline[k]) < 1,
      );
    };
    return {
      scale: v.scale,
      outline,
      card,
      hugs: !!outline && [...document.querySelectorAll("body *")].some(same),
      cardOnScreen: card && {
        width: Math.round(card.w * v.scale),
        inView:
          card.x >= v.offsetLeft - 0.5 &&
          card.y >= v.offsetTop - 0.5 &&
          card.x + card.w <= v.offsetLeft + v.width + 0.5 &&
          card.y + card.h <= v.offsetTop + v.height + 0.5,
      },
    };
  });
  await mp.evaluate(() => window.__motionInspector.toggleInspect());
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await mp.waitForTimeout(500);
  check(
    "touch, 2× zoom: a tap with Inspect on outlines what was tapped, and the card is on screen at its normal size",
    tapOverlays.scale === 2 &&
      tapOverlays.hugs &&
      Math.abs(tapOverlays.cardOnScreen?.width - 300) <= 2 &&
      tapOverlays.cardOnScreen?.inView,
    JSON.stringify(tapOverlays),
  );

  // Picking by tap must not take the keyboard: the search bar focuses its field on a
  // press on its icon or its edge, and a tap that only inspects or annotates is not a
  // press on the page (Ronny's iPhone, Nov 10, 2026: the keyboard came up).
  await mp.goto(`${BASE}/preview`);
  await mp.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await mp.waitForTimeout(1500);
  const iconPoint = await mp.evaluate(() => {
    const input = document.querySelector("input");
    input.scrollIntoView({ block: "center" });
    const r = input.parentElement.querySelector("svg").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const focused = () => mp.evaluate(() => document.activeElement?.tagName ?? null);
  await mp.touchscreen.tap(iconPoint.x, iconPoint.y);
  await mp.waitForTimeout(300);
  const plainTap = await focused();
  await mp.evaluate(() => document.activeElement?.blur());
  await mp.evaluate(() => window.__motionInspector.toggleInspect());
  await mp.waitForTimeout(300);
  await mp.touchscreen.tap(iconPoint.x, iconPoint.y);
  await mp.waitForTimeout(400);
  const inspectTap = {
    focus: await focused(),
    card: await mp.evaluate(
      () =>
        !!document
          .querySelector("[data-motion-inspector]")
          .shadowRoot.querySelector(".inspect-card"),
    ),
  };
  await mp.evaluate(() => window.__motionInspector.toggleInspect());
  await mp.evaluate(() => document.activeElement?.blur()); // the bar is away while a field has the keyboard
  await mp.waitForTimeout(300);
  await mp.keyboard.press("Shift+KeyA");
  await mp.waitForTimeout(600);
  await mp.touchscreen.tap(iconPoint.x, iconPoint.y);
  const notePopup = await mp
    .waitForSelector("[data-annotation-popup] textarea", { state: "visible", timeout: 2000 })
    .then(
      () => true,
      () => false,
    );
  const annotateTap = await mp.evaluate(() => {
    const a = document.activeElement;
    return a === document.querySelector("input") ? "the search field" : "elsewhere";
  });
  check(
    "touch: a tap that inspects or annotates the search icon doesn't put the cursor in the search field",
    plainTap === "INPUT" &&
      inspectTap.focus !== "INPUT" &&
      inspectTap.card &&
      notePopup &&
      annotateTap === "elsewhere",
    JSON.stringify({ plainTap, inspectTap, notePopup, annotateTap }),
  );
  await mp.keyboard.press("Escape");

  await phone.close();
});
