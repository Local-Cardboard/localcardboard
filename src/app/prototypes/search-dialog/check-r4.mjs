// Council Round 4 step of the search prototype check, in Chromium and WebKit. One check per fix;
// every check runs and the table at the end says which passed, so the same run reads as "before"
// on the old code and "after" on the new.
// Usage: npx tsx src/app/prototypes/search-dialog/check-r4.mjs [outDir] [baseUrl] [browsers]
//   browsers: "chromium,webkit" (the default), or one of them.
// Needs the dev server (tmux lcb-dev). WebKit can't load HTTPS images, so its Scryfall image
// requests go through createHttpClient, as in check.mjs.
//
// Desktop 1440×900 with a mouse: (1) leaving the palette keeps the list's scroll position, and
// reopening mid-exit resets it; (2) after a wheel scroll the highlight and the card are the row
// under the pointer, and a click opens that card; (3) a row's right part tints without splitting,
// a point just left of the middle no longer splits, and a split started left of the row's split
// edge keeps the row under the pointer; (4) the field has no colour transition; (5) modified
// arrows never reach cmdk; (6) the listbox exists only with options and the empty hint describes
// the field; (7, 8) clicking Stop in the demo pill keeps focus in the palette and unsplits a
// simulated hover; (9) Shift alone doesn't stop the demo; (10) Ctrl/⌘K is left alone on a
// destination page; (11) a resize across 1024px keeps focus on the search bar. Also: ArrowDown's
// split has 0s transitions, and a leave and re-enter mid-split retarget from where the column is.
// (15) reopening mid-close turns the morph back from where the surface is, the header bar hidden.
// Tablet 820×1180: (12) a click in the gutter keeps the field focused.
// Phone 390×844 with touch: (7) tapping Stop in the pill keeps the field focused; (13) Shift+Tab
// from the field wraps to the last suggestion and it is on screen; (14) a cold top-hit image
// appears with no fade.

import { chromium, webkit } from "/home/lcb-claude/.local/lib/node_modules/playwright/index.mjs";
import { mkdirSync } from "node:fs";
import { fulfilFromScryfall } from "./webkit-images.ts";

process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS ??= "1";
const out = process.argv[2] || "/home/lcb-claude/share/search-dialog/r4-fixes/after";
const base = process.argv[3] || "http://127.0.0.1:3000/prototypes/search-dialog";
const which = (process.argv[4] || "chromium,webkit").split(",");
mkdirSync(out, { recursive: true });

const open = '[role="dialog"]:not([data-closing])';
const results = [];
const errors = [];

// In the page: what has focus, briefly.
const focusIs = () => {
  const a = document.activeElement;
  if (!a || a === document.body) return "body";
  if (a.matches("[data-palette] input")) return "palette field";
  if (a.matches('input[type="search"]')) return "search field";
  if (a.matches('[data-demo="bar"]')) return "search bar";
  if (a.matches(".proto-demo-button")) return "demo pill";
  return `${a.tagName.toLowerCase()}${a.dataset.suggestion ? ` suggestion ${a.dataset.suggestion}` : ""}${a.getAttribute("aria-label") ? ` "${a.getAttribute("aria-label").slice(0, 30)}"` : ""}`;
};

const highlightState = () => {
  const sel = document.querySelector("[data-palette] [cmdk-item][data-selected=true]");
  return {
    split: document.querySelector("[data-palette]")?.hasAttribute("data-split") ?? false,
    row: sel?.dataset.paletteItem ?? null,
    name: sel?.textContent ?? null,
    card:
      document.querySelector("[data-palette][data-split] [data-card-caption] p")?.textContent ??
      null,
  };
};

async function runBrowser(name) {
  const type = name === "webkit" ? webkit : chromium;
  const browser = await type.launch();
  const record = (fix, pass, detail) => results.push({ fix, browser: name, pass, detail });
  const shot = (page, file) =>
    page.screenshot({ path: `${out}/${file}${name === "webkit" ? "-webkit" : ""}.png` });
  const newPage = async (opts, { imageDelay = 0 } = {}) => {
    const context = await browser.newContext(opts);
    await context.route("https://cards.scryfall.io/**", async (route) => {
      if (imageDelay) await new Promise((r) => setTimeout(r, imageDelay));
      if (name === "webkit") return fulfilFromScryfall(route);
      return route.continue();
    });
    const page = await context.newPage();
    page.on(
      "console",
      (m) =>
        m.type() === "error" &&
        !/interactive-widget/.test(m.text()) &&
        errors.push(`${name}: ${m.text()}`),
    );
    page.on("pageerror", (e) => errors.push(`${name}: ${e}`));
    return page;
  };
  // Each check runs on its own; a throw records a failure and moves on.
  const check = async (fix, fn) => {
    try {
      await fn();
    } catch (e) {
      record(fix, false, `threw: ${String(e.message).split("\n")[0]}`);
    }
  };

  const desktop = async () => {
    const d = await newPage({ viewport: { width: 1440, height: 900 } });
    await d.goto(base, { waitUntil: "networkidle" });
    await d.locator('[data-demo="bar"]').waitFor();
    return d;
  };
  const openPalette = async (d, text = "light") => {
    await d.keyboard.press("ControlOrMeta+k");
    const input = d.locator("[data-palette] input");
    await input.waitFor({ timeout: 2000 });
    if (text) await input.pressSequentially(text);
    await d.waitForTimeout(600);
    return input;
  };
  const rowBox = (d, i) => d.locator(`[data-palette-item="${i}"]`).boundingBox();
  const palBox = (d) => d.locator("[data-palette]").boundingBox();

  try {
    // 1. Leaving keeps the scroll position; reopening resets it.
    await check(1, async () => {
      const d = await desktop();
      await openPalette(d);
      const r1 = await rowBox(d, 1);
      await d.mouse.move(r1.x + 40, r1.y + r1.height / 2);
      await d.waitForTimeout(500);
      await d.mouse.wheel(0, 240);
      await d.waitForTimeout(500);
      const scrolled = await d.locator("[data-palette] [cmdk-list]").evaluate((el) => el.scrollTop);
      await d.mouse.move(5, 5);
      await d.waitForTimeout(500);
      const afterLeave = await d
        .locator("[data-palette] [cmdk-list]")
        .evaluate((el) => el.scrollTop);
      // Close and reopen mid-exit: the query survives, the list is still mounted.
      await d.keyboard.press("Escape");
      await d.waitForTimeout(80);
      await d.keyboard.press("ControlOrMeta+k");
      await d.waitForTimeout(500);
      const afterReopen = await d
        .locator("[data-palette] [cmdk-list]")
        .evaluate((el) => el.scrollTop);
      record(
        1,
        scrolled > 0 && afterLeave === scrolled && afterReopen === 0,
        `scrolled ${scrolled}px; after the pointer left ${afterLeave}px; after reopening mid-exit ${afterReopen}px`,
      );
      await d.context().close();
    });

    // 2. A wheel scroll moves the highlight to the row under the pointer; the click opens it.
    await check(2, async () => {
      const d = await desktop();
      await openPalette(d);
      const r1 = await rowBox(d, 1);
      const pt = { x: r1.x + 40, y: r1.y + r1.height / 2 };
      await d.mouse.move(pt.x, pt.y);
      await d.waitForTimeout(500);
      const before = await d.evaluate(highlightState);
      await d.mouse.wheel(0, 200);
      await d.waitForTimeout(600);
      const after = await d.evaluate(highlightState);
      const under = await d.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest("[data-palette-item]")?.dataset.paletteItem ??
          null,
        pt,
      );
      const card = after.card;
      await shot(d, "f2-wheel");
      await d.mouse.click(pt.x, pt.y);
      const title = d.locator('[role="dialog"][aria-label="Card page"]:not([data-closing]) h1');
      await title.waitFor({ timeout: 3000 });
      const opened = await title.innerText();
      record(
        2,
        under !== null &&
          under !== before.row &&
          after.row === under &&
          card === after.name &&
          opened === card,
        `before: row ${before.row} (${before.name}); after the wheel: pointer over row ${under}, highlight row ${after.row} (${after.name}), card ${card}; click opened ${opened}`,
      );
      await d.context().close();
    });

    // 3. The right part of a row tints and never splits; the split edge keeps the row under the pointer.
    await check(3, async () => {
      const d = await desktop();
      await openPalette(d);
      const p = await palBox(d);
      const mid = p.x + p.width / 2;
      const r2 = await rowBox(d, 2);
      const y = r2.y + r2.height / 2;
      const bg = () =>
        d.locator('[data-palette-item="2"]').evaluate((el) => getComputedStyle(el).backgroundColor);
      const idle = await bg();
      // In from the right, so the path never crosses a row's left part.
      await d.mouse.move(p.x + p.width + 30, y);
      await d.mouse.move(p.x + p.width * 0.75, y, { steps: 4 });
      await d.waitForTimeout(500);
      const right = { ...(await d.evaluate(highlightState)), bg: await bg() };
      await shot(d, "f3-right-half-tint");
      await d.mouse.move(mid - 4, y, { steps: 4 });
      await d.waitForTimeout(500);
      const nearMid = { ...(await d.evaluate(highlightState)), bg: await bg() };
      const nearMidUnder = await d.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest("[data-palette-item]")?.dataset.paletteItem ??
          "not a row",
        { x: mid - 4, y },
      );
      await d.mouse.move(mid - 14, y, { steps: 2 });
      await d.waitForTimeout(600);
      const inside = await d.evaluate(highlightState);
      const insideUnder = await d.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest("[data-palette-item]")?.dataset.paletteItem ??
          "not a row",
        { x: mid - 14, y },
      );
      const tinted = right.bg !== idle && right.bg !== "rgba(0, 0, 0, 0)";
      record(
        3,
        !right.split &&
          tinted &&
          !nearMid.split &&
          nearMid.bg !== idle &&
          inside.split &&
          inside.row === "2" &&
          insideUnder === "2",
        `right half: split ${right.split}, background ${right.bg} (idle ${idle}); mid−4px: split ${nearMid.split}, row under the pointer once settled ${nearMidUnder}; mid−14px: split ${inside.split} on row ${inside.row}, row under the pointer once split ${insideUnder}`,
      );
      await d.context().close();
    });

    // 4. The field never animates its colours.
    await check(4, async () => {
      const d = await desktop();
      await openPalette(d, "");
      const t = await d.locator('[data-palette] [data-slot="input-group"]').evaluate((el) => {
        const cs = getComputedStyle(el);
        return `${cs.transitionProperty} ${cs.transitionDuration}`;
      });
      record(4, /^\S+ 0s$/.test(t) || t.endsWith(" 0s"), `transition: ${t}`);
      await d.context().close();
    });

    // 5. Modified arrows edit text and never reach cmdk.
    await check(5, async () => {
      const d = await desktop();
      const input = await openPalette(d);
      await input.evaluate((el) => {
        window.__prevented = [];
        el.addEventListener("keydown", (e) =>
          setTimeout(() => window.__prevented.push(`${e.key}:${e.defaultPrevented}`)),
        );
      });
      const seen = [];
      for (const k of [
        "Shift+ArrowDown",
        "Alt+ArrowDown",
        "Control+ArrowDown",
        "Meta+ArrowDown",
        "Shift+ArrowUp",
      ]) {
        await d.keyboard.press(k);
        await d.waitForTimeout(60);
        const s = await d.evaluate(highlightState);
        seen.push(`${k}→${s.row ?? "none"}`);
      }
      const prevented = await d.evaluate(() =>
        window.__prevented.filter((p) => p.endsWith(":true")),
      );
      // A plain ArrowDown still moves the highlight.
      await d.keyboard.press("ArrowDown");
      const plain = await d.evaluate(highlightState);
      record(
        5,
        seen.every((s) => s.endsWith("→none")) && prevented.length === 0 && plain.row === "0",
        `${seen.join(", ")}; default prevented on ${prevented.join(",") || "none"}; plain ArrowDown → row ${plain.row}`,
      );
      await d.context().close();
    });

    // 6. The listbox exists only when it has options; the hint describes the empty field.
    await check(6, async () => {
      const d = await desktop();
      const input = await openPalette(d, "");
      const aria = () =>
        d.evaluate(() => {
          const input = document.querySelector("[data-palette] input");
          const lb = document.querySelector('[data-palette] [role="listbox"]');
          const desc = input.getAttribute("aria-describedby");
          const descEl = desc ? document.getElementById(desc) : null;
          return {
            listbox: lb ? lb.querySelectorAll('[role="option"]').length : "none",
            controls: input.getAttribute("aria-controls"),
            controlsLive: Boolean(
              input.getAttribute("aria-controls") &&
              document.getElementById(input.getAttribute("aria-controls")),
            ),
            described: descEl?.textContent ?? null,
            descInListbox: Boolean(descEl?.closest('[role="listbox"]')),
            status: document.querySelector('[data-palette] [role="status"]')?.textContent ?? null,
          };
        });
      const empty = await aria();
      await shot(d, "f6-empty-hint");
      await input.pressSequentially("light");
      await d.waitForTimeout(300);
      const typed = await aria();
      await input.fill("zzzq");
      await d.waitForTimeout(300);
      const none = await aria();
      const visibleNone = await d.locator("[data-palette]").innerText();
      record(
        6,
        empty.listbox === "none" &&
          empty.described &&
          !empty.descInListbox &&
          typed.listbox > 0 &&
          typed.controlsLive &&
          none.listbox === "none" &&
          /No card name starts with/.test(visibleNone) &&
          /No card name/.test(none.status ?? ""),
        `empty: listbox ${empty.listbox}, described by "${empty.described}"${empty.descInListbox ? " (inside the listbox)" : ""}; "light": ${typed.listbox} options, aria-controls live ${typed.controlsLive}, described by ${typed.described === null ? "nothing" : `"${typed.described}"`}; "zzzq": listbox ${none.listbox}, status "${none.status}"`,
      );
      await d.context().close();
    });

    // 7 + 8 (desktop). Stop in the pill keeps focus in the palette and unsplits the demo's hover.
    await check("7d+8", async () => {
      const d = await desktop();
      const pill = d.locator(".proto-demo-button");
      await pill.click();
      await d.waitForFunction(
        () =>
          document.querySelector(".proto-demo-caption")?.textContent === "Mouse: hover" &&
          document.querySelector("[data-palette][data-split]"),
        null,
        { timeout: 8000 },
      );
      await d.waitForTimeout(200);
      const pb = await pill.boundingBox();
      await d.mouse.click(pb.x + pb.width / 2, pb.y + pb.height / 2);
      await d.waitForTimeout(80);
      const focus = await d.evaluate(focusIs);
      const stillOpen = await d.locator("[data-palette]:not([data-ending-style])").count();
      const playing = await pill.getAttribute("aria-pressed");
      await d.waitForTimeout(500);
      const split = await d.evaluate(
        () => document.querySelector("[data-palette]")?.hasAttribute("data-split") ?? "closed",
      );
      await shot(d, "f8-after-stop");
      record(
        7,
        focus === "palette field" && stillOpen === 1 && playing === "false",
        `desktop: after clicking Stop, focus on ${focus}, palette open ${stillOpen === 1}, playing ${playing}`,
      );
      record(8, split === false, `after Stop with the pointer on the pill: split ${split}`);
      await d.context().close();
    });

    // 9. Shift alone keeps the demo playing and focus where it was.
    await check(9, async () => {
      const d = await desktop();
      const pill = d.locator(".proto-demo-button");
      await pill.click();
      await d.waitForFunction(
        () => document.querySelector(".proto-demo-caption")?.textContent === "Keyboard: typing",
        null,
        { timeout: 8000 },
      );
      const before = await d.evaluate(focusIs);
      for (const k of ["Shift", "Control", "Alt", "Meta"]) await d.keyboard.press(k);
      await d.waitForTimeout(100);
      const playing = await pill.getAttribute("aria-pressed");
      const after = await d.evaluate(focusIs);
      record(
        9,
        playing === "true" && before === after,
        `after Shift, Control, Alt, Meta alone: playing ${playing}, focus ${before} → ${after}`,
      );
      await d.context().close();
    });

    // 10. Ctrl/⌘K is left to the browser on a destination page.
    await check(10, async () => {
      const d = await desktop();
      await openPalette(d);
      await d.keyboard.press("ArrowDown");
      await d.keyboard.press("Enter");
      await d
        .locator('[role="dialog"][aria-label="Card page"]:not([data-closing])')
        .waitFor({ timeout: 3000 });
      await d.evaluate(() => {
        window.__k = null;
        window.addEventListener(
          "keydown",
          (e) => e.key === "k" && (window.__k = e.defaultPrevented),
        );
      });
      await d.keyboard.press("ControlOrMeta+k");
      const prevented = await d.evaluate(() => window.__k);
      const paletteOpen = await d.locator("[data-palette]:not([data-ending-style])").count();
      record(
        10,
        prevented === false && paletteOpen === 0,
        `on the card page Ctrl/⌘K default prevented: ${prevented}; palette opened: ${paletteOpen === 1}`,
      );
      await d.context().close();
    });

    // 11. A resize across 1024px after dismissal keeps focus on the search bar.
    await check(11, async () => {
      const d = await desktop();
      await openPalette(d, "li");
      await d.keyboard.press("Escape");
      await d.waitForTimeout(500);
      const start = await d.evaluate(focusIs);
      await d.setViewportSize({ width: 900, height: 900 });
      await d.waitForTimeout(300);
      const narrow = await d.evaluate(focusIs);
      await d.setViewportSize({ width: 1440, height: 900 });
      await d.waitForTimeout(300);
      const wide = await d.evaluate(focusIs);
      record(
        11,
        start === "search bar" && narrow === "search bar" && wide === "search bar",
        `after Escape ${start}; at 900px ${narrow}; back at 1440px ${wide}`,
      );
      await d.context().close();
    });

    // Re-checks: ArrowDown's split has 0s transitions; leave and re-enter mid-split retarget.
    await check("arrow 0s", async () => {
      const d = await desktop();
      await openPalette(d);
      await d.keyboard.press("ArrowDown");
      const t = await d.evaluate(() => {
        const pal = document.querySelector("[data-palette]");
        const dur = (sel) => getComputedStyle(pal.querySelector(sel)).transitionDuration;
        return {
          split: pal.hasAttribute("data-split"),
          instant: pal.hasAttribute("data-instant"),
          column: dur("[data-column]"),
          card: dur("[data-card-panel]"),
          running: document.getAnimations().filter((a) => a.playState === "running").length,
        };
      });
      record(
        "arrow 0s",
        t.split && t.instant && t.column === "0s" && t.card === "0s" && t.running === 0,
        `ArrowDown: split ${t.split}, instant ${t.instant}, column ${t.column}, card ${t.card}, running animations ${t.running}`,
      );
      await d.context().close();
    });
    await check("retarget", async () => {
      const d = await desktop();
      await openPalette(d);
      const r1 = await rowBox(d, 1);
      // At each split change: where the column is, and where its new width transition starts.
      await d.evaluate(() => {
        window.__changes = [];
        const pal = document.querySelector("[data-palette]");
        const col = pal.querySelector("[data-column]");
        new MutationObserver(() => {
          const width = col.getBoundingClientRect().width;
          const t = document.getAnimations().filter((a) => a.transitionProperty === "width");
          const kf = t[0]?.effect.getKeyframes() ?? [];
          // Keyframes of a percentage width come back in percent of the palette.
          const px = (v) =>
            String(v).endsWith("%")
              ? (parseFloat(v) * pal.getBoundingClientRect().width) / 100
              : parseFloat(v);
          window.__changes.push({
            split: pal.hasAttribute("data-split"),
            width,
            from: px(kf[0]?.width),
            to: px(kf.at(-1)?.width),
            n: t.length,
          });
        }).observe(pal, { attributes: true, attributeFilter: ["data-split"] });
      });
      const full = await d
        .locator("[data-column]")
        .evaluate((el) => el.getBoundingClientRect().width);
      await d.mouse.move(r1.x + 40, r1.y + r1.height / 2);
      await d.waitForTimeout(120);
      await d.mouse.move(5, 5);
      await d.waitForTimeout(60);
      await d.mouse.move(r1.x + 40, r1.y + r1.height / 2);
      await d.waitForTimeout(600);
      const changes = await d.evaluate(() => window.__changes);
      const end = await d
        .locator("[data-column]")
        .evaluate((el) => el.getBoundingClientRect().width);
      const half = full / 2;
      const [, leave, reenter] = changes;
      const midway = (c) =>
        c &&
        c.n === 1 &&
        c.width > half + 2 &&
        c.width < full - 2 &&
        Math.abs(c.from - c.width) < 1;
      const ok =
        changes.length === 3 &&
        midway(leave) &&
        midway(reenter) &&
        Math.abs(leave.to - full) < 1 &&
        Math.abs(reenter.to - half) < 1 &&
        Math.abs(end - half) < 1;
      const fmt = (c) =>
        c
          ? `${c.split ? "split" : "join"} at ${c.width.toFixed(1)}px, transition from ${c.from.toFixed(1)} to ${c.to.toFixed(1)}`
          : "none";
      record(
        "retarget",
        ok,
        `column ${full.toFixed(0)}px; leave mid-split: ${fmt(leave)}; re-enter mid-leave: ${fmt(reenter)}; settles at ${end.toFixed(1)} (half ${half.toFixed(1)})`,
      );
      await d.context().close();
    });

    // 15. Reopening mid-close turns the morph back from wherever it is: paused partway home, the
    // surface's new transitions start at its box as it was, the bar stays hidden, and it settles on
    // the palette.
    await check(15, async () => {
      const d = await desktop();
      await openPalette(d, "li");
      await d.keyboard.press("Escape");
      const was = await d.evaluate(async () => {
        // 40ms into the close on its own clock, however soon the page started it: a wait in
        // wall-clock time measures that start too. A pause takes hold at the next frame; read the
        // surface once it has.
        const surface = document.querySelector("[data-palette-surface]");
        while (!surface.getAnimations().length) await new Promise(requestAnimationFrame);
        const all = document.getAnimations();
        for (const a of all) {
          a.pause();
          a.currentTime = 40;
        }
        await Promise.all(all.map((a) => a.ready));
        const s = getComputedStyle(document.querySelector("[data-palette-surface]"));
        return {
          height: document.querySelector("[data-palette-surface]").getBoundingClientRect().height,
          top: parseFloat(s.top),
          bottom: parseFloat(s.bottom),
          left: parseFloat(s.left),
        };
      });
      const turn = d.evaluate(
        () =>
          new Promise((resolve) => {
            const pal = document.querySelector("[data-palette]");
            const surface = document.querySelector("[data-palette-surface]");
            new MutationObserver((_, mo) => {
              if (pal.hasAttribute("data-ending-style")) return;
              mo.disconnect();
              void getComputedStyle(surface).top;
              const from = (prop) =>
                parseFloat(
                  surface
                    .getAnimations()
                    .find((a) => a.transitionProperty === prop && a.playState === "running")
                    ?.effect.getKeyframes()[0]?.[prop] ?? "NaN",
                );
              resolve({
                top: from("top"),
                bottom: from("bottom"),
                left: from("left"),
                clip: pal.getAnimations().some((a) => a.transitionProperty === "clip-path"),
                bar: getComputedStyle(document.querySelector('[data-demo="bar"]')).opacity,
              });
            }).observe(pal, { attributes: true, attributeFilter: ["data-ending-style"] });
          }),
      );
      await d.keyboard.press("ControlOrMeta+k");
      const t = await turn;
      await d.waitForTimeout(600);
      const rest = await d.evaluate(() => ({
        surface: document.querySelector("[data-palette-surface]").getBoundingClientRect().toJSON(),
        palette: document.querySelector("[data-palette]").getBoundingClientRect().toJSON(),
        bar: getComputedStyle(document.querySelector('[data-demo="bar"]')).opacity,
      }));
      const midway = was.height > 60 && was.height < rest.palette.height - 60;
      const fromHere = ["top", "bottom", "left"].every((k) => Math.abs(was[k] - t[k]) < 1);
      const settled = ["left", "top", "right", "bottom"].every(
        (k) => Math.abs(rest.surface[k] - rest.palette[k]) < 1,
      );
      const pair = (k) => `${k} ${was[k].toFixed(1)} → from ${t[k].toFixed(1)}`;
      record(
        15,
        midway && fromHere && t.clip && t.bar === "0" && settled && rest.bar === "0",
        `closing paused with the surface ${was.height.toFixed(0)}px tall (palette ${rest.palette.height.toFixed(0)}), reopened: ${pair("top")}, ${pair("bottom")}, ${pair("left")}; clip turning ${t.clip}; bar opacity ${t.bar}, then ${rest.bar}; settles on the palette ${settled}`,
      );
      await d.context().close();
    });

    // 12. Tablet: a click in the gutter keeps the field focused.
    await check(12, async () => {
      const t = await newPage({ viewport: { width: 820, height: 1180 } });
      await t.goto(base, { waitUntil: "networkidle" });
      await t.locator('[data-demo="bar"]').click();
      const field = t.locator(`${open} input[type="search"]`);
      await field.waitFor();
      await t.waitForTimeout(500);
      await field.pressSequentially("light");
      const before = await t.evaluate(focusIs);
      await t.mouse.click(60, 700);
      await t.waitForTimeout(100);
      const afterLeft = await t.evaluate(focusIs);
      await t.mouse.click(780, 300);
      await t.waitForTimeout(100);
      const afterRight = await t.evaluate(focusIs);
      await shot(t, "f12-tablet-gutter");
      record(
        12,
        before === "search field" && afterLeft === "search field" && afterRight === "search field",
        `focus ${before}; after a click in the left gutter ${afterLeft}; in the right gutter ${afterRight}`,
      );
      await t.context().close();
    });

    const phone = (opts) =>
      newPage(
        {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 3,
          hasTouch: true,
          isMobile: true,
        },
        opts,
      );

    // 7 (mobile). Tapping Stop in the pill keeps the field focused.
    await check("7m", async () => {
      const m = await phone();
      await m.goto(base, { waitUntil: "networkidle" });
      const pill = m.locator(".proto-demo-button");
      await pill.tap();
      await m.waitForFunction(
        () =>
          document.querySelector('[role="dialog"]:not([data-closing]) input[type="search"]')?.value
            .length >= 2,
        null,
        { timeout: 8000 },
      );
      const before = await m.evaluate(focusIs);
      const visible = await pill.isVisible();
      if (visible) await pill.tap();
      else await m.locator(`${open} [data-demo-stop]`).tap();
      await m.waitForTimeout(100);
      const after = await m.evaluate(focusIs);
      const playing = await pill.getAttribute("aria-pressed");
      await shot(m, "f7-mobile-after-stop");
      record(
        7,
        before === "search field" && after === "search field" && playing === "false",
        `mobile: pill ${visible ? "shown" : "hidden"} while searching; focus ${before} → ${after} after tapping Stop; playing ${playing}`,
      );
      await m.context().close();
    });

    // 13. Shift+Tab from the field wraps to the last suggestion, scrolled into view.
    await check(13, async () => {
      const m = await phone();
      await m.goto(base, { waitUntil: "networkidle" });
      await m.locator('[data-demo="bar"]').tap();
      const field = m.locator(`${open} input[type="search"]`);
      await field.waitFor();
      await m.waitForTimeout(500);
      await field.pressSequentially("light");
      await m.waitForTimeout(400);
      await m.keyboard.press("Shift+Tab");
      await m.waitForTimeout(400);
      const r = await m.evaluate(() => {
        const a = document.activeElement;
        const body = a
          .closest('[role="dialog"]')
          .querySelector("[data-suggestion]")
          .closest("ul").parentElement;
        const ar = a.getBoundingClientRect();
        const br = body.getBoundingClientRect();
        return {
          focus: a.dataset.suggestion ?? a.tagName,
          top: ar.top,
          bottom: ar.bottom,
          bodyTop: br.top,
          bodyBottom: br.bottom,
          vh: innerHeight,
          scrollY,
        };
      });
      await shot(m, "f13-shift-tab");
      const onScreen = r.top >= r.bodyTop - 0.5 && r.bottom <= Math.min(r.bodyBottom, r.vh) + 0.5;
      record(
        13,
        r.focus === "14" && onScreen && r.scrollY === 0,
        `focus on suggestion ${r.focus}, its box ${r.top.toFixed(0)}–${r.bottom.toFixed(0)} in a list showing ${r.bodyTop.toFixed(0)}–${Math.min(r.bodyBottom, r.vh).toFixed(0)}; window scrollY ${r.scrollY}`,
      );
      await m.context().close();
    });

    // 14. A cold top-hit image appears without a fade while typing.
    await check(14, async () => {
      const m = await phone({ imageDelay: 250 });
      await m.goto(base, { waitUntil: "networkidle" });
      await m.evaluate(() => {
        window.__fades = [];
        document.addEventListener(
          "transitionrun",
          (e) =>
            e.target.matches?.("[data-suggestion] img") &&
            window.__fades.push(`${e.propertyName} ${e.elapsedTime}`),
          true,
        );
      });
      await m.locator('[data-demo="bar"]').tap();
      const field = m.locator(`${open} input[type="search"]`);
      await field.waitFor();
      await m.waitForTimeout(500);
      await field.pressSequentially("sol r", { delay: 120 });
      await m.waitForTimeout(900);
      const fades = await m.evaluate(() => window.__fades);
      const img = await m.locator(`${open} [data-suggestion="0"] img`).evaluate((el) => ({
        loaded: el.hasAttribute("data-loaded"),
        cached: el.hasAttribute("data-cached"),
        transition: getComputedStyle(el).transitionDuration,
        opacity: getComputedStyle(el).opacity,
      }));
      record(
        14,
        fades.length === 0 && img.transition === "0s" && img.opacity === "1",
        `top-hit image: loaded ${img.loaded}, cached ${img.cached}, opacity ${img.opacity}, transition ${img.transition}; fades run while typing: ${fades.length ? fades.join(", ") : "none"}`,
      );
      await m.context().close();
    });
  } finally {
    await browser.close();
  }
}

for (const name of which) await runBrowser(name);

const order = (f) => parseFloat(String(f)) || 99;
results.sort(
  (a, b) =>
    order(a.fix) - order(b.fix) ||
    String(a.fix).localeCompare(String(b.fix)) ||
    a.browser.localeCompare(b.browser),
);
for (const r of results)
  console.log(`${r.pass ? "PASS" : "FAIL"}  fix ${r.fix}  ${r.browser}: ${r.detail}`);
if (errors.length) console.error("Console errors:\n" + errors.join("\n"));
const failed = results.filter((r) => !r.pass).length;
console.log(`${results.length - failed}/${results.length} passed. Screenshots in ${out}`);
process.exit(failed || errors.length ? 1 : 0);
