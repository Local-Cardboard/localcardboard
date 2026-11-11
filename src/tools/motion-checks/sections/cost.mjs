import { page, engine, wait, liftCard, outlinedBy, check, section } from "../harness.mjs";

// ================================================================ what the inspector costs while it watches (#275)
section("cost", async () => {
  // Inspect with the pointer still on a resting card: a pick is made only when
  // something could have changed (before #275: one per frame, 120 in 2s).
  await liftCard.scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await engine(() => window.__motionInspector.toggleInspect());
  const box = await liftCard.boundingBox();
  await page.mouse.move(box.x + 8, box.y + box.height - 8); // the card's padding
  await wait(1200); // the hover lift comes to rest
  const picks = await engine(async () => {
    const mi = window.__motionInspector;
    const real = mi.pick;
    let n = 0;
    mi.pick = (...args) => (n++, real.apply(mi, args));
    await new Promise((resolve) => setTimeout(resolve, 2000));
    mi.pick = real;
    return n;
  });
  check(
    "Inspect with the pointer still on a resting card picks under 10 times in 2s",
    picks < 10,
    `${picks} picks`,
  );

  // The pick still follows what changes under a still pointer: a box that
  // slides by on a CSS animation, one a script moves with style writes, and one a
  // growing neighbour pushes.
  const spot = { x: box.x + 8, y: box.y + box.height - 8 };
  const sweeps = (mode) =>
    engine(
      ({ spot, mode }) =>
        new Promise((resolve) => {
          const el = document.createElement("div");
          el.dataset.pick = "sweeper";
          el.style.cssText = `position:fixed;left:${spot.x - 150}px;top:${spot.y - 40}px;width:80px;height:80px;background:#c33;z-index:5`;
          // The box that gets pushed: a column whose first item grows, above it.
          const holder = document.createElement("div");
          if (mode === "push") {
            holder.style.cssText = `position:fixed;left:${spot.x - 40}px;top:${spot.y - 200}px;z-index:5;pointer-events:none`;
            const spacer = document.createElement("div");
            spacer.style.cssText = "width:80px;height:0";
            el.style.cssText = "width:80px;height:80px;background:#c33";
            holder.append(spacer, el);
            spacer.animate([{ height: "0px" }, { height: "400px" }], {
              duration: 2000,
              easing: "linear",
              fill: "forwards",
            });
          } else holder.append(el);
          document.body.append(holder);
          const box = document.querySelector("[data-motion-inspector]").shadowRoot;
          // Outlined within a few frames of covering the pointer (not just by the next refresh).
          let covered = null;
          let seen = false;
          let frames = 0;
          const look = () => {
            const o = box.querySelector(".inspect-box")?.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            // The page's own rAF can move it a frame after ours: the outline may trail by one step.
            if (
              covered === null &&
              r.left <= spot.x &&
              r.right >= spot.x &&
              r.top <= spot.y &&
              r.bottom >= spot.y
            )
              covered = frames;
            if (
              covered !== null &&
              frames - covered <= 6 &&
              o &&
              Math.abs(o.left - r.left) < 12 &&
              Math.abs(o.width - 80) < 0.5
            )
              seen = true;
            if (++frames < 150) requestAnimationFrame(look);
            else {
              holder.remove();
              resolve(seen);
            }
          };
          if (mode === "push") void 0;
          else if (mode === "animation")
            el.animate([{ transform: "translateX(0)" }, { transform: "translateX(300px)" }], {
              duration: 1000,
              easing: "linear",
            });
          else {
            const t0 = performance.now();
            const step = () => {
              el.style.left = `${spot.x - 150 + Math.min(300, (performance.now() - t0) * 0.3)}px`;
              if (el.isConnected) requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          }
          requestAnimationFrame(look);
        }),
      { spot, mode },
    );
  check(
    "a box that slides under a still pointer on a CSS animation is outlined as it passes",
    await sweeps("animation"),
  );
  await wait(300);
  check(
    "a box a script moves with style writes under a still pointer is outlined as it passes",
    await sweeps("script"),
  );
  await wait(300);
  check(
    "a layout animation away from the pointer that pushes a box under it: the box is outlined",
    await sweeps("push"),
  );

  // A frozen page stepped a frame at a time: the animation's time moves with nothing
  // else changing, and the outline still follows it.
  await engine(() => window.__motionInspector.toggleFreeze());
  await wait(200);
  await engine(
    ({ spot }) => {
      const el = document.createElement("div");
      el.dataset.pick = "stepper";
      el.style.cssText = `position:fixed;left:${spot.x - 150}px;top:${spot.y - 40}px;width:80px;height:80px;background:#c33;z-index:5;pointer-events:none`;
      document.body.append(el);
      el.animate([{ transform: "translateX(0)" }, { transform: "translateX(300px)" }], {
        duration: 1000,
        easing: "linear",
      });
    },
    { spot },
  );
  // Outlined within a step or two of covering the pointer, not by the next refresh.
  let steppedOver = false;
  let coveredAt = null;
  for (let i = 0; i < 60 && !steppedOver && (coveredAt === null || i - coveredAt <= 1); i++) {
    await engine(() => window.__motionInspector.stepFrozen(16.7));
    await wait(80);
    const [outlined, covers] = await Promise.all([
      outlinedBy(".inspect-box"),
      engine(
        ({ spot }) => {
          const r = document.querySelector("[data-pick=stepper]").getBoundingClientRect();
          return r.left < spot.x - 10 && r.right > spot.x + 10;
        },
        { spot },
      ),
    ]);
    if (covers) coveredAt ??= i;
    if (coveredAt !== null && i - coveredAt <= 1) steppedOver = outlined === "stepper";
  }
  check(
    "stepping a frozen page a frame at a time, a box that slides under a still pointer is outlined",
    steppedOver,
  );
  await engine(() => document.querySelector("[data-pick=stepper]").remove());
  await engine(() => window.__motionInspector.toggleFreeze());
  await wait(300);
  await engine(() => window.__motionInspector.toggleInspect());
  await page.mouse.move(5, 5);

  // The registry lets go of animations on elements that left the page.
  await engine(() => {
    for (let i = 0; i < 200; i++) {
      const el = document.createElement("div");
      el.dataset.gone = "1";
      document.body.append(el);
      el.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 1000, iterations: Infinity });
    }
  });
  await wait(300);
  const heldGone = () =>
    engine(
      () =>
        [...window.__motionInspector.registry.seen.values()].filter(
          (e) => e.target.dataset.gone === "1",
        ).length,
    );
  const whileOnPage = await heldGone();
  await engine(() => document.querySelectorAll("[data-gone]").forEach((el) => el.remove()));
  let left = await heldGone();
  for (let i = 0; i < 16 && left > 0; i++) {
    await wait(500);
    left = await heldGone();
  }
  check(
    "200 endless animations on removed elements: within 8s the registry holds none of them",
    whileOnPage === 200 && left === 0,
    `${whileOnPage} while on the page, ${left} after`,
  );

  // A finished script animation played again is no longer listed as finished.
  const again = await engine(async () => {
    const mi = window.__motionInspector;
    const a = document
      .querySelector(".card")
      .animate([{ outlineColor: "transparent" }, { outlineColor: "transparent" }], {
        duration: 80,
      });
    await a.finished;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const listed = () => mi.registry.recentlyFinished(Infinity).some((e) => e.anim === a);
    const whenFinished = listed();
    a.play();
    const result = { whenFinished, state: a.playState, whenPlayedAgain: listed() };
    await a.finished;
    await new Promise((resolve) => setTimeout(resolve, 50));
    result.afterSecondFinish = listed();
    a.cancel();
    return result;
  });
  check(
    "a finished animation played again is not in recentlyFinished until it ends again",
    again.whenFinished &&
      again.state === "running" &&
      !again.whenPlayedAgain &&
      again.afterSecondFinish,
    JSON.stringify(again),
  );
});
