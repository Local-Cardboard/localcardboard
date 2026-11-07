// Turns Sev's grinning-card mascot (an SVG) into ASCII art, turned on its vertical axis like one frame of a spin.
//
// Usage:
//   1. In Paper, run get_jsx on the grinning-card SVG in 01 Moodboard's "Logo (working, from Sev)" artboard.
//      The output is too big for chat, so it's saved to a file; take the JSX text from it with jq.
//   2. Turn the JSX into plain SVG: keep everything from <svg to </svg> and remove the style={{...}} attributes.
//      Save it as grin.svg in a scratch folder.
//   3. node docs/agents/design-ascii-mascot.mjs <grin.svg> [angle=28] [cols=54] [cellAspect=1.67] [out=ascii.txt]
//      - angle: turn in degrees. 0 faces the player, 90 is edge-on.
//      - cols: characters across the unturned card.
//      - cellAspect: line height divided by character width. It's 1.67 for Spline Sans Mono at 8px on 8px lines.
//   4. Paste the text into the draft's ASCII text layer with set_text_content.
//
// How it maps: the card's white parts (grin, hands) become dense characters, its black body becomes light dots,
// and the transparent background becomes spaces.
// It imports Playwright by full path; see CLAUDE.local.md.
import { chromium } from "/home/lcb-claude/.local/lib/node_modules/playwright/index.mjs";
import fs from "node:fs";
const svgPath = process.argv[2];
const [, , , angle = "28", cols = "54", cellAspect = "1.67", out = "ascii.txt"] = process.argv;
const svg = fs.readFileSync(svgPath, "utf8");
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 900, height: 900 } });
// Magenta background marks what is transparent; the card is rendered turned on its vertical axis.
await p.setContent(
  `<body style="margin:0;background:rgb(255,0,255)"><div style="perspective:1400px;width:900px;height:900px;display:flex;align-items:center;justify-content:center"><div id=m style="transform:rotateY(${angle}deg)">${svg.replace("<svg ", '<svg style="width:600px;height:auto;display:block" ')}</div></div></body>`,
);
const png = await p.screenshot();
await p.setContent("<canvas id=c></canvas>");
const txt = await p.evaluate(
  async ({ data, cols, cellAspect }) => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const c = document.getElementById("c");
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext("2d");
    x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    // find bbox of non-magenta
    let minX = 1e9,
      minY = 1e9,
      maxX = 0,
      maxY = 0;
    const isBg = (i) => d[i] > 200 && d[i + 1] < 60 && d[i + 2] > 200;
    for (let y = 0; y < c.height; y++)
      for (let X = 0; X < c.width; X++) {
        const i = (y * c.width + X) * 4;
        if (!isBg(i)) {
          minX = Math.min(minX, X);
          maxX = Math.max(maxX, X);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      }
    const w = maxX - minX + 1,
      h = maxY - minY + 1;
    // cols counts the full square box (600px wide card at 0deg) so turned frames shrink
    const cw = 620 / cols,
      ch = cw * cellAspect;
    const rows = Math.ceil(h / ch);
    const lines = [];
    for (let r = 0; r < rows; r++) {
      let s = "";
      for (let k = 0; k < Math.ceil(w / cw); k++) {
        let bg = 0,
          white = 0,
          black = 0,
          n = 0;
        for (let yy = Math.floor(minY + r * ch); yy < Math.min(maxY + 1, minY + (r + 1) * ch); yy++)
          for (
            let xx = Math.floor(minX + k * cw);
            xx < Math.min(maxX + 1, minX + (k + 1) * cw);
            xx++
          ) {
            const i = (yy * c.width + xx) * 4;
            n++;
            if (isBg(i)) bg++;
            else if (d[i] > 128) white++;
            else black++;
          }
        if (!n || bg / n > 0.6) {
          s += " ";
          continue;
        }
        const wf = white / (white + black);
        // white (grin, hands) = dense, black card body = light fill, edges in between
        const ramp = [".", ":", "-", "=", "+", "*", "#", "%", "@"];
        s += ramp[Math.min(8, Math.round(wf * 8))];
      }
      lines.push(s.replace(/\s+$/, ""));
    }
    return lines.join("\n");
  },
  { data: png.toString("base64"), cols: +cols, cellAspect: +cellAspect },
);
fs.writeFileSync(out, txt);
console.log(txt);
await b.close();
