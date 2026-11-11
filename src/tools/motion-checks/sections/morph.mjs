import { page, engine, wait, check, section } from "../harness.mjs";

// ================================================================ the bar's morph: clip-path, not width/height
section("morph", async () => {
  await engine(() => window.__motionInspector.startRecording());
  await wait(200);
  const morph = await page.evaluate(async () => {
    const c = document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".clip");
    window.__motionInspector.stopRecording();
    const frames = [];
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => window.__motionInspectorReal.requestAnimationFrame(r));
      frames.push({
        w: Math.round(c.getBoundingClientRect().width),
        clip: getComputedStyle(c).clipPath,
      });
    }
    await new Promise((r) => window.__motionInspectorReal.setTimeout(r, 400));
    const content = c.querySelector(".content").getBoundingClientRect();
    return {
      frames,
      end: {
        w: Math.round(c.getBoundingClientRect().width),
        clip: getComputedStyle(c).clipPath,
        content: Math.round(content.width),
      },
    };
  });
  const sameSize = morph.frames.every((f) => f.w === morph.frames[0].w);
  const insets = morph.frames.filter((f) => f.clip.startsWith("inset(")).length;
  check(
    "mode change morphs with clip-path at a fixed size, then settles to the content",
    sameSize && insets >= 4 && morph.end.clip === "none" && morph.end.w === morph.end.content,
    JSON.stringify({ insets, end: morph.end }),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await wait(400);
});
