// Optical alignment: where an icon, a letter or a shape looks centred, which is often 1px
// off where plain centring puts it. Ronny's judged cases live in
// .claude/skills/optical-alignment/picks.json, with the rules they back. A pick doesn't
// name its rule: the rule is found from the case's features, the most specific match
// winning, and a tie or no match is said so, never guessed.
//
//   npm run optical:align -- rule --mark chevron --trait pointed,thin-short --setting after-label --axis y
//   npm run optical:align -- picks
//   npm run optical:align -- rows snippet.html --selector '#icon' --axis y [--steps=-2..2] [--half] [--out <file.png>]
//   npm run optical:align -- measure snippet.html --selector '#icon'
//
// rule     prints the matching rule, its move and the picks behind it, or "no rule: ask
//          Ronny" with the nearest rules. --trait repeats or takes a comma list; --mark
//          may be left out for a mark the vocabulary doesn't have yet.
// picks    renders every pick's case in Chromium at 8x, once where plain centring puts
//          it and once moved by its rule, and measures how far the ink moved. Exits 1
//          when a rule disagrees with a pick or the ink moved more than 0.13px off it.
// rows     one PNG of the element at each 1px step along one axis (0.5px with --half),
//          lettered A, B, C.., the plain-centring one captioned "0 · maths", and each
//          version's distances from its container's edges to the ink.
// measure  the element's ink and its distances to its container's edges, in px.
//
// A snippet is HTML on a dark page (#111, white text) with Commissioner and Texturina
// loaded; the container is the element's parent. Moves are CSS `translate`, plus is
// down or right.

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Page } from "playwright-core";
import { z } from "zod";
import { launch } from "./browser";

const words = z.union([z.string(), z.array(z.string()).min(1)]);
const when = z.strictObject({
  mark: words.optional(),
  trait: words.optional(),
  setting: words.optional(),
});
const ruleBase = { id: z.string(), when, note: z.string().optional() };
const ruleSchema = z.union([
  z.strictObject({
    ...ruleBase,
    axis: z.enum(["x", "y"]),
    move: z.union([z.number(), z.literal("first-line-centre")]),
  }),
  z.strictObject({ ...ruleBase, axis: z.literal("size"), value: z.literal("plus-5%") }),
  z.strictObject({
    ...ruleBase,
    axis: z.literal("padding"),
    value: z.literal("one-spacing-step-less"),
  }),
]);
const featuresSchema = z.strictObject({
  mark: z.string().optional(),
  traits: z.array(z.string()).optional(),
  setting: z.string().optional(),
});
const axisSchema = z.enum(["x", "y", "size", "padding"]);
const givenSchema = z.strictObject({
  line: z.number().optional(),
  item: z.number().optional(),
  labelSide: z.number().optional(),
  neighbour: z.number().optional(),
});
const pickSchema = z.strictObject({
  id: z.string(),
  case: z.string(),
  features: featuresSchema.required({ mark: true, setting: true }),
  axis: axisSchema,
  pick: z.number(),
  given: givenSchema.optional(),
  source: z.enum(["pin", "chat", "reply"]),
  note: z.string().optional(),
});
const picksFileSchema = z.strictObject({
  features: z.strictObject({
    mark: z.array(z.string()),
    trait: z.array(z.string()),
    setting: z.array(z.string()),
  }),
  rules: z.array(ruleSchema),
  picks: z.array(pickSchema),
});

type Axis = z.infer<typeof axisSchema>;
type Rule = z.infer<typeof ruleSchema>;
type Features = z.infer<typeof featuresSchema>;
type Given = z.infer<typeof givenSchema>;
type Pick = z.infer<typeof pickSchema>;
type PicksFile = z.infer<typeof picksFileSchema>;

export type Found =
  | { kind: "rule"; rule: Rule }
  | { kind: "tie"; rules: Rule[] }
  | { kind: "no rule"; nearest: Rule[] };

const PICKS_PATH = new URL("../../.claude/skills/optical-alignment/picks.json", import.meta.url);

// DESIGN.md, "Spacing system", in px.
const SPACING_PX = [4, 8, 12, 16, 24, 32, 48];

function need(given: Given | undefined, key: keyof Given): number {
  const value = given?.[key];
  if (value === undefined) throw new Error(`This rule needs the case's "${key}" in "given".`);
  return value;
}

// Rules whose move or value depends on the case: what each says, and how to work it out.
const FORMULAS = {
  "first-line-centre": {
    says: "centre on the first line: (first line height - item height) / 2 down from top-aligned",
    from: (given?: Given) => (need(given, "line") - need(given, "item")) / 2,
  },
  "plus-5%": {
    says: "the neighbour's size + 5%, to whole px",
    from: (given?: Given) => Math.round(need(given, "neighbour") * 1.05),
  },
  "one-spacing-step-less": {
    says: "one spacing step below the label side's padding",
    from: (given?: Given) => {
      const step = SPACING_PX[SPACING_PX.indexOf(need(given, "labelSide")) - 1];
      if (step === undefined)
        throw new Error("The label side's padding is not a spacing step above 4.");
      return step;
    },
  },
};

/** Checks every word a rule or a case uses against the file's vocabulary. */
function checkWords(vocabulary: PicksFile["features"], used: Rule["when"]): void {
  for (const kind of ["mark", "trait", "setting"] as const) {
    for (const word of [used[kind] ?? []].flat()) {
      if (!vocabulary[kind].includes(word))
        throw new Error(`Unknown ${kind} "${word}". Known: ${vocabulary[kind].join(", ")}.`);
    }
  }
}

const wordsOf = (features: Features) => ({
  mark: features.mark,
  trait: features.traits,
  setting: features.setting,
});

/** Parses a picks file and checks every rule and pick uses only its vocabulary. */
export function readPicks(json: unknown): PicksFile {
  const file = picksFileSchema.parse(json);
  for (const rule of file.rules) checkWords(file.features, rule.when);
  for (const pick of file.picks) checkWords(file.features, wordsOf(pick.features));
  return file;
}

export function loadPicks(): PicksFile {
  return readPicks(JSON.parse(readFileSync(PICKS_PATH, "utf8")));
}

const keysOf = (rule: Rule) => Object.keys(rule.when) as (keyof Rule["when"])[];

function keyMatches(rule: Rule, key: keyof Rule["when"], features: Features): boolean {
  const wanted = [rule.when[key] ?? []].flat();
  if (key === "trait") return wanted.some((trait) => features.traits?.includes(trait));
  const word = features[key];
  return word !== undefined && wanted.includes(word);
}

/** The rule for a case: the most specific rule on its axis whose every condition holds. */
export function findRule(file: PicksFile, features: Features, axis: Axis): Found {
  checkWords(file.features, wordsOf(features));
  const onAxis = file.rules.filter((rule) => rule.axis === axis);
  const matching = onAxis.filter((rule) =>
    keysOf(rule).every((key) => keyMatches(rule, key, features)),
  );
  if (matching.length === 0) {
    const held = (rule: Rule) =>
      keysOf(rule).filter((key) => keyMatches(rule, key, features)).length;
    const nearest = onAxis
      .filter((rule) => held(rule) > 0)
      .sort((a, b) => held(b) - held(a))
      .slice(0, 3);
    return { kind: "no rule", nearest };
  }
  const most = Math.max(...matching.map((rule) => keysOf(rule).length));
  const best = matching.filter((rule) => keysOf(rule).length === most);
  return best.length === 1 ? { kind: "rule", rule: best[0]! } : { kind: "tie", rules: best };
}

/** The rule's answer for a case: px from plain centring, or the size or padding in px. */
export function resultOf(rule: Rule, given?: Given): number {
  if ("value" in rule) return FORMULAS[rule.value].from(given);
  return typeof rule.move === "number" ? rule.move : FORMULAS[rule.move].from(given);
}

/** Where plain centring (or the plain maths) puts it: no move, or the same size or padding. */
function plainOf(rule: Rule, given?: Given): number {
  if (rule.axis === "size") return need(given, "neighbour");
  if (rule.axis === "padding") return need(given, "labelSide");
  return 0;
}

function picksBehind(file: PicksFile, rule: Rule): Pick[] {
  return file.picks.filter((pick) => {
    const found = findRule(file, pick.features, pick.axis);
    return found.kind === "rule" && found.rule.id === rule.id;
  });
}

const signed = (n: number, digits = 0) =>
  (n > 0 ? "+" : n < 0 ? "-" : " ") + Math.abs(n).toFixed(digits);

const idsOf = (list: { id: string }[]) => list.map((item) => item.id).join(", ");

function describeWhen(rule: Rule): string {
  return keysOf(rule)
    .map((key) => {
      const anyOf = [rule.when[key]].flat().join("|");
      return `${key} ${anyOf}`;
    })
    .join(", ");
}

function describeAnswer(rule: Rule): string {
  if ("value" in rule) return `${rule.axis}: ${FORMULAS[rule.value].says}`;
  if (typeof rule.move === "number") return `move ${signed(rule.move).trim()}px on ${rule.axis}`;
  return `move on ${rule.axis}: ${FORMULAS[rule.move].says}`;
}

// ---- Rendering and measuring

const require = createRequire(import.meta.url);
const fontFace = (family: string, path: string) => {
  const data = readFileSync(path).toString("base64");
  return `@font-face{font-family:${family};src:url(data:font/woff2;base64,${data}) format("woff2");font-weight:100 900}`;
};
const PAGE_STYLE =
  fontFace(
    "Commissioner",
    require.resolve("@fontsource-variable/commissioner/files/commissioner-latin-wght-normal.woff2"),
  ) +
  fontFace(
    "Texturina",
    require.resolve("@fontsource-variable/texturina/files/texturina-latin-wght-normal.woff2"),
  ) +
  `body{margin:0;padding:24px;background:#111;color:#fff;font:500 14px/20px Commissioner;font-synthesis:none;-webkit-font-smoothing:antialiased}
.label{font:500 14px/20px Commissioner;white-space:nowrap}
.button{display:inline-flex;align-items:center;gap:8px;height:44px;box-sizing:border-box;padding:0 16px;background:#1f5f46;border-radius:8px}
.square,.circle{display:flex;align-items:center;justify-content:center;width:44px;height:44px;background:#2a2a2a;border-radius:8px}
.circle{border-radius:50%}
.pill{display:inline-flex;align-items:center;height:24px;padding:0 8px;border-radius:12px;background:#1f5f46;font:600 12px/16px Commissioner}
.row{display:flex;align-items:center;gap:8px}
svg{display:block;flex-shrink:0}`;
const SCALE = 8;
const TOLERANCE_PX = 0.13;

async function render(page: Page, body: string) {
  await page.setContent(`<!doctype html><style>${PAGE_STYLE}</style>${body}`);
  const loaded = await page.evaluate(async () => {
    await Promise.all([
      document.fonts.load("500 16px Commissioner"),
      document.fonts.load("600 16px Texturina"),
    ]);
    return (
      document.fonts.check("500 16px Commissioner") && document.fonts.check("600 16px Texturina")
    );
  });
  if (!loaded) throw new Error("Commissioner or Texturina did not load.");
}

type Box = { left: number; top: number; right: number; bottom: number };

/**
 * The element's ink, in CSS px: the pixels that change when it is hidden, at half or more
 * of the strongest change, so neighbours and backgrounds never count.
 */
async function inkOf(page: Page, selector: string): Promise<Box> {
  const element = page.locator(selector).first();
  const box = await element.boundingBox();
  if (!box) throw new Error(`Nothing on the page matches ${selector}.`);
  const margin = 16;
  const x = Math.max(0, box.x - margin);
  const y = Math.max(0, box.y - margin);
  const clip = {
    x,
    y,
    width: box.x + box.width + margin - x,
    height: box.y + box.height + margin - y,
  };
  const shown = await page.screenshot({ clip });
  const was = await element.evaluate((e: HTMLElement) => {
    const before = e.style.visibility;
    e.style.visibility = "hidden";
    return before;
  });
  const hidden = await page.screenshot({ clip });
  await element.evaluate((e: HTMLElement, before) => (e.style.visibility = before), was);
  const found = await page.evaluate(
    async ({ a, b }) => {
      // An anonymous function: tsx names a named one with a helper the page doesn't have.
      const [one, two] = (await Promise.all(
        [a, b].map(async (png) => {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode();
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height);
        }),
      )) as [ImageData, ImageData];
      const { width, height } = one;
      const change = new Float32Array(width * height);
      let strongest = 0;
      for (let i = 0; i < change.length; i++) {
        const k = i * 4;
        change[i] = Math.max(
          Math.abs(one.data[k]! - two.data[k]!),
          Math.abs(one.data[k + 1]! - two.data[k + 1]!),
          Math.abs(one.data[k + 2]! - two.data[k + 2]!),
        );
        strongest = Math.max(strongest, change[i]!);
      }
      if (strongest === 0) return null;
      let left = width,
        top = height,
        right = 0,
        bottom = 0;
      for (let i = 0; i < change.length; i++) {
        if (change[i]! < strongest / 2) continue;
        const px = i % width,
          py = Math.floor(i / width);
        left = Math.min(left, px);
        right = Math.max(right, px + 1);
        top = Math.min(top, py);
        bottom = Math.max(bottom, py + 1);
      }
      return { left, top, right, bottom, width };
    },
    { a: shown.toString("base64"), b: hidden.toString("base64") },
  );
  if (!found) throw new Error(`${selector} draws nothing that can be seen.`);
  const perPx = found.width / clip.width;
  return {
    left: x + found.left / perPx,
    top: y + found.top / perPx,
    right: x + found.right / perPx,
    bottom: y + found.bottom / perPx,
  };
}

/** Moves the element along an axis, or sets its size or its side's padding, in px. */
async function apply(page: Page, selector: string, axis: Axis, amount: number) {
  await page
    .locator(selector)
    .first()
    .evaluate(
      (e: HTMLElement, { axis, amount }) => {
        if (axis === "x") e.style.translate = `${amount}px 0px`;
        else if (axis === "y") e.style.translate = `0px ${amount}px`;
        else if (axis === "size") e.style.width = e.style.height = `${amount}px`;
        else {
          const parent = e.parentElement!;
          if (parent.firstElementChild === e) parent.style.paddingLeft = `${amount}px`;
          else parent.style.paddingRight = `${amount}px`;
        }
      },
      { axis, amount },
    );
}

/** What a move along the axis changes: the ink's centre, or its width for a size. */
function reading(ink: Box, axis: Axis): number {
  if (axis === "y") return (ink.top + ink.bottom) / 2;
  if (axis === "size") return ink.right - ink.left;
  return (ink.left + ink.right) / 2;
}

async function containerOf(page: Page, selector: string): Promise<Box> {
  return page
    .locator(selector)
    .first()
    .evaluate((e) => {
      const r = e.parentElement!.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
}

const px = (n: number) => n.toFixed(2);

function edgesToInk(container: Box, ink: Box): string {
  return `left ${px(ink.left - container.left)}  right ${px(container.right - ink.right)}  top ${px(ink.top - container.top)}  bottom ${px(container.bottom - ink.bottom)}`;
}

// ---- Specimens: each pick's case as the picks.md row and its specimen notes say.
// Commissioner Label 14/20 weight 500, Lucide icons 20px stroke 1.8, 44px buttons, on a
// dark surface. The item the pick is about is #item.

type IconOptions = {
  width?: number;
  size?: number;
  viewBox?: string;
  stroke?: number;
  id?: string;
};
const lucide = (
  body: string,
  { width, size = 20, viewBox = "0 0 24 24", stroke = 1.8, id = "item" }: IconOptions = {},
) =>
  `<svg id="${id}" width="${width ?? size}" height="${size}" viewBox="${viewBox}" fill="none" stroke="#fff" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICONS = {
  chevronDown: `<path d="m6 9 6 6 6-6"/>`,
  chevronRight: `<path d="m9 18 6-6-6-6"/>`,
  arrowUpRight: `<path d="M7 7h10v10"/><path d="M7 17 17 7"/>`,
  search: `<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>`,
  pin: `<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>`,
  close: `<path d="M18 6 6 18"/><path d="m6 6 12 12"/>`,
  plus: `<path d="M5 12h14"/><path d="M12 5v14"/>`,
  download: `<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>`,
  moon: `<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>`,
  moonFilled: `<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" fill="#fff"/>`,
  spinner: `<path d="M21 12a9 9 0 1 1-6.219-8.56"/>`,
};
const inStockPill = `<div class="pill"><span id="item">in stock</span></div>`;
const newPill = `<div class="pill"><span id="item" style="letter-spacing:0.04em">NEW</span></div>`;
const arrowAlone = `<div class="square">${lucide(ICONS.arrowUpRight)}</div>`;
const moonAlone = `<div class="square">${lucide(ICONS.moon)}</div>`;
const moonFilledAlone = `<div class="square">${lucide(ICONS.moonFilled)}</div>`;
const roundButton = `<div class="button" style="justify-content:center;min-width:44px;border-radius:22px"><span id="item" class="label">Button</span></div>`;
const filtersCount = `<div class="button" style="gap:8px"><span class="label">Filters</span><span style="display:flex;align-items:center;justify-content:center;height:20px;padding:0 7px;border-radius:10px;background:#087f4f;font:600 12px/16px Commissioner"><span id="item">2</span></span></div>`;

const SPECIMENS: Record<string, string> = {
  // The chevron down, cropped as on the Button board; chat named right, down and up.
  c1: `<div class="button" style="padding:0 12px 0 16px"><span class="label">Sort: Nearest</span>${lucide(ICONS.chevronDown, { width: 16, viewBox: "2.4 0 19.2 24" })}</div>`,
  c2: `<div class="square">${lucide(ICONS.search)}</div>`,
  c3: `<div class="button" style="padding:0 16px 0 12px">${lucide(ICONS.pin)}<span class="label">Get directions</span></div>`,
  "01": `<div class="button" style="padding:0 12px 0 16px"><span class="label">Shop's website</span>${lucide(ICONS.arrowUpRight, { width: 15, viewBox: "3 0 18 24" })}</div>`,
  "02": `<div class="circle"><svg id="item" width="20" height="20" viewBox="0 0 20 20"><path d="M4 2 18 10 4 18Z" fill="#fff"/></svg></div>`,
  "03": `<div class="circle">${lucide(ICONS.chevronRight)}</div>`,
  "04": `<div class="circle" style="width:20px;height:20px;background:#b33"><span id="item" style="font:600 12px/16px Commissioner">3</span></div>`,
  "05": inStockPill,
  "06": newPill,
  "07": `<div class="row"><span id="item" style="width:8px;height:8px;border-radius:50%;background:#3c6"></span><span class="label">In stock</span></div>`,
  "08": `<div class="row" style="width:280px;height:44px;padding:0 12px;box-sizing:border-box;background:#2a2a2a;border-radius:8px">${lucide(ICONS.search)}<span style="font:400 16px/24px Commissioner">Search cards</span></div>`,
  "09": `<div class="row" style="align-items:flex-start">${lucide(ICONS.pin)}<div><div style="font:600 16px/24px Commissioner">Shop name</div><div style="font:400 14px/20px Commissioner;color:#bbb">1234 Main St, Tulsa</div></div></div>`,
  "10": `<div class="row" style="display:inline-flex;gap:4px;height:32px;padding:0 8px 0 12px;border-radius:16px;background:#2a2a2a"><span class="label">Modern</span>${lucide(ICONS.close, { size: 16, stroke: 2.25 })}</div>`,
  "11": `<div class="circle" style="width:36px;height:36px;background:#476"><span id="item" style="font:600 16px/24px Commissioner">R</span></div>`,
  "12": inStockPill,
  "13": newPill,
  // The cell widths on the board were estimated; the sign and the number sit 2px apart.
  "14": `<div style="display:flex;align-items:baseline;gap:2px;font-family:Commissioner;font-weight:600"><span id="item" style="font-size:14px;line-height:20px">$</span><span style="font-size:24px;line-height:32px">12.50</span></div>`,
  "15": arrowAlone,
  "16": arrowAlone,
  "17": `<div class="square">${lucide(ICONS.download)}</div>`,
  "18": `<div class="circle">${lucide(ICONS.plus)}</div>`,
  "19": `<div class="button">${lucide(ICONS.pin)}<span class="label">Get directions</span></div>`,
  "20": `<div class="row" style="gap:16px"><div style="width:40px;height:40px;background:#fff"></div><div id="item" style="width:40px;height:40px;border-radius:50%;background:#fff"></div></div>`,
  "21": `<div class="row" style="align-items:flex-start;width:220px"><span id="item" style="flex-shrink:0;width:18px;height:18px;box-sizing:border-box;border:1.5px solid #fff;border-radius:4px"></span><span class="label" style="white-space:normal">Only printings in stock at shops near me</span></div>`,
  // The cell widths on the board were estimated; a 63 by 88 grey box stands for the card image.
  "22": `<div class="row" style="align-items:flex-start;gap:12px"><div style="width:63px;height:88px;border-radius:4px;background:#555"></div><div id="item" style="font:600 20px/24px Texturina">Lightning Bolt</div></div>`,
  "23": `<div style="display:flex;flex-direction:column;align-items:flex-start;gap:12px"><div id="item" style="font:600 24px/28px Texturina">Shops near you</div><div class="button" style="border-radius:22px"><span class="label">See all shops</span></div></div>`,
  "24": filtersCount,
  "25": filtersCount,
  "26": `<div class="square">${lucide(ICONS.search)}</div>`,
  // The loader arc's box is cropped to 21 wide, as on the Button board.
  "27": `<div class="button" style="width:110px;justify-content:center;padding:0 16px 0 12px">${lucide(ICONS.spinner, { width: 21, viewBox: "-0.6 0 25.2 24" })}<span class="label">Saving…</span></div>`,
  "30": moonAlone,
  "31": moonAlone,
  "32": moonFilledAlone,
  "33": moonFilledAlone,
  "34": roundButton,
  "35": roundButton,
  // The phone's bottom bar: the price block and the button centred on each other, the
  // button's arrow 1px down as pick 01 has it.
  "36": `<div class="row" style="width:375px;box-sizing:border-box;justify-content:space-between;gap:16px;padding:12px 16px;border-top:1px solid #333"><div style="display:flex;flex-direction:column;gap:4px"><div style="font:600 16px/24px Commissioner">$4.99</div><div style="font:400 13px/18px Commissioner;color:#bbb">Lowest nearby</div></div><div id="item" class="button" style="padding:0 12px 0 16px"><span class="label">Go to shop</span><span style="position:relative;top:1px">${lucide(ICONS.arrowUpRight, { width: 15, viewBox: "3 0 18 24", id: "arrow" })}</span></div></div>`,
};

// ---- Commands

function ruleCommand(
  file: PicksFile,
  values: Record<string, string | string[] | boolean | undefined>,
) {
  const axis = axisSchema.parse(values.axis);
  const features: Features = {
    mark: values.mark as string | undefined,
    traits: ((values.trait as string[] | undefined) ?? []).flatMap((t) => t.split(",")),
    setting: values.setting as string | undefined,
  };
  const found = findRule(file, features, axis);
  if (found.kind === "rule") {
    const { rule } = found;
    console.log(`rule: ${rule.id} (when ${describeWhen(rule)})`);
    console.log(
      describeAnswer(rule) +
        (rule.axis === "x" || rule.axis === "y" ? " (plus is down or right)" : ""),
    );
    if (rule.note) console.log(`note: ${rule.note}`);
    const behind = idsOf(picksBehind(file, rule));
    console.log(`picks behind it: ${behind}`);
    return 0;
  }
  console.log(
    found.kind === "tie" ? `tie between ${idsOf(found.rules)}: ask Ronny` : "no rule: ask Ronny",
  );
  const listed = found.kind === "tie" ? found.rules : found.nearest;
  if (found.kind === "no rule" && listed.length) console.log("nearest rules:");
  for (const rule of listed)
    console.log(`  ${rule.id}: when ${describeWhen(rule)}; ${describeAnswer(rule)}`);
  return 1;
}

async function picksCommand(file: PicksFile) {
  const { browser, page } = await launch({ density: SCALE, width: 900, height: 600 });
  let failed = 0;
  console.log(
    "id   axis     pick              rule                                     says  ink moved",
  );
  try {
    for (const pick of file.picks) {
      const found = findRule(file, pick.features, pick.axis);
      const head =
        `${pick.id.padEnd(4)} ${pick.axis.padEnd(8)} ${String(pick.pick).padStart(3)}`.padEnd(30);
      if (found.kind !== "rule") {
        failed++;
        console.log(
          `${head} ${found.kind === "tie" ? `tie: ${idsOf(found.rules)}` : "no rule"}  FAIL`,
        );
        continue;
      }
      const { rule } = found;
      const says = resultOf(rule, pick.given);
      const plain = plainOf(rule, pick.given);
      const problems: string[] = [];
      if (says !== pick.pick) problems.push(`rule says ${says}`);
      const specimen = SPECIMENS[pick.id];
      let moved = "no specimen";
      if (specimen === undefined) problems.push(`add pick ${pick.id}'s specimen to SPECIMENS`);
      else {
        await render(page, specimen);
        await apply(page, "#item", pick.axis, plain);
        const before = reading(await inkOf(page, "#item"), pick.axis);
        await apply(page, "#item", pick.axis, says);
        const shift = reading(await inkOf(page, "#item"), pick.axis) - before;
        moved = signed(shift, 2) + (plain === 0 ? "" : ` (from ${plain})`);
        if (Math.abs(shift - (says - plain)) > TOLERANCE_PX)
          problems.push(`ink moved ${shift.toFixed(2)}, not ${says - plain}`);
      }
      if (problems.length) failed++;
      console.log(
        `${head} ${rule.id.padEnd(40)} ${String(says).padStart(3)}  ${moved.padEnd(16)} ${problems.length ? `FAIL: ${problems.join("; ")}` : "ok"}`,
      );
    }
  } finally {
    await browser.close();
  }
  console.log(`\n${file.picks.length} picks, ${file.rules.length} rules, ${failed} failing.`);
  console.log("picks behind each rule:");
  for (const rule of file.rules) {
    const behind = picksBehind(file, rule).map((p) => p.id);
    console.log(
      `  ${String(behind.length).padStart(2)}  ${rule.id.padEnd(40)} ${behind.join(", ")}`,
    );
  }
  return failed ? 1 : 0;
}

async function openSnippet(path: string, selector: string) {
  const launched = await launch({ density: SCALE, width: 1600, height: 900 });
  try {
    await render(launched.page, readFileSync(path, "utf8"));
    const display = await launched.page
      .locator(selector)
      .first()
      .evaluate((e) => getComputedStyle(e).display, null, { timeout: 2000 });
    if (display === "inline")
      throw new Error(
        `${selector} is inline, so a translate won't move it: select a block, inline-block or flex item.`,
      );
  } catch (e) {
    await launched.browser.close();
    throw e;
  }
  return launched;
}

async function measureCommand(path: string, selector: string) {
  const { browser, page } = await openSnippet(path, selector);
  try {
    const ink = await inkOf(page, selector);
    const box = await containerOf(page, selector);
    console.log(`ink: ${px(ink.right - ink.left)} wide, ${px(ink.bottom - ink.top)} high`);
    console.log(`container: ${px(box.right - box.left)} wide, ${px(box.bottom - box.top)} high`);
    console.log(`edge to ink: ${edgesToInk(box, ink)}`);
    const dx = (ink.left + ink.right) / 2 - (box.left + box.right) / 2;
    const dy = (ink.top + ink.bottom) / 2 - (box.top + box.bottom) / 2;
    console.log(
      `ink centre from container centre: x ${signed(dx, 2)}  y ${signed(dy, 2)} (plus is down or right)`,
    );
  } finally {
    await browser.close();
  }
}

async function rowsCommand(
  path: string,
  selector: string,
  axis: "x" | "y",
  range: string,
  half: boolean,
  out = join(tmpdir(), `optical-rows-${Date.now()}.png`),
) {
  const bounds = /^(-?\d+)\.\.(-?\d+)$/.exec(range);
  if (!bounds || Number(bounds[1]) > Number(bounds[2]))
    throw new Error(`--steps takes a range like -2..2, not ${range}.`);
  const step = half ? 0.5 : 1;
  const steps: number[] = [];
  for (let s = Number(bounds[1]); s <= Number(bounds[2]); s += step) steps.push(s);
  if (!steps.includes(0)) throw new Error("--steps must include 0, the plain-centring version.");

  const { browser, page } = await openSnippet(path, selector);
  try {
    const box = await containerOf(page, selector);
    const margin = 8;
    const clip = {
      x: box.left - margin,
      y: box.top - margin,
      width: box.right - box.left + 2 * margin,
      height: box.bottom - box.top + 2 * margin,
    };
    const versions = [];
    for (const [i, s] of steps.entries()) {
      await apply(page, selector, axis, s);
      versions.push({
        letter: String.fromCharCode(65 + i),
        step: s,
        image: (await page.screenshot({ clip })).toString("base64"),
        ink: await inkOf(page, selector),
      });
    }
    // Each version at 4x, on one row, its letter and step under it.
    const cells = versions
      .map(
        (v) =>
          `<figure><img src="data:image/png;base64,${v.image}" style="width:${clip.width * 4}px"><figcaption><b>${v.letter}</b> ${v.step === 0 ? "0 · maths" : `${signed(v.step, half ? 1 : 0)}px`}</figcaption></figure>`,
      )
      .join("");
    await page.setContent(`<!doctype html><style>${PAGE_STYLE}
body{display:flex;gap:24px;width:max-content;align-items:flex-start}figure{margin:0}img{display:block;outline:1px solid #333}
figcaption{margin-top:8px;font:500 32px/40px Commissioner;color:#ccc}b{color:#fff;margin-right:8px}</style>${cells}`);
    writeFileSync(out, await page.locator("body").screenshot({ scale: "css" }));
    console.log(out);
    console.log(
      `${axis === "x" ? "horizontal" : "vertical"} steps of ${step}px; edge to ink, in px:`,
    );
    for (const v of versions)
      console.log(
        `${v.letter} ${(v.step === 0 ? "0 · maths" : signed(v.step, half ? 1 : 0)).padEnd(10)} ${edgesToInk(box, v.ink)}`,
      );
  } finally {
    await browser.close();
  }
}

const USAGE = `Usage:
  npm run optical:align -- rule [--mark <mark>] --trait <trait,...> --setting <setting> --axis x|y|size|padding
  npm run optical:align -- picks
  npm run optical:align -- rows <file.html> --selector <css> --axis x|y [--steps=-2..2] [--half] [--out <file.png>]
  npm run optical:align -- measure <file.html> --selector <css>`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      mark: { type: "string" },
      trait: { type: "string", multiple: true },
      setting: { type: "string" },
      axis: { type: "string" },
      selector: { type: "string" },
      steps: { type: "string", default: "-2..2" },
      half: { type: "boolean", default: false },
      out: { type: "string" },
    },
  });
  const [command, path] = positionals;
  const file = loadPicks();
  if (command === "rule") return ruleCommand(file, values);
  if (command === "picks") return picksCommand(file);
  if ((command === "rows" || command === "measure") && path && values.selector) {
    if (command === "measure") return measureCommand(path, values.selector).then(() => 0);
    if (values.axis !== "x" && values.axis !== "y")
      throw new Error("rows takes --axis x or --axis y.");
    return rowsCommand(
      path,
      values.selector,
      values.axis,
      values.steps,
      values.half,
      values.out,
    ).then(() => 0);
  }
  console.error(USAGE);
  return 2;
}

if (process.argv[1]?.endsWith("optical-alignment.ts")) {
  process.exitCode = await main().catch((e: Error) => {
    console.error(e.message);
    return 1;
  });
}
