// Check of the search prototype, reused each round, in Chromium and WebKit.
// Usage: npx tsx src/app/prototypes/search-dialog/check.mjs [outDir] [baseUrl] [browsers]
//   browsers: "chromium,webkit" (the default), or one of them.
// Needs the dev server (tmux lcb-dev). WebKit runs with PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1
// (set here) and can't load HTTPS images, so its Scryfall image requests are fetched through
// createHttpClient (webkit-images.ts) and handed back to it, each once per run.
//
// Mobile, 393×852 with touch: open search, type "light", count 15 suggestions, see the top hit's
// stock line, check no card name's descenders are clipped, type "asm" and see the longest one-word
// name wrap inside the screen, tap the top hit and reach its card page.
//
// Desktop at 1024×768, 1440×900 and 2560×1440 with a mouse: the bar is centred in the sticky
// header. Opened by ⌘K and by a click, it morphs into the palette: frozen and stepped through, the
// first frame (as mounted and at 0ms) has the surface, the content's clip and the field's fill on
// the bar's box (as drawn, mid-press after a click) and the icon and text on the bar's, every frame
// covers the bar with the ring showing (and the shadow, past 0ms), the clip matches the surface and
// the fill stays inside it, and the last frame is on the palette's resting box. Escape plays it
// back: the last closing frame is on the bar. The bar is hidden throughout and shown once the
// palette has gone. Frame strips of each, at every size. The field opens on the bar's centre line.
// Hovering a name splits it, on the 400ms curve: the split's animations are paused and
// stepped through (0–400ms), and at every step the column's (field and list) right edge and the
// card's visible left edge are one line: the card's real left edge is never right of the column's
// edge, each covers the same share of its own trip (the edge half the palette, the card 20% of
// its width), the column is what's hit just left of its edge and the
// card just right of it, and the field's box ends 8px inside the edge with rounded corners and
// nothing clipping it. Once split: the column ends at the palette's middle, the whole card (488:680)
// lies in the right half, its set line wraps and isn't cut. Hovering another name swaps the card
// with no animation. Leaving reverses it on the 300ms curve, the column covering the card as it
// slides back under. ArrowDown runs no animation; Enter reaches the card page while the palette
// only fades (the bar shown at once), and Back reopens it with the morph; the palette is larger at
// 2560 than at 1024. At 1440: frame strips of the split both ways, reduced motion (the palette
// fades over the bar, which stays; the split fades the card), the Play demo, and what each frame
// of the split spends on layout. Fails on any console error.

import { chromium, webkit } from "/home/lcb-claude/.local/lib/node_modules/playwright/index.mjs";
import { mkdirSync } from "node:fs";
import { fulfilFromScryfall } from "./webkit-images.ts";

process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS ??= "1";
const out = process.argv[2] || "/home/lcb-claude/share/search-dialog/locked";
const base = process.argv[3] || "http://127.0.0.1:3000/prototypes/search-dialog";
const which = (process.argv[4] || "chromium,webkit").split(",");
mkdirSync(out, { recursive: true });

const CURVE = "cubic-bezier(0.2, 0.8, 0, 1)";
const STEPS = [0, 25, 50, 75, 100, 150, 200, 300, 400];
const BACK_STEPS = [0, 25, 50, 100, 150, 200, 300];
const open = '[role="dialog"]:not([data-closing])';
const fail = (msg) => {
  throw new Error(msg);
};

// For every [data-name]: would the glyph ink of "gjpqy" fall below its box, where an ancestor's
// overflow (truncate, line-clamp) would cut it? Measured from the font's own metrics.
const descenderReport = () =>
  [...document.querySelectorAll("[data-name]")].map((el) => {
    const cs = getComputedStyle(el);
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const m = ctx.measureText("gjpqy");
    const lh = parseFloat(cs.lineHeight);
    const inkBottom =
      (lh - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 +
      m.fontBoundingBoxAscent +
      m.actualBoundingBoxDescent;
    let clipper = null;
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.overflowY !== "visible" && n.scrollHeight > n.clientHeight - 0) {
        const box = n.getBoundingClientRect();
        const line = el.getBoundingClientRect();
        if (line.bottom - lh + inkBottom > box.bottom + 0.5) clipper = n.tagName;
      }
      if (n.matches("li, [cmdk-item]")) break;
    }
    const own = getComputedStyle(el).overflow !== "visible" && inkBottom > lh + 0.5;
    // WebKit reports scrollHeight 1px over clientHeight even on a name with overflow visible.
    return {
      text: el.textContent,
      overflowClip: el.scrollHeight > el.clientHeight + 1,
      own,
      clipper,
    };
  });

// In the page: the running animations, as "property:duration:easing".
const runningAnimations = () =>
  document
    .getAnimations()
    .filter((a) => a.playState !== "finished" && a.effect?.getComputedTiming().duration > 0)
    .map((a) => {
      const kf = a.effect.getKeyframes?.() ?? [];
      const easing =
        [a.effect.getTiming().easing, ...kf.map((k) => k.easing)].find(
          (e) => e && e !== "linear",
        ) ?? "linear";
      return `${a.transitionProperty ?? a.animationName}:${a.effect.getComputedTiming().duration}:${easing}`;
    });

// In the page: once the palette gains or loses data-split, pause every animation at its start,
// before a frame is drawn, so the caller can step through them. Resolves when that happened.
const freezeOnSplitChange = (want) =>
  new Promise((resolve) => {
    const palette = document.querySelector("[data-palette]");
    const mo = new MutationObserver(() => {
      if (palette.hasAttribute("data-split") !== want) return;
      mo.disconnect();
      void getComputedStyle(palette.querySelector("[data-column]")).width; // starts the transitions
      window.__frozen = document.getAnimations().filter((a) => a.playState === "running");
      for (const a of window.__frozen) {
        a.pause();
        a.currentTime = 0;
      }
      resolve(window.__frozen.length);
    });
    mo.observe(palette, { attributes: true, attributeFilter: ["data-split"] });
  });

// In the page: put the frozen animations at `t` ms and measure where everything is.
const measureAt = (t) => {
  for (const a of window.__frozen) a.currentTime = t;
  const r = (el) => el.getBoundingClientRect().toJSON();
  const palette = document.querySelector("[data-palette]");
  const column = palette.querySelector("[data-column]");
  const panel = palette.querySelector("[data-card-panel]");
  const img = panel.querySelector("img");
  const field = column.querySelector('[data-slot="input-group"]');
  const pal = r(palette),
    col = r(column),
    pan = r(panel),
    im = img ? r(img) : null,
    fld = r(field);
  const y = im ? im.top + im.height / 2 : pan.top + pan.height / 2;
  const hit = (x) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest("[data-column]")
      ? "column"
      : el?.closest("[data-card-panel]")
        ? "card"
        : (el?.tagName ?? "nothing");
  };
  // What's hit across the column where the card lies under it, and just either side of its edge.
  const under = [];
  for (let x = Math.max(col.left, pan.left) + 2; x < col.right - 2; x += 24) under.push(hit(x));
  const clipped = [];
  for (let n = field; n && n !== palette; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (s.clipPath !== "none") clipped.push(`${n.tagName} clip-path ${s.clipPath}`);
    if (
      n !== field &&
      s.overflowX !== "visible" &&
      n.getBoundingClientRect().right < fld.right - 0.5
    )
      clipped.push(`${n.tagName} overflow`);
  }
  const fs = getComputedStyle(field);
  return {
    t,
    pal,
    col,
    pan,
    im,
    fld,
    left: hit(col.right - 1.5),
    right: pan.right > col.right + 1.5 ? hit(col.right + 1.5) : "n/a",
    under,
    radius: [parseFloat(fs.borderTopRightRadius), parseFloat(fs.borderBottomRightRadius)],
    clipped,
  };
};

// One frame's checks; returns its problems.
const frameProblems = (f) => {
  const p = [];
  const half = f.pal.width / 2;
  // The card slides 20% of its own width (half the palette) while the column edge crosses half
  // the palette, both on one curve: each part's share of its own trip matches in every frame.
  const cardTrip = half * 0.2;
  const colTravel = (f.pal.right - f.col.right) / half; // 0 unsplit, 1 split
  const cardTravel = (f.pan.left - (f.pal.left + half - cardTrip)) / cardTrip; // 0 tucked, 1 out
  if (Math.abs(colTravel - cardTravel) * cardTrip > 1)
    p.push(
      `out of step: column edge ${(colTravel * 100).toFixed(0)}% of its way, card ${(cardTravel * 100).toFixed(0)}% of its way`,
    );
  if (f.pan.left > f.col.right + 1)
    p.push(
      `gap: card's left edge ${f.pan.left.toFixed(1)} right of the column's ${f.col.right.toFixed(1)}`,
    );
  if (f.left !== "column") p.push(`just left of the edge is ${f.left}, not the column`);
  if (f.right !== "n/a" && f.right !== "card")
    p.push(`just right of the edge is ${f.right}, not the card`);
  if (f.under.some((h) => h !== "column")) p.push(`card over the column: ${f.under.join(",")}`);
  if (Math.abs(f.fld.right - (f.col.right - 8)) > 1)
    p.push(`field ends at ${f.fld.right.toFixed(1)}, column at ${f.col.right.toFixed(1)}`);
  if (f.radius.some((x) => !(x > 0))) p.push(`field's right corners not rounded: ${f.radius}`);
  if (f.clipped.length) p.push(`field clipped: ${f.clipped}`);
  return p;
};

// ── The morph ──

// In the page: where the morph's parts are now. The clip is the popup's clip-path inset() turned
// back into a box; the text is where the input's first glyph starts once its transform applies.
const morphState = () => {
  const box = (el) => el.getBoundingClientRect().toJSON();
  const bar = document.querySelector('[data-demo="bar"]');
  const palette = document.querySelector("[data-palette]");
  const frame = document.querySelector("[data-palette-frame]");
  const surface = document.querySelector("[data-palette-surface]");
  const field = palette.querySelector('[data-slot="input-group"]');
  const input = field.querySelector("input");
  const pal = box(palette);
  const clipPath = getComputedStyle(palette).clipPath;
  let clip = pal;
  const m = /^inset\(([^)]*?)(?: round [^)]*)?\)$/.exec(clipPath);
  if (m) {
    const v = m[1].trim().split(/\s+/).map(parseFloat);
    const [t, r = t, b = t, l = r] = v;
    clip = { left: pal.left + l, top: pal.top + t, right: pal.right - r, bottom: pal.bottom - b };
  }
  const inputBox = box(input);
  const scale = inputBox.height / input.offsetHeight;
  const is = getComputedStyle(input);
  const label = box(bar.querySelector("[data-bar-label]"));
  const ring = getComputedStyle(surface).boxShadow;
  return {
    bar: box(bar),
    barOpacity: getComputedStyle(bar).opacity,
    frame: box(frame),
    palette: pal,
    surface: box(surface),
    clip,
    fill: box(field.querySelector("[data-field-fill]")),
    field: box(field),
    icon: box(field.querySelector("svg")),
    barIcon: box(bar.querySelector("svg")),
    text: {
      left: inputBox.left + parseFloat(is.paddingLeft) * scale,
      mid: inputBox.top + inputBox.height / 2,
      size: parseFloat(is.fontSize) * scale,
    },
    label: {
      left: label.left,
      mid: label.top + label.height / 2,
      size: parseFloat(getComputedStyle(bar.querySelector("[data-bar-label]")).fontSize),
    },
    // Each shadow in the list, as [colour is see-through, blur and spread are all zero].
    shadows: ring
      .split(/,(?![^(]*\))/)
      .map((s) => [
        /rgba\(0, 0, 0, 0\)|\/ 0\)|transparent/.test(s),
        /(^|\s)0px 0px 0px 0px$/.test(s.trim()),
      ]),
  };
};

// In the page: once the palette mounts, record the morph's first frame as mounted (Base UI's
// starting style), and when the starting style goes, pause every animation at its start. Or, with
// `closing`, pause them when the closing (ending) style arrives. Resolves with what it recorded.
const armMorph = ({ closing }) =>
  new Promise((resolve) => {
    const state = window.__morphState;
    const pauseAll = () => {
      window.__frozen = document.getAnimations().filter((a) => a.playState === "running");
      for (const a of window.__frozen) {
        a.pause();
        a.currentTime = 0;
      }
      const layer = (el) =>
        el.matches("[data-palette]")
          ? "palette "
          : el.matches("[data-palette-surface]")
            ? "surface "
            : el.matches('[data-slot="dialog-overlay"]')
              ? "overlay "
              : "";
      return window.__frozen.map(
        (a) =>
          `${layer(a.effect.target)}${a.transitionProperty ?? a.animationName}:${a.effect.getComputedTiming().duration}`,
      );
    };
    const watch = (palette, mounted) =>
      new MutationObserver((_, mo) => {
        if (palette.hasAttribute(closing ? "data-ending-style" : "data-starting-style") !== closing)
          return;
        mo.disconnect();
        void getComputedStyle(palette).clipPath;
        const running = pauseAll();
        resolve({ mounted, first: state(), running });
      }).observe(palette, {
        attributes: true,
        attributeFilter: [closing ? "data-ending-style" : "data-starting-style"],
      });
    const palette = document.querySelector("[data-palette]");
    if (closing) return watch(palette, null);
    new MutationObserver((_, mo) => {
      const el = document.querySelector("[data-palette]");
      if (!el) return;
      mo.disconnect();
      watch(el, state());
    }).observe(document.body, { childList: true, subtree: true });
  });

// One box on another, to within 1px on every side.
const near = (a, b, tol = 1) =>
  ["left", "top", "right", "bottom"].every((k) => Math.abs(a[k] - b[k]) <= tol);
const fmt = (r) =>
  `${r.left.toFixed(1)},${r.top.toFixed(1)} ${(r.right - r.left).toFixed(1)}×${(r.bottom - r.top).toFixed(1)}`;

// Problems with one frame of the morph, wherever it is: the surface covers the bar, the content is
// clipped to the surface's box, the fill stays inside it, and the ring shows. The shadow grows from
// the bar's none, so it must show once the surface is half again the bar's height.
const morphFrameProblems = (s, bar) => {
  const p = [];
  const inside = (a, b) =>
    a.left >= b.left - 0.5 &&
    a.top >= b.top - 0.5 &&
    a.right <= b.right + 0.5 &&
    a.bottom <= b.bottom + 0.5;
  if (!inside(bar, s.surface))
    p.push(`surface ${fmt(s.surface)} doesn't cover the bar ${fmt(bar)}`);
  if (!near(s.clip, s.surface, 0.5))
    p.push(`clip ${fmt(s.clip)} off the surface ${fmt(s.surface)}`);
  if (!inside(s.fill, s.surface)) p.push(`fill ${fmt(s.fill)} outside the surface`);
  if (s.shadows[0][0]) p.push("no ring");
  const lifted = s.surface.bottom - s.surface.top > 1.5 * (bar.bottom - bar.top);
  if (lifted && s.shadows.slice(1).every(([clear, flat]) => clear || flat)) p.push("no shadow");
  if (s.barOpacity !== "0") p.push(`bar shows (opacity ${s.barOpacity}) under the morph`);
  return p;
};

// A strip of the morph: the header and the palette, one crop per step, labelled.
async function saveMorphStrip(page, shots, times, path, title) {
  const strip = await page.context().browser().newPage();
  const cells = shots
    .map(
      (b, i) =>
        `<figure><img src="data:image/png;base64,${b.toString("base64")}"><figcaption>${times[i]}ms</figcaption></figure>`,
    )
    .join("");
  await strip.setContent(
    `<style>body{margin:0;font:13px system-ui;background:#ddd;width:max-content}h1{font-size:14px;margin:10px 12px}main{display:grid;grid-template-columns:repeat(3,auto);gap:10px;padding:0 12px 12px}figure{margin:0}img{display:block;max-width:640px}figcaption{padding-top:3px}</style><h1>${title}</h1><main>${cells}</main>`,
  );
  await strip.setViewportSize(
    await strip.evaluate(() => ({
      width: document.body.scrollWidth,
      height: document.body.scrollHeight,
    })),
  );
  await strip.screenshot({ path, fullPage: true });
  await strip.close();
}

const OPEN_STEPS = [0, 25, 50, 100, 150, 200, 300, 400];
const CLOSE_STEPS = [0, 25, 50, 100, 150, 200, 300];

// The morph at one window size, opened by `how` ("key" or "click") and closed with Escape: the
// first frame of each direction on the bar and the last on the other end, every frame in between
// covering the bar with its ring, the bar hidden throughout and back once the menu has gone.
async function checkMorph(d, tag, how, strips) {
  await d.evaluate(`window.__morphState = ${morphState}`);
  const opened = d.evaluate(armMorph, { closing: false });
  if (how === "key") await d.keyboard.press("ControlOrMeta+k");
  else await d.locator('[data-demo="bar"]').click();
  const { mounted, first, running } = await opened;
  const bar = mounted.bar;
  const want = ["palette clip-path", "surface top", "surface box-shadow", "transform"];
  if (!want.every((w) => running.some((r) => r.startsWith(`${w}:400`))))
    fail(`${tag} ${how}: open runs ${running.join(",")}`);
  for (const [name, s] of [
    ["as mounted", mounted],
    ["at 0ms", first],
  ]) {
    if (!near(s.surface, bar))
      fail(`${tag} ${how}: surface ${name} ${fmt(s.surface)}, bar ${fmt(bar)}`);
    if (!near(s.fill, bar)) fail(`${tag} ${how}: field ${name} ${fmt(s.fill)}, bar ${fmt(bar)}`);
    if (!near(s.clip, bar)) fail(`${tag} ${how}: clip ${name} ${fmt(s.clip)}, bar ${fmt(bar)}`);
    if (!near(s.icon, s.barIcon))
      fail(`${tag} ${how}: icon ${name} ${fmt(s.icon)}, bar's ${fmt(s.barIcon)}`);
    if (
      Math.abs(s.text.left - s.label.left) > 1 ||
      Math.abs(s.text.mid - s.label.mid) > 1 ||
      Math.abs(s.text.size - s.label.size) > 0.1
    )
      fail(
        `${tag} ${how}: text ${name} ${JSON.stringify(s.text)}, label ${JSON.stringify(s.label)}`,
      );
    if (s.barOpacity !== "0") fail(`${tag} ${how}: bar shows ${name}`);
  }
  const clip = (s) => {
    const r = s.frame;
    return {
      x: Math.max(0, r.left - 24),
      y: 0,
      width: r.right - r.left + 48,
      height: r.bottom + 32,
    };
  };
  const shots = [];
  for (const t of OPEN_STEPS) {
    const s = await d.evaluate((t) => {
      for (const a of window.__frozen) a.currentTime = t;
      return window.__morphState();
    }, t);
    const problems = morphFrameProblems(s, bar);
    if (problems.length) fail(`${tag} ${how}: open at ${t}ms: ${problems.join("; ")}`);
    if (strips) shots.push(await d.screenshot({ clip: clip(s) }));
  }
  await d.evaluate(() => window.__frozen.forEach((a) => a.finish()));
  await d.waitForTimeout(50);
  const open = await d.evaluate(() => window.__morphState());
  if (
    !near(open.surface, open.frame) ||
    !near(open.surface, open.palette) ||
    !near(open.clip, open.palette)
  )
    fail(
      `${tag} ${how}: at rest the surface is ${fmt(open.surface)}, the palette ${fmt(open.palette)}, its clip ${fmt(open.clip)}`,
    );
  if (!near(open.fill, open.field))
    fail(`${tag} ${how}: at rest the fill is ${fmt(open.fill)}, the field ${fmt(open.field)}`);
  if (open.barOpacity !== "0") fail(`${tag} ${how}: bar shows while the menu is open`);
  if (strips)
    await saveMorphStrip(
      d,
      shots,
      OPEN_STEPS,
      `${strips}-open-${how}.png`,
      `${tag} · open by ${how === "key" ? "⌘K / Ctrl+K" : "click"}, 400ms ${CURVE}`,
    );

  // Close with Escape, back into the bar.
  const closing = d.evaluate(armMorph, { closing: true });
  await d.keyboard.press("Escape");
  const close = await closing;
  if (!close.running.some((r) => r === "palette clip-path:300"))
    fail(`${tag} ${how}: close runs ${close.running.join(",")}`);
  const closeShots = [];
  let last;
  for (const t of CLOSE_STEPS) {
    last = await d.evaluate((t) => {
      for (const a of window.__frozen) a.currentTime = t;
      return window.__morphState();
    }, t);
    const problems = morphFrameProblems(last, last.bar);
    if (problems.length) fail(`${tag} ${how}: close at ${t}ms: ${problems.join("; ")}`);
    if (strips) closeShots.push(await d.screenshot({ clip: clip(open) }));
  }
  if (!near(last.surface, last.bar) || !near(last.fill, last.bar) || !near(last.clip, last.bar))
    fail(
      `${tag} ${how}: close ends with the surface at ${fmt(last.surface)}, the fill at ${fmt(last.fill)}, the bar at ${fmt(last.bar)}`,
    );
  if (strips)
    await saveMorphStrip(
      d,
      closeShots,
      CLOSE_STEPS,
      `${strips}-close-${how}.png`,
      `${tag} · close (Escape) after opening by ${how}, 300ms ${CURVE}`,
    );
  await d.evaluate(() => window.__frozen.forEach((a) => a.finish()));
  await d.locator("[data-palette]").waitFor({ state: "detached", timeout: 2000 });
  const after = await d.locator('[data-demo="bar"]').evaluate((el) => getComputedStyle(el).opacity);
  if (after !== "1") fail(`${tag} ${how}: bar opacity ${after} after the menu closed`);
  return `${tag} morph by ${how}: first frame on the bar (${fmt(bar)}) as mounted and at 0ms, rest on the palette (${fmt(open.palette)}), closing frame at 300ms on the bar; checked at ${OPEN_STEPS.join("/")}ms and ${CLOSE_STEPS.join("/")}ms; bar hidden throughout, shown after`;
}

// A strip of palette crops, one per step, labelled, saved as one PNG.
async function saveStrip(page, frames, shots, path, title) {
  const strip = await page.context().newPage();
  const cells = shots
    .map(
      (b, i) =>
        `<figure><img src="data:image/png;base64,${b.toString("base64")}"><figcaption>${frames[i].t}ms</figcaption></figure>`,
    )
    .join("");
  await strip.setContent(
    `<style>body{margin:0;font:13px system-ui;background:#ddd;width:max-content}h1{font-size:14px;margin:10px 12px}main{display:grid;grid-template-columns:repeat(3,auto);gap:10px;padding:0 12px 12px}figure{margin:0}img{display:block;width:${Math.round(frames[0].pal.width + 16)}px}figcaption{padding-top:3px}</style><h1>${title}</h1><main>${cells}</main>`,
  );
  await strip.setViewportSize(
    await strip.evaluate(() => ({
      width: document.body.scrollWidth,
      height: document.body.scrollHeight,
    })),
  );
  await strip.screenshot({ path, fullPage: true });
  await strip.close();
}

async function runBrowser(name) {
  const type = name === "webkit" ? webkit : chromium;
  const browser = await type.launch();
  const errors = [];
  const tagOf = (s) => `${name} ${s}`;
  const newPage = async (opts) => {
    const context = await browser.newContext(opts);
    if (name === "webkit") await context.route("https://cards.scryfall.io/**", fulfilFromScryfall);
    const page = await context.newPage();
    // WebKit logs the phone viewport's interactive-widget key (for Chrome on Android, page.tsx)
    // as an error; it is a note about the meta tag, not a failure in the page.
    page.on(
      "console",
      (m) =>
        m.type() === "error" &&
        !/^Viewport argument key "interactive-widget" not recognized/.test(m.text()) &&
        errors.push(`${name}: ${m.text()}`),
    );
    page.on("pageerror", (e) => errors.push(`${name}: ${e}`));
    return page;
  };
  const report = [];

  try {
    // ── Mobile ──
    const m = await newPage({
      viewport: { width: 393, height: 852 },
      deviceScaleFactor: 3,
      hasTouch: true,
      isMobile: true,
    });
    await m.goto(base, { waitUntil: "networkidle" });
    await m.locator('[data-demo="bar"]').tap();
    const field = m.locator(`${open} input[type="search"]`);
    await field.waitFor();
    await field.pressSequentially("light");
    await m.waitForTimeout(700);
    const rows = await m.locator(`${open} [data-suggestion]`).count();
    if (rows !== 15) fail(tagOf(`mobile: ${rows} suggestions, expected 15`));
    const stock = await m.locator(`${open} [data-suggestion="0"] [data-stock]`).innerText();
    if (!/^(In stock at \d shops? near you|Not in stock nearby)$/.test(stock.trim()))
      fail(tagOf(`mobile: stock line "${stock}"`));
    const names = await m.evaluate(descenderReport);
    const clipped = names.filter((n) => n.overflowClip || n.own || n.clipper);
    if (clipped.length) fail(tagOf(`mobile: descenders clipped: ${JSON.stringify(clipped)}`));
    if (name === "chromium") await m.screenshot({ path: `${out}/mobile-feature.png` });
    // The longest one-word name wraps inside the word and stays on screen.
    await field.fill("");
    await field.pressSequentially("asm");
    await m.waitForTimeout(500);
    const long = await m.evaluate((sel) => {
      const n = document.querySelector(`${sel} [data-suggestion="0"] [data-name]`);
      const box = n.getBoundingClientRect();
      const lines = Math.round(box.height / parseFloat(getComputedStyle(n).lineHeight));
      return {
        text: n.textContent,
        overflow: n.scrollWidth - n.clientWidth,
        right: box.right,
        lines,
      };
    }, open);
    if (long.text !== "Asmoranomardicadaistinaculdacar")
      fail(tagOf(`mobile: "asm" top hit is ${long.text}`));
    if (long.overflow > 0 || long.right > 393)
      fail(tagOf(`mobile: long name overflows by ${long.overflow}px, ends at ${long.right}px`));
    await field.fill("");
    await field.pressSequentially("light");
    await m.waitForTimeout(500);
    const topName = (
      await m.locator(`${open} [data-suggestion="0"]`).getAttribute("aria-label")
    )?.split(",")[0];
    await m.locator(`${open} [data-suggestion="0"]`).tap();
    const title = m.locator('[role="dialog"][aria-label="Card page"]:not([data-closing]) h1');
    await title.waitFor({ timeout: 3000 });
    if ((await title.innerText()) !== topName)
      fail(tagOf("mobile: card page shows the wrong card"));
    report.push(
      `${name} mobile: 15 suggestions, stock line "${stock}", ${names.length} names unclipped, ${long.text} wraps to ${long.lines} lines on screen, card page ok`,
    );
    await m.context().close();

    // ── Desktop, at three window sizes ──
    const widths = {};
    for (const [w, h] of [
      [1024, 768],
      [1440, 900],
      [2560, 1440],
    ]) {
      const tag = tagOf(`desktop ${w}×${h}`);
      const d = await newPage({ viewport: { width: w, height: h } });
      await d.goto(base, { waitUntil: "networkidle" });
      await d.locator('[data-demo="bar"]').waitFor();
      // The bar sits in the sticky header, centred on the page, with the palette's field opening
      // on its centre line.
      const head = await d.evaluate(() => {
        const r = (el) => el.getBoundingClientRect();
        const bar = r(document.querySelector('[data-demo="bar"]'));
        const header = document.querySelector("header");
        return {
          bar: {
            x: bar.left + bar.width / 2,
            y: bar.top + bar.height / 2,
            w: bar.width,
            h: bar.height,
          },
          header: r(header).height,
          sticky: getComputedStyle(header).position,
        };
      });
      if (Math.abs(head.bar.x - w / 2) > 0.5 || head.sticky !== "sticky")
        fail(`${tag}: bar centred at ${head.bar.x} (page ${w / 2}), header ${head.sticky}`);
      for (const how of ["key", "click"])
        report.push(
          await checkMorph(d, tag, how, `${out}/morph-${w}${name === "webkit" ? "-webkit" : ""}`),
        );
      await d.keyboard.press("ControlOrMeta+k");
      const input = d.locator("[data-palette] input");
      await input.waitFor({ timeout: 2000 });
      await d.waitForTimeout(500);
      const fieldMid = await d
        .locator('[data-palette] [data-slot="input-group"]')
        .evaluate((el) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2);
      if (Math.abs(fieldMid - head.bar.y) > 0.5)
        fail(`${tag}: the field's centre line ${fieldMid}, the bar's ${head.bar.y}`);
      report.push(
        `${tag}: bar ${head.bar.w}×${head.bar.h} centred in a ${head.header}px sticky header; the field opens on its centre line (${fieldMid.toFixed(1)})`,
      );
      await input.pressSequentially("light");
      await d.waitForTimeout(700);
      const centre = async (when) => {
        const p = await d.locator("[data-palette]").boundingBox();
        if (Math.abs(p.x + p.width / 2 - w / 2) > 1)
          fail(`${tag}: palette centre ${p.x + p.width / 2} ≠ ${w / 2} ${when}`);
        return p;
      };
      const pal = await centre("without a card");
      widths[w] = pal.width;
      const mid = pal.x + pal.width / 2;
      if (await d.locator("[data-palette][data-split]").count())
        fail(`${tag}: split before anything is highlighted`);

      // The split, frozen and stepped through. Item 1 is Light Up the Stage, whose set name is long.
      const frozen = d.evaluate(freezeOnSplitChange, true);
      await d.locator('[data-palette-item="1"]').hover({ position: { x: 40, y: 10 } });
      const count = await frozen;
      const running = await d.evaluate(runningAnimations);
      const props = running
        .map((r) => r.split(":")[0])
        .sort()
        .join(",");
      if (props !== "transform,width")
        fail(
          `${tag}: split animates ${props}, expected the card's transform and the column's width`,
        );
      const off = running.filter((r) => !r.endsWith(`:400:${CURVE}`));
      if (off.length) fail(`${tag}: split animations off the 400ms curve: ${off}`);
      await d.locator("[data-card-panel] img").evaluate((img) => img.decode().catch(() => {}));
      const frames = [];
      const shots = [];
      for (const t of STEPS) {
        const f = await d.evaluate(measureAt, t);
        const problems = frameProblems(f);
        if (problems.length) fail(`${tag}: split at ${t}ms: ${problems.join("; ")}`);
        frames.push(f);
        if (w === 1440)
          shots.push(
            await d.screenshot({
              clip: { x: pal.x - 8, y: pal.y - 8, width: pal.width + 16, height: pal.height + 16 },
            }),
          );
      }
      if (frames[0].pan.right > frames[0].col.right)
        fail(`${tag}: card not hidden under the column at 0ms`);
      const firstShown = frames.find((f) => f.pan.right - 12 > f.col.right);
      if (w === 1440)
        await saveStrip(
          d,
          frames,
          shots,
          `${out}/reveal-frames-1440${name === "webkit" ? "-webkit" : ""}.png`,
          `${name} 1440×900 · split, 400ms ${CURVE}, column width + card translateX`,
        );
      await d.evaluate(() => window.__frozen.forEach((a) => a.finish()));
      await d.waitForTimeout(50);

      // Split, at rest.
      const pal2 = await centre("with a card");
      if (Math.abs(pal2.width - pal.width) > 0.5)
        fail(`${tag}: palette width ${pal.width} → ${pal2.width}`);
      const colRight = await d
        .locator("[data-column]")
        .evaluate((el) => el.getBoundingClientRect().right);
      if (Math.abs(colRight - mid) > 12) fail(`${tag}: column ends at ${colRight}, middle ${mid}`);
      const itemRight = Math.max(
        ...(await d
          .locator("[data-palette] [cmdk-item]")
          .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right))),
      );
      if (itemRight > mid) fail(`${tag}: rows end at ${itemRight}, past the middle ${mid}`);
      const img = await d.locator("[data-card-panel] img").boundingBox();
      if (
        img.x < mid - 0.5 ||
        img.x + img.width > pal.x + pal.width + 0.5 ||
        img.y < pal.y ||
        img.y + img.height > pal.y + pal.height
      )
        fail(
          `${tag}: card ${JSON.stringify(img)} not within the right half of ${JSON.stringify(pal)}`,
        );
      if (Math.abs(img.width / img.height - 488 / 680) > 0.01)
        fail(`${tag}: card ratio ${img.width / img.height}`);
      if (
        !(await d
          .locator("[data-card-panel] img")
          .evaluate((el) => el.complete && el.naturalWidth > 0))
      )
        fail(`${tag}: card image did not load`);
      const set = await d.locator("[data-set-line]").evaluate((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const panel = el.closest("[data-card-panel]").getBoundingClientRect();
        return {
          text: el.textContent,
          cut:
            el.scrollWidth > el.clientWidth + 0.5 ||
            cs.textOverflow === "ellipsis" ||
            cs.whiteSpace === "nowrap",
          lines: Math.round(r.height / parseFloat(cs.lineHeight)),
          inside:
            r.bottom <= panel.bottom + 0.5 &&
            r.left >= panel.left - 0.5 &&
            r.right <= panel.right + 0.5,
        };
      });
      if (set.text !== "Duskmourn: House of Horror Commander · DSC")
        fail(`${tag}: set line "${set.text}"`);
      if (set.cut || !set.inside)
        fail(`${tag}: set line cut or outside the panel: ${JSON.stringify(set)}`);
      const dnames = await d.evaluate(descenderReport);
      const dclipped = dnames.filter((n) => n.own || n.clipper);
      if (dclipped.length) fail(`${tag}: descenders clipped: ${JSON.stringify(dclipped)}`);
      if (w === 1440)
        await d.screenshot({ path: `${out}/split-1440${name === "webkit" ? "-webkit" : ""}.png` });
      if (name === "chromium") await d.screenshot({ path: `${out}/desktop-${w}.png` });

      // Another name: the card swaps, nothing animates.
      const src1 = await d.locator("[data-card-panel] img").getAttribute("src");
      await d.locator('[data-palette-item="4"]').hover({ position: { x: 40, y: 10 } });
      await d.waitForTimeout(30);
      const swapAnims = await d.evaluate(runningAnimations);
      if (swapAnims.length) fail(`${tag}: moving to another name ran ${swapAnims}`);
      if ((await d.locator("[data-card-panel] img").getAttribute("src")) === src1)
        fail(`${tag}: card did not swap`);

      // Leaving: the exact reverse, on the 300ms curve.
      const frozenBack = d.evaluate(freezeOnSplitChange, false);
      await d.mouse.move(5, 5);
      await frozenBack;
      const back = await d.evaluate(runningAnimations);
      const backProps = back
        .map((r) => r.split(":")[0])
        .sort()
        .join(",");
      if (backProps !== "transform,width" || back.some((r) => !r.endsWith(`:300:${CURVE}`)))
        fail(`${tag}: leave runs ${back}`);
      const backFrames = [];
      const backShots = [];
      for (const t of BACK_STEPS) {
        const f = await d.evaluate(measureAt, t);
        const problems = frameProblems(f);
        if (problems.length) fail(`${tag}: leave at ${t}ms: ${problems.join("; ")}`);
        backFrames.push(f);
        if (w === 1440)
          backShots.push(
            await d.screenshot({
              clip: { x: pal.x - 8, y: pal.y - 8, width: pal.width + 16, height: pal.height + 16 },
            }),
          );
      }
      if (w === 1440)
        await saveStrip(
          d,
          backFrames,
          backShots,
          `${out}/leave-frames-1440${name === "webkit" ? "-webkit" : ""}.png`,
          `${name} 1440×900 · leave, 300ms ${CURVE}`,
        );
      await d.evaluate(() => window.__frozen.forEach((a) => a.finish()));
      await d.waitForTimeout(50);
      const rest = await d.evaluate(() => ({
        col: document.querySelector("[data-column]").getBoundingClientRect().toJSON(),
        pan: document.querySelector("[data-card-panel]").getBoundingClientRect().toJSON(),
      }));
      if (Math.abs(rest.col.width - pal.width) > 0.5 || rest.pan.right > rest.col.right)
        fail(
          `${tag}: after leaving, column ${rest.col.width} of ${pal.width}, card right ${rest.pan.right}`,
        );

      // Layout cost per frame of a live split: each frame, force layout in requestAnimationFrame,
      // where the animations have just been ticked, and time it.
      const live = await d.evaluate(
        () =>
          new Promise((resolve) => {
            const palette = document.querySelector("[data-palette]");
            const column = palette.querySelector("[data-column]");
            const times = [];
            let start = 0;
            const loaf = [];
            let po;
            if (PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) {
              po = new PerformanceObserver((l) =>
                loaf.push(...l.getEntries().map((e) => Math.round(e.duration))),
              );
              po.observe({ type: "long-animation-frame" });
            }
            const frame = (now) => {
              const t0 = performance.now();
              void column.offsetWidth;
              times.push(performance.now() - t0);
              if (now - start < 420) requestAnimationFrame(frame);
              else {
                po?.disconnect();
                resolve({ times, loaf: po ? loaf : null });
              }
            };
            new MutationObserver((_, mo) => {
              mo.disconnect();
              start = performance.now();
              requestAnimationFrame(frame);
            }).observe(palette, { attributes: true, attributeFilter: ["data-split"] });
            document
              .querySelector('[data-palette-item="2"]')
              .dispatchEvent(
                new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }),
              );
          }),
      );
      const sorted = [...live.times].sort((a, b) => a - b);
      const med = sorted[Math.floor(sorted.length / 2)];
      const max = sorted.at(-1);
      report.push(
        `${tag}: centred ${Math.round(pal.width)}px both ways; split ${count} animations frozen and checked at ${STEPS.join("/")}ms (card first shows at ${firstShown?.t}ms), leave at ${BACK_STEPS.join("/")}ms; column ends at middle ${colRight - mid >= 0 ? "+" : ""}${(colRight - mid).toFixed(1)}px; card ${Math.round(img.width)}×${Math.round(img.height)} in the right half; set line ${set.lines} lines, uncut; swap still; forced layout per frame: median ${med.toFixed(2)}ms, max ${max.toFixed(2)}ms over ${live.times.length} frames${live.loaf ? `, long animation frames: ${live.loaf.length ? live.loaf.join(",") + "ms" : "none"}` : " (no long-animation-frame API)"}`,
      );

      // Arrow keys: instant, no animation.
      await d.mouse.move(5, 5);
      await d.waitForTimeout(500);
      await input.focus();
      await d.keyboard.press("ArrowDown");
      const anims = await d.evaluate(runningAnimations);
      if (anims.length) fail(`${tag}: ArrowDown ran animations: ${anims}`);
      if (!(await d.locator("[data-palette][data-split][data-instant]").count()))
        fail(`${tag}: ArrowDown did not split instantly`);
      await d.keyboard.press("ArrowDown");
      if ((await d.evaluate(runningAnimations)).length)
        fail(`${tag}: second ArrowDown ran animations`);
      const highlighted = await d
        .locator("[data-palette] [cmdk-item][data-selected=true]")
        .innerText();
      // Enter: the card page fades in over the menu, which fades out where it is (no morph) and
      // gives the bar back at once; Back reopens the menu with the morph from the bar.
      await d.evaluate(`window.__morphState = ${morphState}`);
      const picked = d.evaluate(armMorph, { closing: true });
      await d.keyboard.press("Enter");
      const pick = await picked;
      const paletteRuns = await d.evaluate(() =>
        window.__frozen
          .filter((a) => a.effect.target.matches("[data-palette], [data-palette-surface]"))
          .map((a) => `${a.transitionProperty}:${a.effect.getComputedTiming().duration}`),
      );
      if (paletteRuns.join(",") !== "opacity:150,opacity:150" || pick.first.barOpacity !== "1")
        fail(
          `${tag}: a pick closes the menu with ${paletteRuns}, bar opacity ${pick.first.barOpacity}`,
        );
      await d.evaluate(() => window.__frozen.forEach((a) => a.finish()));
      const dtitle = d.locator('[role="dialog"][aria-label="Card page"]:not([data-closing]) h1');
      await dtitle.waitFor({ timeout: 3000 });
      if ((await dtitle.innerText()) !== highlighted.trim())
        fail(`${tag}: Enter reached the wrong card`);
      await d.locator("[data-palette]").waitFor({ state: "detached", timeout: 2000 });
      const reopened = d.evaluate(armMorph, { closing: false });
      await d.keyboard.press("Escape");
      const backOpen = await reopened;
      if (
        !backOpen.running.some((r) => r === "palette clip-path:400") ||
        !near(backOpen.first.surface, backOpen.mounted.bar) ||
        backOpen.first.barOpacity !== "0"
      )
        fail(
          `${tag}: Back reopens with ${backOpen.running}, surface at ${fmt(backOpen.first.surface)}, bar ${fmt(backOpen.mounted.bar)}`,
        );
      await d.evaluate(() => window.__frozen.forEach((a) => a.finish()));
      if ((await input.inputValue()) !== "light") fail(`${tag}: Back lost the query`);
      report.push(
        `${tag}: ArrowDown splits with no animation; Enter → ${highlighted.trim()}, the menu fades (${paletteRuns}) with the bar back at once; Back reopens with the morph from the bar, query kept`,
      );

      // Chromium at 1440: a Performance trace of a live split, for what the browser itself spends.
      if (w === 1440 && name === "chromium") report.push(await traceSplit(browser, newPage, tag));
      await d.context().close();
    }
    if (!(widths[2560] > widths[1024]))
      fail(tagOf("desktop: palette is no larger at 2560 than at 1024"));

    // Reduced motion: no morph, the menu and the overlay fade over the bar, which stays put; the
    // split only fades the card in.
    const r = await newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await r.goto(base, { waitUntil: "networkidle" });
    await r.evaluate(`window.__morphState = ${morphState}`);
    const reducedOpen = r.evaluate(armMorph, { closing: false });
    await r.keyboard.press("ControlOrMeta+k");
    const ro = await reducedOpen;
    // Nothing moves; the palette, its surface and the overlay each fade over 200ms.
    const fadesOnly = (running) =>
      !running.some((r) =>
        /^(clip-path|transform|translate|scale|top|right|bottom|left|width|height|border-.*radius|box-shadow):/.test(
          r,
        ),
      ) &&
      ["palette", "surface", "overlay"].every((layer) => running.includes(`${layer} opacity:200`));
    if (!fadesOnly(ro.running) || ro.first.barOpacity !== "1")
      fail(tagOf(`reduced motion opens with ${ro.running}, bar opacity ${ro.first.barOpacity}`));
    const reducedShots = [];
    for (const t of [0, 50, 100, 150, 200]) {
      await r.evaluate((t) => window.__frozen.forEach((a) => (a.currentTime = t)), t);
      reducedShots.push(await r.screenshot({ clip: { x: 360, y: 0, width: 720, height: 600 } }));
    }
    await saveMorphStrip(
      r,
      reducedShots,
      [0, 50, 100, 150, 200],
      `${out}/morph-1440-reduced${name === "webkit" ? "-webkit" : ""}.png`,
      `${name} 1440×900 · reduced motion: open fades 200ms, no morph, the bar stays`,
    );
    await r.evaluate(() => window.__frozen.forEach((a) => a.finish()));
    const reducedClose = r.evaluate(armMorph, { closing: true });
    await r.keyboard.press("Escape");
    const rc = await reducedClose;
    if (!fadesOnly(rc.running) || rc.first.barOpacity !== "1")
      fail(tagOf(`reduced motion closes with ${rc.running}, bar opacity ${rc.first.barOpacity}`));
    await r.evaluate(() => window.__frozen.forEach((a) => a.finish()));
    await r.locator("[data-palette]").waitFor({ state: "detached", timeout: 2000 });
    report.push(
      `${name} reduced motion: open ${ro.running}, close ${rc.running}, bar shown throughout`,
    );
    await r.keyboard.press("ControlOrMeta+k");
    await r.locator("[data-palette] input").pressSequentially("light");
    await r.waitForTimeout(700);
    await r.locator('[data-palette-item="1"]').hover({ position: { x: 40, y: 10 } });
    await r.waitForTimeout(40);
    const reduced = await r.evaluate(runningAnimations);
    if (reduced.some((a) => !a.startsWith("opacity:200:")) || !reduced.length)
      fail(tagOf(`reduced motion runs ${reduced}`));
    report.push(`${name} reduced motion: ${reduced}`);
    await r.context().close();

    // The Play demo: hovers split the palette, leaving joins it, arrows split it instantly.
    const p = await newPage({ viewport: { width: 1440, height: 900 } });
    await p.goto(base, { waitUntil: "networkidle" });
    await p.evaluate(() => {
      window.__demo = [];
      const seen = () => {
        const pal = document.querySelector("[data-palette]");
        const cap = document.querySelector(".proto-demo-caption")?.textContent ?? "";
        const state = `${cap}|${pal ? (pal.hasAttribute("data-split") ? (pal.hasAttribute("data-instant") ? "split-instant" : "split") : "joined") : "closed"}`;
        if (window.__demo.at(-1) !== state) window.__demo.push(state);
      };
      new MutationObserver(seen).observe(document.body, {
        subtree: true,
        attributes: true,
        childList: true,
        characterData: true,
      });
    });
    await p.locator(".proto-demo-button").click();
    await p.waitForTimeout(9500);
    const demo = await p.evaluate(() => window.__demo);
    for (const want of [
      "Mouse: hover|split",
      "Mouse: leave|joined",
      "Keyboard: arrow keys|split-instant",
    ])
      if (!demo.includes(want)) fail(tagOf(`Play demo never showed ${want}: ${demo.join(" → ")}`));
    report.push(`${name} Play demo: hover split, leave joined, arrows split instantly`);
    await p.context().close();
  } finally {
    await browser.close();
  }
  return { report, errors };
}

// A Chromium Performance trace of one live split at 1440×900: Layout, style and paint per frame.
async function traceSplit(browser, newPage, tag) {
  const d = await newPage({ viewport: { width: 1440, height: 900 } });
  await d.goto(base, { waitUntil: "networkidle" });
  await d.keyboard.press("ControlOrMeta+k");
  await d.locator("[data-palette] input").pressSequentially("light");
  await d.waitForTimeout(800);
  await d.evaluate(() => {
    const palette = document.querySelector("[data-palette]");
    new MutationObserver((_, mo) => {
      mo.disconnect();
      console.timeStamp("split-start");
    }).observe(palette, { attributes: true, attributeFilter: ["data-split"] });
  });
  await browser.startTracing(d, {
    categories: [
      "devtools.timeline",
      "disabled-by-default-devtools.timeline",
      "disabled-by-default-devtools.timeline.frame",
    ],
  });
  await d.locator('[data-palette-item="1"]').hover({ position: { x: 40, y: 10 } });
  await d.waitForTimeout(700);
  const trace = JSON.parse((await browser.stopTracing()).toString()).traceEvents;
  await d.context().close();
  const mark = trace.find((e) => e.name === "TimeStamp" && e.args?.data?.message === "split-start");
  if (!mark) return `${tag} trace: no split-start mark found`;
  const from = mark.ts;
  const to = from + 420_000;
  const inWindow = (n) =>
    trace
      .filter((e) => e.name === n && e.ph === "X" && e.ts >= from && e.ts <= to)
      .map((e) => e.dur / 1000);
  const stat = (xs) => {
    if (!xs.length) return "none";
    const s = [...xs].sort((a, b) => a - b);
    return `${xs.length}×, median ${s[Math.floor(s.length / 2)].toFixed(2)}ms, max ${s.at(-1).toFixed(2)}ms`;
  };
  const frames = trace.filter(
    (e) =>
      (e.name === "BeginMainThreadFrame" || e.name === "BeginFrame") && e.ts >= from && e.ts <= to,
  ).length;
  return `${tag} trace (400ms split): Layout ${stat(inWindow("Layout"))}; style ${stat(inWindow("UpdateLayoutTree"))}; pre-paint ${stat(inWindow("PrePaint"))}; paint ${stat(inWindow("Paint"))}; ${frames} frame events`;
}

const results = [];
for (const name of which) results.push(await runBrowser(name));
for (const { report } of results) console.log(report.join("\n"));
const errors = results.flatMap((r) => r.errors);
if (errors.length) {
  console.error("Console errors:\n" + errors.join("\n"));
  process.exit(1);
}
console.log(`No console errors. Screenshots in ${out}`);
