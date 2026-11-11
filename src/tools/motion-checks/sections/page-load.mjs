import { page, engine, state, wait, sequenceOf, check, section } from "../harness.mjs";

// ================================================================ step 4: performance and page-load takes
section("page-load", async () => {
  await page.keyboard.press("Alt+KeyP");
  const livePerf = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  await page.keyboard.press("Alt+KeyP");
  check(
    "live frames get a Performance section (LoAF tier, live, display Hz)",
    /## Performance \(LoAF tier, live at 1×, display \d+Hz\)\n\n- (No long frames \(≥50ms\) observed in the last 3s|\d+ long frames?)/.test(
      livePerf,
    ),
    livePerf.match(/## Performance.*/)?.[0],
  );

  await Promise.all([page.waitForEvent("load"), page.keyboard.press("Shift+KeyL")]);
  await wait(50);
  const pl = await engine(() => ({
    mode: window.__motionInspector.getState().mode,
    early: window.__motionInspectorEarly?.records.length ?? 0,
  }));
  check(
    "⇧L reloads with recording already live (from document_start)",
    pl.mode === "recording" && pl.early > 0,
    JSON.stringify(pl),
  );
  await wait(1500);
  await page.keyboard.press("Shift+KeyR");
  await wait(150);
  const plState = (await state()).replay;
  const bootBar = () =>
    engine(() => {
      const b = document.querySelector("[data-boot-bar]");
      return b ? new DOMMatrix(getComputedStyle(b).transform).a : null;
    });
  await engine(() => window.__motionInspector.seek(0));
  const bar0 = await bootBar();
  await engine((t) => window.__motionInspector.seek(t), plState.duration);
  const barEnd = await bootBar();
  check(
    // 0 is its first painted frame; a take that started late, at boot, shows it full.
    "page-load take starts at first paint: the pre-JS boot bar is still filling at 0ms and gone at the end",
    bar0 !== null && bar0 >= 0 && bar0 < 0.9 && barEnd === null,
    `scaleX at 0ms ${bar0?.toFixed(2)}, at end ${barEnd}`,
  );
  await engine(() => window.__motionInspector.seek(150));
  const plExport = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const sectionsIn = (sequence) =>
    Array.from(
      sequence.matchAll(/^  - [-\d]+–\d+ms (\d+) × section\.section, (\d+ms apart|together): /gm),
      (m) => m[1],
    );
  check(
    "header marks the page-load take",
    /^# Animation State at 150ms into \d+ms recording \(page load, from first paint\)/.test(
      plExport,
    ),
    plExport.split("\n")[0],
  );
  check(
    "Performance section: Lapse layout with dropped frames and property costs",
    /## Performance \(LoAF tier, recorded at 1×, display \d+Hz\)\n\n- (No long frames|\d+ long frames?)[^\n]*\n- (No dropped-frame clusters detected|Dropped-frame clusters: [^\n]+)\n- Animated property costs: [^\n]*section\.section animates opacity \(composite\), transform \(composite\)/.test(
      plExport,
    ),
    plExport.match(/## Performance[\s\S]*?\n\n/)?.[0],
  );
  check(
    // The stylesheet staggers sections 1–4 by 40ms and starts 5–9 together, with the fifth.
    "the Sequence collapses the nine sections: 5 × section.section 40ms apart, then 4 together",
    sectionsIn(sequenceOf(plExport)).join(" + ") === "5 + 4",
    sequenceOf(plExport) || "no Sequence",
  );
  check(
    "brief withholds performance",
    (await engine(() => window.__motionInspector.buildExport([], "brief"))).includes(
      "keyframes, performance, sequence",
    ),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await wait(50);
  check(
    "leaving the timeline doesn't replay the page's intro",
    (await engine(() => Number(getComputedStyle(document.querySelector(".section")).opacity))) ===
      1,
  );
  await page.reload();
  await wait(600);
  check("a normal reload afterwards isn't a page-load take", (await state()).mode === "idle");
});
