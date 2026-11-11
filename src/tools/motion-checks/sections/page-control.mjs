import { engine, wait, setSpeed, check, section } from "../harness.mjs";

// ================================================================ animations the page controls itself (#271)
section("page-control", async () => {
  await setSpeed(0.5);
  const r = await engine(async () => {
    // The rate the browser runs an animation at; the page reads its own value.
    const browserRate = (a) => {
      const o = Animation.prototype.__motionInspectorRate;
      return o ? o.get.call(a) : a.playbackRate;
    };
    const mi = window.__motionInspector;
    const el = document.createElement("div");
    document.body.append(el);
    const make = (duration) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration });
    // Animation ms per virtual ms over `ms` of virtual time (the page's own clock).
    const measure = async (a, ms) => {
      const p0 = performance.now();
      const t0 = a.currentTime;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return (a.currentTime - t0) / (performance.now() - p0);
    };
    const out = {};
    const long = make(1e6);
    await long.ready; // a new animation's clock starts at its first frame
    out.leftAlone = await measure(long, 300);
    long.playbackRate = 2;
    out.setReads = long.playbackRate;
    out.setSpeed = await measure(long, 300);
    long.updatePlaybackRate(3);
    await long.ready;
    out.updateReads = long.playbackRate;
    out.updateSpeed = await measure(long, 300);
    long.reverse();
    await long.ready;
    out.reverseReads = long.playbackRate;
    out.reverseSpeed = await measure(long, 300);
    long.cancel();
    const t0 = performance.now();
    const short = make(500);
    short.playbackRate = 2;
    await short.finished;
    out.finishMs = performance.now() - t0;
    const zero = make(1e6);
    zero.playbackRate = 0;
    out.zero = [zero.playbackRate, browserRate(zero)];
    let rejected = false;
    try {
      zero.playbackRate = NaN;
    } catch {
      rejected = true;
    }
    out.nanRejected = rejected && zero.playbackRate === 0;
    zero.cancel();
    mi.setSpeed(1);
    const one = make(1e6);
    one.playbackRate = 2;
    out.atOne = [one.playbackRate, browserRate(one)];
    mi.setSpeed(0.25);
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    out.afterSpeedChange = [one.playbackRate, browserRate(one)];
    one.cancel();
    mi.setSpeed(0.5);
    el.remove();
    return out;
  });
  const near = (x, want, tol = 0.05) => typeof x === "number" && Math.abs(x / want - 1) <= tol;
  check(
    "0.5×: an animation left alone runs at 1 animation ms per virtual ms",
    near(r.leftAlone, 1),
    JSON.stringify(r),
  );
  check(
    "0.5×: a page that sets playbackRate = 2 reads back 2",
    r.setReads === 2,
    JSON.stringify(r),
  );
  check(
    "0.5×: that animation advances 2 animation ms per virtual ms",
    near(r.setSpeed, 2),
    JSON.stringify(r),
  );
  check(
    "0.5×: updatePlaybackRate(3) reads back 3 and advances 3 per virtual ms",
    r.updateReads === 3 && near(r.updateSpeed, 3),
    JSON.stringify(r),
  );
  check(
    "0.5×: reverse() on it reads -3 and runs backwards at 3 per virtual ms",
    r.reverseReads === -3 && near(r.reverseSpeed, -3),
    JSON.stringify(r),
  );
  check(
    "0.5×: a 500ms animation at rate 2 finishes in about 250 virtual ms",
    r.finishMs > 225 && r.finishMs < 300,
    `${Math.round(r.finishMs)}ms`,
  );
  check(
    "a rate of 0 reads back 0 and is the browser's 0; NaN is still refused",
    r.zero[0] === 0 && r.zero[1] === 0 && r.nanRejected,
    JSON.stringify(r),
  );
  check(
    "the page's rate is its own at 1× and after the speed changes",
    r.atOne[0] === 2 &&
      r.atOne[1] === 2 &&
      r.afterSpeedChange[0] === 2 &&
      Math.abs(r.afterSpeedChange[1] - 0.5) < 1e-9,
    JSON.stringify(r),
  );
  await setSpeed(1);

  // An updatePlaybackRate the browser drops (cancel) leaves no stale base behind.
  await setSpeed(0.5);
  const dropped = await engine(async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const a = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1e6 });
    a.playbackRate = 2;
    a.updatePlaybackRate(3);
    a.cancel();
    a.play();
    await new Promise((resolve) => setTimeout(resolve, 100)); // a few sweeps
    const p0 = performance.now();
    const t0 = a.currentTime;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const out = { reads: a.playbackRate, speed: (a.currentTime - t0) / (performance.now() - p0) };
    a.cancel();
    el.remove();
    return out;
  });
  check(
    "0.5×: after an updatePlaybackRate that cancel() drops, the rate the page reads is the speed it gets",
    Math.abs(dropped.speed / dropped.reads - 1) <= 0.05,
    JSON.stringify(dropped),
  );
  await setSpeed(1);

  // An updatePlaybackRate still on its way when the speed changes lands at the new speed.
  await setSpeed(0.5);
  const pendingRate = await engine(async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const a = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1e6 });
    await a.ready;
    await new Promise((resolve) => setTimeout(resolve, 100)); // a sweep scales it: 0.5 in the browser
    a.updatePlaybackRate(2);
    window.__motionInspector.setSpeed(0.25); // 2 × 0.25 is the 0.5 the browser already runs at
    await a.ready;
    await new Promise((resolve) => setTimeout(resolve, 100)); // a few sweeps
    const p0 = performance.now();
    const t0 = a.currentTime;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const out = { reads: a.playbackRate, speed: (a.currentTime - t0) / (performance.now() - p0) };
    a.cancel();
    el.remove();
    return out;
  });
  check(
    "an updatePlaybackRate(2) pending across a speed change reads back 2 and advances 2 per virtual ms",
    pendingRate.reads === 2 && Math.abs(pendingRate.speed - 2) <= 0.1,
    JSON.stringify(pendingRate),
  );
  await setSpeed(1);

  // Unfreezing leaves an animation the page paused while frozen paused.
  await engine(() => {
    const mi = window.__motionInspector;
    const el = document.createElement("div");
    document.body.append(el);
    const make = () => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1e6 });
    const anims = {
      before: make(), // the page pauses it before the freeze
      pausedWhileFrozen: make(), // the page pauses it during the freeze
      left: make(), // the page leaves it alone
      playedWhileFrozen: make(), // the page paused it before the freeze, plays it during
    };
    anims.before.pause();
    anims.playedWhileFrozen.pause();
    window.__t271 = { el, anims };
    mi.freeze();
    anims.pausedWhileFrozen.pause();
    anims.playedWhileFrozen.play();
  });
  await wait(150); // sweeps run: the freeze holds the one the page played
  const state = () =>
    engine(() =>
      Object.fromEntries(
        Object.entries(window.__t271.anims).map(([k, a]) => [k, [a.playState, a.currentTime]]),
      ),
    );
  const frozenState = await state();
  check(
    "frozen: the animation the page plays is held with the others",
    Object.values(frozenState).every(([playState]) => playState === "paused"),
    JSON.stringify(frozenState),
  );
  await engine(() => window.__motionInspector.unfreeze());
  await wait(300);
  const p = await state();
  await engine(() => {
    for (const a of Object.values(window.__t271.anims)) a.cancel();
    window.__t271.el.remove();
    delete window.__t271;
  });
  check(
    "an animation paused before the freeze stays paused after it",
    p.before[0] === "paused",
    JSON.stringify(p),
  );
  check(
    "an animation the page pauses while frozen is still paused after unfreeze",
    p.pausedWhileFrozen[0] === "paused",
    JSON.stringify(p),
  );
  check(
    "an animation the freeze paused runs again after unfreeze",
    p.left[0] === "running" && p.left[1] > 200,
    JSON.stringify(p),
  );
  check(
    "an animation the page plays while frozen runs after unfreeze",
    p.playedWhileFrozen[0] === "running" && p.playedWhileFrozen[1] > 200,
    JSON.stringify(p),
  );
});
