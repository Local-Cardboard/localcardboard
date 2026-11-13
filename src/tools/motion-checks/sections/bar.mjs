import {
  page,
  engine,
  state,
  wait,
  setSpeed,
  inPanel,
  barButtons,
  SLIM,
  EXPANDED,
  same,
  check,
  section,
  ANNOTATIONS_KEY,
} from "../harness.mjs";

// ---------------------------------------------------------------- panel
section("bar", async () => {
  const panel = page.locator("[data-motion-inspector] .panel");
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(400);
  const box = await panel.boundingBox();
  const windowHeight = await page.evaluate(() => innerHeight); // the real window's, at density 2
  check(
    "one bar, centered at the bottom",
    box && Math.abs(box.x + box.width / 2 - 600) <= 2 && box.y > windowHeight - 100,
    JSON.stringify(box),
  );
  const idleButtons = await barButtons();
  check(
    "idle bar with no annotation: record, freeze, speed, inspect | annotate",
    same(idleButtons, SLIM),
    JSON.stringify(idleButtons),
  );
  check(
    "Agentation's own toolbar is hidden (our bar drives it)",
    await page.evaluate(
      () =>
        getComputedStyle(
          document
            .querySelector("agentation-toolbar")
            .shadowRoot.querySelector("[data-agentation-toolbar]"),
        ).visibility === "hidden",
    ),
  );
  await inPanel("button[aria-label='Record']").hover();
  await wait(100);
  check(
    "hover shows an instant tooltip with the shortcut",
    (await inPanel(".tip").textContent()) === "Record⇧R",
  );
  await page.mouse.move(600, 300);
  // Straight from the page onto a button, in one step: a quick mouse skips the bar's
  // 2px edge, and the tooltip must still come.
  const freezeAt = await inPanel("button[aria-label='Freeze']").boundingBox();
  await page.mouse.move(freezeAt.x + freezeAt.width / 2, freezeAt.y + freezeAt.height / 2);
  await wait(100);
  check(
    "a pointer arriving straight from the page gets the tooltip too",
    (await inPanel(".tip").count()) === 1 && (await inPanel(".tip").textContent()) === "Freeze⌥P",
    `${await inPanel(".tip").count()}`,
  );
  await page.mouse.move(600, 300);
  // The speed menu from the keyboard: arrows move through it, Escape hands focus back.
  const focusedInBar = () =>
    page.evaluate(() => {
      const a = document.querySelector("[data-motion-inspector]").shadowRoot.activeElement;
      return a ? (a.getAttribute("aria-label") ?? a.textContent) : null;
    });
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label^='Speed']")
      .focus(),
  );
  await page.keyboard.press("Enter");
  await wait(150);
  await page.keyboard.press("ArrowDown");
  const menuFirst = await focusedInBar();
  await page.keyboard.press("ArrowDown");
  const menuSecond = await focusedInBar();
  await page.keyboard.press("ArrowUp");
  const menuBack = await focusedInBar();
  await page.keyboard.press("Escape");
  await wait(100);
  const afterEscape = await focusedInBar();
  check(
    "speed menu by keyboard: ↓ and ↑ move through the speeds, Escape closes it and returns focus to Speed",
    menuFirst === "1×normal" &&
      menuSecond === "0.5×" &&
      menuBack === "1×normal" &&
      afterEscape === "Speed 1×" &&
      (await inPanel(".menu").count()) === 0,
    JSON.stringify({ menuFirst, menuSecond, menuBack, afterEscape }),
  );
  // Choosing a speed from the keyboard hands focus back to Speed too.
  await page.keyboard.press("Enter");
  await wait(150);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await wait(100);
  const afterPick = await focusedInBar();
  await setSpeed(1);
  check("a speed chosen by keyboard returns focus to Speed", afterPick === "Speed 0.5×", afterPick);
  // With Inspect on, the menu's arrows are the menu's: the outline doesn't step out.
  await page.keyboard.press("Shift+KeyI");
  await page.mouse.move(600, 300);
  await wait(200);
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label^='Speed']")
      .focus(),
  );
  await page.keyboard.press("Enter");
  await wait(150);
  for (const key of ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowUp"]) await page.keyboard.press(key);
  const stepsInMenu = await engine(() => window.__motionInspector.stepped.levels);
  await page.keyboard.press("Escape");
  await wait(100);
  await page.keyboard.press("Shift+KeyI");
  check(
    "with Inspect on, ↑ and ↓ in the speed menu don't step the outline",
    stepsInMenu === 0,
    `${stepsInMenu} steps`,
  );
  // Inspect switched on by a click leaves focus on its button: ↑ still steps out.
  await inPanel("button[aria-label='Inspect']").click();
  await page.mouse.move(600, 300);
  await wait(200);
  await page.keyboard.press("ArrowUp");
  const stepsFromButton = await engine(() => window.__motionInspector.stepped.levels);
  await inPanel("button[aria-label='Inspect']").click();
  await page.mouse.move(600, 300);
  await page.evaluate(() =>
    document.querySelector("[data-motion-inspector]").shadowRoot.activeElement?.blur(),
  );
  check(
    "with focus on a bar button and no menu open, ↑ still steps the outline out",
    stepsFromButton === 1,
    `${stepsFromButton} steps`,
  );
  // Only a shortcut switches the bar's motion off: not Shift alone, not a letter typed on the page.
  const instantAfter = async (key) => {
    await page.keyboard.press(key);
    return page.evaluate(() =>
      document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel")
        .hasAttribute("data-instant"),
    );
  };
  await wait(500);
  const instantShift = await instantAfter("Shift");
  await wait(500);
  const instantLetter = await instantAfter("KeyX");
  await wait(500);
  check(
    "Shift alone, or a key that is no shortcut, leaves the bar's morph and fade on",
    !instantShift && !instantLetter,
    JSON.stringify({ instantShift, instantLetter }),
  );
  await page.evaluate(() =>
    document.querySelector("[data-motion-inspector]").shadowRoot.activeElement?.blur(),
  );
  // The bar's look with a mouse and keyboard (the desktop look list, #257).
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label='Record']")
      .focus(),
  );
  await page.keyboard.press("Tab");
  await wait(100);
  check(
    "a button focused from the keyboard shows its tooltip too",
    (await focusedInBar()) === "Freeze" &&
      (await inPanel(".tip").count()) === 1 &&
      (await inPanel(".tip").textContent()) === "Freeze⌥P",
    `${await focusedInBar()}, ${await inPanel(".tip").count()} tooltip`,
  );
  await page.evaluate(() =>
    document.querySelector("[data-motion-inspector]").shadowRoot.activeElement?.blur(),
  );
  const look = await page.evaluate(() => {
    const r = document.querySelector("[data-motion-inspector]").shadowRoot;
    const a = r.querySelector("button[aria-label='Record']").getBoundingClientRect();
    const b = r.querySelector("button[aria-label='Freeze']").getBoundingClientRect();
    const at = (x, y) =>
      r.elementFromPoint(x, y)?.closest("button")?.getAttribute("aria-label") ?? null;
    return {
      // The 2px strip between two buttons, and the bar's 2px edge above one.
      between: at((a.right + b.left) / 2, a.top + a.height / 2),
      edge: at(a.left + a.width / 2, a.top - 1),
    };
  });
  check(
    "no dead strips: the gap between two buttons and the bar's edge above a button press a button",
    look.between !== null && look.edge === "Record",
    JSON.stringify(look),
  );
  const freezeBox = await inPanel("button[aria-label='Freeze']").boundingBox();
  await page.mouse.move(freezeBox.x + 16, freezeBox.y + 16);
  await page.mouse.down();
  await wait(200);
  const pressed = await inPanel("button[aria-label='Freeze']").evaluate(
    (b) => getComputedStyle(b).transform,
  );
  await page.mouse.up();
  await wait(200);
  await page.keyboard.press("Alt+KeyP"); // the press froze the page: undo it
  check("a pressed button scales to 0.97", pressed === "matrix(0.97, 0, 0, 0.97, 0, 0)", pressed);
  await page.keyboard.press("Shift+KeyI");
  await page.mouse.move(600, 300);
  await wait(250);
  const background = () =>
    inPanel("button[aria-label='Inspect']").evaluate((b) => getComputedStyle(b).backgroundColor);
  const onRest = await background();
  await inPanel("button[aria-label='Speed 1×']").hover();
  await inPanel("button[aria-label='Inspect']").hover();
  await wait(250);
  const onHover = await background();
  await page.keyboard.press("Shift+KeyI");
  await page.mouse.move(600, 300);
  check("a toggle that is on still answers to hover", onRest !== onHover, `${onRest} / ${onHover}`);
  // A shortcut changes the bar at once: no morph, no fade. A click keeps both.
  await page.keyboard.press("Shift+KeyR");
  const byKey = [];
  for (let i = 0; i < 12; i++) {
    byKey.push(
      await page.evaluate(() => {
        const r = document.querySelector("[data-motion-inspector]").shadowRoot;
        const m = /inset\(\S+ (\S+)px/.exec(getComputedStyle(r.querySelector(".clip")).clipPath);
        return [
          m ? Math.round(Number(m[1])) : null,
          getComputedStyle(r.querySelector(".content")).opacity,
        ];
      }),
    );
    await wait(16);
  }
  await page.keyboard.press("Shift+KeyR");
  await wait(400);
  await engine(() => window.__motionInspector.exitReplay());
  await wait(500);
  const insetsByKey = [...new Set(byKey.map((f) => f[0]).filter((x) => x !== null))];
  check(
    "a shortcut changes the bar at once: no morph and no fade",
    insetsByKey.length <= 1 && byKey.every((f) => f[1] === "1"),
    JSON.stringify(byKey),
  );

  // ---------------------------------------------------------------- the slim idle bar
  // Detail, copy and ⋯ show when there is something to copy: Annotate on, an
  // annotation on this page, or a take on the timeline.
  const clipInsets = () =>
    page.evaluate(() => {
      const clip = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".clip");
      const m = /inset\(\S+ (\S+)px/.exec(getComputedStyle(clip).clipPath);
      return m ? Number(m[1]) : null;
    });
  const slimWidth = (await inPanel(".clip").boundingBox()).width;
  await inPanel("button[aria-label='Annotate']").click();
  // The morph: the bar takes the wider size at once and a clip-path inset opens to it.
  const openInsets = [];
  for (let i = 0; i < 25; i++) {
    openInsets.push(await clipInsets());
    await wait(16);
  }
  await wait(400);
  const expandedButtons = await barButtons();
  const expandedWidth = (await inPanel(".clip").boundingBox()).width;
  check(
    "Annotate on: detail, copy and ⋯ appear",
    same(expandedButtons, EXPANDED),
    `${expandedButtons}`,
  );
  const side = (expandedWidth - slimWidth) / 2;
  check(
    "…with the bar's morph, not a jump between the two widths",
    expandedWidth > slimWidth + 80 && openInsets.some((x) => x !== null && x > 1 && x < side - 1),
    `${slimWidth} → ${expandedWidth}, insets ${openInsets.filter((x) => x !== null).map(Math.round)}`,
  );
  // A button hovered while the bar is shrinking: the bar settles to its new width
  // under a still pointer, and the tooltip must still sit over its button.
  await page.keyboard.press("Shift+KeyA"); // Annotate off: the bar starts to slim
  for (let i = 0; i < 80 && (await clipInsets()) === null; i++) await wait(10); // …and is slimming
  await inPanel("button[aria-label='Record']").hover();
  await inPanel("button[aria-label='Freeze']").hover();
  await wait(700);
  const tipOff = await page.evaluate(() => {
    const r = document.querySelector("[data-motion-inspector]").shadowRoot;
    const t = r.querySelector(".tip")?.getBoundingClientRect();
    const b = r.querySelector("button[aria-label='Freeze']").getBoundingClientRect();
    return t ? Math.round(t.left + t.width / 2 - (b.left + b.width / 2)) : null;
  });
  check(
    "a tooltip stays over its button when the bar settles to a new width under it",
    tipOff !== null && Math.abs(tipOff) <= 1,
    `${tipOff}px off`,
  );
  await page.mouse.move(600, 300);
  await inPanel("button[aria-label='Annotate']").click();
  await wait(700);
  // A tooltip on a button that is about to leave must leave with it.
  await inPanel("button[aria-label='Annotate']").hover();
  await inPanel("button[aria-label='Copy animation state']").hover();
  await wait(100);
  const copyTip = await inPanel(".tip").textContent();
  await page.keyboard.press("Shift+KeyA");
  const closeInsets = [];
  for (let i = 0; i < 25; i++) {
    closeInsets.push(await clipInsets());
    await wait(16);
  }
  await wait(400);
  check(
    "Annotate off again with no annotation: five buttons",
    same(await barButtons(), SLIM),
    `${await barButtons()}`,
  );
  check(
    "…the bar slims at once for a shortcut, and the tooltip of a button that left goes with it",
    copyTip === "Copy⇧C" &&
      (await inPanel(".tip").count()) === 0 &&
      // ⇧A is a shortcut: the bar slims at once, with no shape in between.
      closeInsets.every((x) => x === null || x >= side - 1),
    `${copyTip}, insets ${closeInsets.filter((x) => x !== null).map(Math.round)}`,
  );
  await page.mouse.move(600, 300); // off the bar: a hovered button's tooltip comes first
  await page.keyboard.press("Shift+KeyD");
  const slimDetail = (await state()).detail;
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+KeyD"); // back round to Moderate
  await page.keyboard.press("Shift+KeyC");
  await wait(300);
  check(
    "⇧D and ⇧C work from the five-button bar",
    slimDetail === "detailed" &&
      (await state()).detail === "moderate" &&
      ((await engine(() => window.__motionInspector.lastCopy))?.text ?? "").startsWith(
        "# Animation State",
      ) &&
      ((await inPanel(".tip").textContent()) ?? "").startsWith("Copied"),
    `${slimDetail}`,
  );
  await wait(1900); // the "Copied" tooltip goes

  // ---------------------------------------------------------------- shortcuts: speed and detail
  await page.keyboard.press("Shift+KeyS");
  await page.keyboard.press("Shift+KeyS");
  check(
    "⇧S cycles 1 → 0.5 → 0.25",
    (await state()).speed === 0.25,
    `speed ${(await state()).speed}`,
  );
  const detail0 = (await state()).detail;
  await page.keyboard.press("Shift+KeyD");
  check(
    "⇧D cycles detail level",
    (await state()).detail !== detail0,
    `${detail0} → ${(await state()).detail}`,
  );
  await engine(() => window.__motionInspector.setDetail("moderate"));
  await setSpeed(1);

  // ---------------------------------------------------------------- speed: CSS transitions before their first frame
  await page.click(".account-trigger");
  await wait(700);
  await setSpeed(0.25);
  const menuRates = await engine(async () => {
    document.querySelector(".account-trigger").click(); // close
    await Promise.resolve();
    await new Promise((r) => queueMicrotask(r)); // MutationObserver flush has run
    return document
      .querySelector(".menu")
      .getAnimations()
      .map((a) => Animation.prototype.__motionInspectorRate.get.call(a)); // the browser's rate
  });
  check(
    "0.25×: menu close transitions get rate 0.25 before their first frame (the browser's; the page reads 1)",
    menuRates.length === 2 && menuRates.every((r) => r === 0.25),
    JSON.stringify(menuRates),
  );
  await wait(2200);

  // ---------------------------------------------------------------- speed: Web Animations
  await page.click("text=Show toast");
  await page.waitForSelector("[data-toast]");
  await wait(50);
  const toastRates = await engine(
    () =>
      document
        .querySelector("[data-toast]")
        .getAnimations()
        .map((a) => Animation.prototype.__motionInspectorRate.get.call(a)), // the browser's rate
  );
  check(
    "0.25×: element.animate() toast gets rate 0.25",
    toastRates.length > 0 && toastRates.every((r) => r === 0.25),
    JSON.stringify(toastRates),
  );

  // ---------------------------------------------------------------- speed: rAF + performance.now
  const rafX = () =>
    engine(
      () => new DOMMatrix(getComputedStyle(document.querySelector("[data-raf-box]")).transform).m41,
    );
  await setSpeed(1);
  await page.click("text=Run rAF box");
  await wait(400);
  const raf1 = await rafX();
  await wait(900);
  await page.click("text=Run rAF box"); // runs back to 0
  await wait(1300);
  await setSpeed(0.25);
  await page.click("text=Run rAF box");
  await wait(400);
  const raf025 = await rafX();
  check(
    "0.25×: rAF box moves slower (virtual clock)",
    raf025 > 10 && raf025 < raf1 * 0.6,
    `x after 400ms: 1× ${raf1.toFixed(0)}px, 0.25× ${raf025.toFixed(0)}px`,
  );
  await setSpeed(1);
  await wait(1200);

  // ---------------------------------------------------------------- speed: Framer Motion spring
  const springX = () =>
    engine(
      () =>
        new DOMMatrix(getComputedStyle(document.querySelector("[data-spring-box]")).transform).m41,
    );
  // Sample early: this spring overshoots, so later samples can coincide.
  await page.click("text=Toggle spring");
  await wait(60);
  const spring1 = await springX();
  await wait(1500);
  await page.click("text=Toggle spring"); // back to 0
  await wait(1500);
  await setSpeed(0.25);
  await page.click("text=Toggle spring");
  await wait(60);
  const spring025 = await springX();
  check(
    "0.25×: Framer Motion spring moves slower",
    spring1 > 5 && spring025 < spring1 * 0.5,
    `x after 60ms: 1× ${spring1.toFixed(0)}px, 0.25× ${spring025.toFixed(0)}px`,
  );
  await setSpeed(1);
  await wait(1500);
  await page.click("text=Toggle spring");
  await wait(1500);

  // ---------------------------------------------------------------- speed: setTimeout waits for the slowed exit
  await setSpeed(0.25);
  await page.click("[data-notice] >> text=Dismiss");
  await wait(600); // 150ms of virtual time; the 300ms timer must not have fired
  const noticeMid = await engine(() => {
    const n = document.querySelector("[data-notice]");
    return n ? Number(getComputedStyle(n).opacity) : null;
  });
  check(
    "0.25×: notice still mid-exit at 600ms real (timer slowed too)",
    noticeMid !== null && noticeMid > 0.05,
    `opacity ${noticeMid}`,
  );
  await wait(900);
  check(
    "0.25×: notice removed after ~1200ms real",
    (await engine(() => !document.querySelector("[data-notice]"))) === true,
  );
  await setSpeed(1);
  await page.click("text=Show notice again");

  // ---------------------------------------------------------------- freeze (Alt+P)
  await page.click(".account-trigger");
  await wait(700);
  await page.click(".account-trigger");
  await wait(150);
  await page.keyboard.press("Alt+KeyP");
  check("Alt+P freezes", (await state()).frozen === true);
  await wait(50);
  check(
    "frozen: a shield keeps hover and clicks off the page (⇧I lifts it)",
    await page.evaluate(
      () => !!document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".shield"),
    ),
  );
  check(
    "frozen: our bar stays above the shield",
    await page.evaluate(() => {
      const host = document.querySelector("[data-motion-inspector]");
      const b = host.shadowRoot.querySelector("[aria-label='Annotate']").getBoundingClientRect();
      return (
        host.shadowRoot
          .elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
          ?.closest("button")
          ?.getAttribute("aria-label") === "Annotate"
      );
    }),
  );
  await page.keyboard.press("Shift+KeyI");
  // The menu's own padding: over an item, the item is picked.
  const mb = await engine(() => {
    const r = document.querySelector(".menu").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + 2 };
  });
  await page.mouse.move(mb.x, mb.y);
  await wait(400);
  const hoverCard = await page.evaluate(
    () =>
      document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".inspect-card")
        ?.textContent ?? "",
  );
  check(
    "⇧I inspect: hovering the frozen menu shows its outline and live opacity",
    hoverCard.includes("Account menu") &&
      /opacity/.test(hoverCard) &&
      (await page.evaluate(
        () =>
          !!document
            .querySelector("[data-motion-inspector]")
            .shadowRoot.querySelector(".inspect-box"),
      )),
    hoverCard.slice(0, 120),
  );
  await page.keyboard.press("Shift+KeyI");
  await page.mouse.move(5, 5);
  const f1 = await engine(() => ({
    opacity: Number(getComputedStyle(document.querySelector(".menu")).opacity),
    times: document
      .querySelector(".menu")
      .getAnimations()
      .map((a) => a.currentTime),
  }));
  await wait(500);
  const f2 = await engine(() => ({
    opacity: Number(getComputedStyle(document.querySelector(".menu")).opacity),
    times: document
      .querySelector(".menu")
      .getAnimations()
      .map((a) => a.currentTime),
  }));
  const rounded = f2.times.map((t) => Math.round(t));
  check(
    "freeze keeps the menu mid-fade (transitions paused, not cancelled)",
    f1.times.length === 2 &&
      f2.opacity > 0 &&
      f2.opacity < 1 &&
      JSON.stringify(f1.times) === JSON.stringify(f2.times),
    `opacity ${f2.opacity.toFixed(3)}, currentTime ${rounded.join("/")}`,
  );
  const held = await engine(async () => {
    let fired = false;
    setTimeout(() => (fired = true), 30);
    await new Promise((r) => window.__motionInspectorReal.setTimeout(r, 200));
    const a = [Date.now(), Date.now(), Date.now()];
    return { fired, unique: a[0] < a[1] && a[1] < a[2] };
  });
  check("frozen: setTimeout is held", held.fired === false);
  check("frozen: Date.now() still unique per call (Agentation IDs)", held.unique);
  await page.keyboard.press("Alt+KeyP");
  await wait(800);
  check(
    "unfreeze: the fade finishes",
    (await engine(() => Number(getComputedStyle(document.querySelector(".menu")).opacity))) === 0,
  );

  // ---------------------------------------------------------------- Agentation: pause button and P go to our freeze
  await page.keyboard.press("Control+Shift+KeyF");
  await wait(400);
  check(
    "Agentation toolbar opens",
    await engine(
      () =>
        document
          .querySelector("agentation-toolbar")
          .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
          .getAttribute("aria-expanded") === "true",
    ),
  );
  await engine(() =>
    document
      .querySelector("agentation-toolbar")
      .shadowRoot.querySelector('button[aria-label="Pause animations"]')
      .click(),
  ); // hidden, but still wired
  const pauseBtn = await engine(() => ({
    frozen: window.__motionInspector.getState().frozen,
    agentationStyle: !!document.getElementById("feedback-freeze-styles"),
  }));
  check(
    "Agentation's pause button → our freeze, its own pause not run",
    pauseBtn.frozen && !pauseBtn.agentationStyle,
    JSON.stringify(pauseBtn),
  );
  await engine(() =>
    document
      .querySelector("agentation-toolbar")
      .shadowRoot.querySelector('button[aria-label="Pause animations"]')
      .click(),
  ); // hidden, but still wired
  check("…and clicking it again unfreezes", (await state()).frozen === false);
  await page.keyboard.press("KeyP");
  const pKey = await engine(() => ({
    frozen: window.__motionInspector.getState().frozen,
    agentationStyle: !!document.getElementById("feedback-freeze-styles"),
  }));
  check(
    "Agentation's P key → our freeze",
    pKey.frozen && !pKey.agentationStyle,
    JSON.stringify(pKey),
  );
  await page.keyboard.press("KeyP");

  // ---------------------------------------------------------------- annotation 1: hover card, nothing running
  const card = page.locator(".card").nth(1);
  await card.hover();
  await wait(1300); // past the 1s window in which a finished transition still shows "@ done"
  await card.click();
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300); // Agentation focuses the note box after it opens
  const before = await state();
  await page.keyboard.type("Slow Down, Copy Later");
  check(
    "typing capitals in Agentation's note box doesn't trigger ⇧S/⇧D/⇧C",
    JSON.stringify(await state()) === JSON.stringify(before),
  );
  await page.keyboard.press("Control+A");
  await page.keyboard.type("lift it a bit more");
  await page.keyboard.press("Enter");
  await wait(400);

  // ---------------------------------------------------------------- annotation 2: closing menu, frozen, at 0.25×
  await page.keyboard.press("Control+Shift+KeyF"); // close toolbar so clicks reach the app
  await wait(300);
  await setSpeed(0.25);
  await page.click(".account-trigger");
  await wait(2500);
  await page.click(".account-trigger");
  await wait(1200); // ~300ms of virtual time
  await page.keyboard.press("Alt+KeyP");
  await page.keyboard.press("Control+Shift+KeyF");
  await wait(300);
  const menuBox = await page.locator(".menu").boundingBox();
  await page.mouse.click(menuBox.x + menuBox.width / 2, menuBox.y + 20);
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300); // Agentation focuses the note box after it opens
  await page.keyboard.type("feels heavy on the way out");
  await page.keyboard.press("Enter");
  await wait(400);

  const captures = await engine(() => window.__motionInspector.captures.all());
  check(
    "two annotations captured at the click",
    captures.length === 2 && captures.every((c) => c.capturedAt === "click"),
    captures.map((c) => `${c.capturedAt}:${c.comment}`).join(", "),
  );

  // ---------------------------------------------------------------- one block per annotation (#264)
  // The copy is ours alone: Agentation's block is gone, so each comment appears once.
  const copies = async (press) => {
    const n = (await state()).copyCount;
    await press();
    await wait(500);
    const last = await engine(() => window.__motionInspector.lastCopy);
    return { text: last?.text ?? "", ok: last?.ok === true, count: (await state()).copyCount - n };
  };
  const combined = await copies(() => page.keyboard.press("Shift+KeyC"));
  const text = combined.text;
  const once = (needle) => text.split(needle).length === 2;
  // The Annotations section (the rest, hover and long frames, moves between two copies).
  const annotationsOf = (t) =>
    t.slice(t.indexOf("## Annotations"), t.indexOf("\n\nInteraction state"));
  check(
    "⇧C with Annotate on: each comment once, in its own numbered block, and none of Agentation's block",
    once('### 1. "lift it a bit more"') &&
      once("lift it a bit more") &&
      once('### 2. "feels heavy on the way out"') &&
      once("feels heavy on the way out") &&
      !/Page Feedback|\*\*(Location|Feedback|React|Viewport):\*\*/.test(text),
    text.slice(0, 300),
  );
  check("…copied once, not once by us and again by Agentation's C", combined.count === 1);
  // The layout viewport in CSS pixels, as the header reads it (README, The copy and Agentation).
  const screen = await engine(
    () =>
      `viewport ${document.documentElement.clientWidth}×${document.documentElement.clientHeight} · density ${devicePixelRatio}×`,
  );
  const copiedAt = text.match(/^# Animation State at (\d+)ms/)?.[1];
  check(
    "…the header carries the page, the viewport size and the screen density",
    text.startsWith(
      `# Animation State at ${copiedAt}ms (frozen at 0.25×, no recording)\nPage: /motion-test · ${screen}\n`,
    ),
    text.split("\n").slice(0, 2).join(" | "),
  );
  check(
    "hover card (nothing running) prints only its element, components and comment",
    /\n### 1\. "lift it a bit more"\n- Element: div\.card[^\n]*\n- React components: <MotionTestPage> <HoverCards>\n\n/.test(
      text,
    ),
    text.slice(text.indexOf("### 1."), text.indexOf("### 2.")),
  );
  check(
    "the click picked a menu item, with its components, and the closing menu it rides in caught mid-fade",
    /### 2\. "feels heavy on the way out"[^\n]*\n- Element: button\.menu-item "Profile"[^\n]*\n- React components: <MotionTestPage> <AccountMenu>\n/.test(
      text,
    ) &&
      /opacity \(500ms cubic-bezier\(0\.7, 0, 0\.84, 0\) @ \d+%\) \(on ancestor div\.menu "Account menu"\)/.test(
        text,
      ),
  );
  check(
    "annotation marked frozen at 0.25×",
    /"feels heavy on the way out" — at \d+ms \(frozen at 0\.25×\)/.test(text),
  );
  check("clipboard write succeeded", combined.ok);
  const clip = await engine(() => navigator.clipboard.readText().catch(() => null));
  check("clipboard holds the copied text", clip === text);
  // Agentation's own copy (its plain C, toolbar open) gives ours too.
  const plainC = await copies(() => page.keyboard.press("KeyC"));
  check(
    "Agentation's own C copies ours, once",
    plainC.count === 1 && annotationsOf(plainC.text) === annotationsOf(text),
    `${plainC.count} copies: ${plainC.text.slice(0, 80)}`,
  );
  const viaButton = await copies(() =>
    inPanel("button[aria-label='Copy animation state']").click(),
  );
  await page.mouse.move(600, 300);
  check(
    "the bar's copy button copies the same, once",
    viaButton.count === 1 && annotationsOf(viaButton.text) === annotationsOf(text),
    `${viaButton.count} copies: ${annotationsOf(viaButton.text).slice(0, 120)}`,
  );
  // Our detail button is the one level control: it changes the whole copy, the
  // annotation blocks included, and Agentation's Output Detail row is gone.
  await page.keyboard.press("Shift+KeyD"); // moderate → detailed
  const detailedCopy = await copies(() => page.keyboard.press("Shift+KeyC"));
  for (let i = 0; i < 2; i++) await page.keyboard.press("Shift+KeyD"); // → granular → brief
  const briefCopy = await copies(() => page.keyboard.press("Shift+KeyC"));
  await page.keyboard.press("Shift+KeyD"); // back to moderate
  check(
    "the detail level changes the whole copy, annotation blocks included",
    /### 1\. "lift it a bit more" — no running animation \(live at 1×\)\n[^]*?- Transitions: transform 150ms ease-out, box-shadow 150ms ease-out/.test(
      detailedCopy.text,
    ) &&
      detailedCopy.text.includes("currentTime") &&
      /^- 1\. "lift it a bit more"/m.test(briefCopy.text) &&
      !briefCopy.text.includes("### 1.") &&
      (await state()).detail === "moderate",
    `${detailedCopy.text.length} / ${briefCopy.text.length} characters`,
  );
  await inPanel("button[aria-label='More']").click();
  await wait(200);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  await wait(600);
  const settingsRows = await engine(() => {
    const p = document
      .querySelector("agentation-toolbar")
      .shadowRoot.querySelector("[data-agentation-settings-panel]");
    const shown = (label) =>
      Array.from(p?.querySelectorAll('[class*="__settingsLabel_"]') ?? []).some(
        (l) => l.textContent.startsWith(label) && l.getBoundingClientRect().height > 0,
      );
    return { panel: !!p, outputDetail: shown("Output Detail"), react: shown("React Components") };
  });
  await page.keyboard.press("Escape");
  await wait(300);
  check(
    "Agentation's settings show no Output Detail row (React Components stays)",
    settingsRows.panel && !settingsRows.outputDetail && settingsRows.react,
    JSON.stringify(settingsRows),
  );

  // ---------------------------------------------------------------- Agentation UI animations left alone
  const agentationRates = await engine(() => {
    const root = document.querySelector("agentation-toolbar").shadowRoot;
    return root.getAnimations().map((a) => a.playbackRate);
  });
  check(
    "Agentation's own animations keep rate 1 at 0.25×",
    agentationRates.every((r) => r === 1),
    `${agentationRates.length} animations: ${JSON.stringify(agentationRates)}`,
  );

  // ---------------------------------------------------------------- all four levels
  const levels = await engine(async (key) => {
    const ann = JSON.parse(localStorage.getItem(key) ?? "[]").map((a) => ({
      id: a.id,
      comment: a.comment,
    }));
    const out = {};
    for (const d of ["brief", "moderate", "detailed", "granular"])
      out[d] = await window.__motionInspector.buildExport(ann, d);
    return out;
  }, ANNOTATIONS_KEY);
  check(
    "brief: one-line annotations + withheld note",
    /^- 1\. "lift it a bit more"/m.test(levels.brief) &&
      levels.brief.includes("> Withheld at brief detail"),
  );
  check(
    "moderate: annotation entries with value lines",
    /- opacity: [\d.]+ \[1 → 0\]/.test(levels.moderate),
  );
  check(
    "detailed: timing details",
    levels.detailed.includes("currentTime") && !levels.moderate.includes("currentTime"),
  );
  check(
    "granular: keyframes",
    levels.granular.includes("keyframes:") && !levels.detailed.includes("keyframes:"),
  );
  const sizes = Object.fromEntries(
    Object.entries(levels).map(([k, v]) => [k, Math.ceil(v.length / 4)]),
  );
  check(
    "levels grow brief < moderate < detailed < granular",
    sizes.brief < sizes.moderate &&
      sizes.moderate < sizes.detailed &&
      sizes.detailed < sizes.granular,
    JSON.stringify(sizes),
  );

  // ---------------------------------------------------------------- ⇧C with Agentation closed: ours alone
  await page.keyboard.press("Control+Shift+KeyF");
  await wait(300);
  await page.keyboard.press("Shift+KeyC");
  await wait(400);
  const alone = (await engine(() => window.__motionInspector.lastCopy))?.text ?? "";
  check(
    "⇧C with Agentation closed copies the same blocks",
    alone.startsWith("# Animation State") && alone.includes('### 2. "feels heavy on the way out"'),
  );
  await page.keyboard.press("Alt+KeyP");
  await setSpeed(1);

  // ---------------------------------------------------------------- panel drag snaps to a slot
  const grip = inPanel('button[aria-label="Freeze"]');
  const g = await grip.boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(1100, 60, { steps: 8 });
  check(
    "dragging the bar from a button shows the grabbing cursor",
    (await grip.evaluate((b) => getComputedStyle(b).cursor)) === "grabbing",
  );
  await page.mouse.up();
  await wait(400);
  const after = await panel.boundingBox();
  const slot = await engine(() => localStorage.getItem("motion-inspector:panel-slot"));
  check(
    "panel drag (from a button) snaps to top-center and remembers it",
    slot === "top-center" && Math.abs(after.x + after.width / 2 - 600) <= 2 && after.y < 40,
    `${slot} ${JSON.stringify(after)}`,
  );
  check("…and the drag didn't click the button", (await state()).frozen === false);
});
