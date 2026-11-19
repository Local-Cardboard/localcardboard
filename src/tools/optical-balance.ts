// Whether an icon beside a label looks evenly spaced, not just measures evenly
// (Emil Kowalski's ui-polish, "Align by eye, not by math"). A Lucide icon sits in
// a square box, and each glyph leaves a different empty margin inside it: a
// chevron's is nearly three times a map pin's. So the box is cropped to the
// drawing, and the icon's side of the button is padded one spacing step less than
// the label's side. DESIGN.md, "Icons", states the rule; this checks it.

// The visible margin between the drawing and the edge of its box, as a share of
// the icon's height: 2 to 3px for a 20px icon.
const MARGIN_MIN = 0.1;
const MARGIN_MAX = 0.15;
// How far off centre the drawing may sit in its box, in px.
const CENTRE_TOLERANCE_PX = 0.25;
// DESIGN.md, "Spacing system".
const SPACING_STEPS = [1, 2, 3, 4, 6, 8, 12];

type Extent = { min: number; max: number };

function grow(extent: Extent, x: number): void {
  extent.min = Math.min(extent.min, x);
  extent.max = Math.max(extent.max, x);
}

function numbersIn(text: string): number[] {
  return [...text.matchAll(/-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/gi)].map((match) => Number(match[0]));
}

// The x of every point an SVG path's outline passes through, curves and arcs
// sampled finely enough for a whole-pixel answer.
function pathExtentX(d: string, extent: Extent): void {
  const commands = [...d.matchAll(/([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g)];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let lastControlX = 0;
  let lastControlY = 0;
  let previous = "";
  const steps = 32;

  const cubic = (x1: number, x2: number, y2: number, ex: number, ey: number) => {
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const u = 1 - t;
      grow(extent, u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex);
    }
    lastControlX = x2;
    lastControlY = y2;
    x = ex;
    y = ey;
  };
  const quadratic = (x1: number, y1: number, ex: number, ey: number) => {
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const u = 1 - t;
      grow(extent, u * u * x + 2 * u * t * x1 + t * t * ex);
    }
    lastControlX = x1;
    lastControlY = y1;
    x = ex;
    y = ey;
  };
  const arc = (
    rx: number,
    ry: number,
    rotation: number,
    large: number,
    sweep: number,
    ex: number,
    ey: number,
  ) => {
    // SVG's endpoint-to-centre conversion (SVG 1.1, appendix F.6.5).
    const phi = (rotation * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const dx = (x - ex) / 2;
    const dy = (y - ey) / 2;
    const x1p = cos * dx + sin * dy;
    const y1p = -sin * dx + cos * dy;
    let rxa = Math.abs(rx);
    let rya = Math.abs(ry);
    const scale = (x1p * x1p) / (rxa * rxa) + (y1p * y1p) / (rya * rya);
    if (scale > 1) {
      rxa *= Math.sqrt(scale);
      rya *= Math.sqrt(scale);
    }
    const numerator = rxa * rxa * rya * rya - rxa * rxa * y1p * y1p - rya * rya * x1p * x1p;
    const denominator = rxa * rxa * y1p * y1p + rya * rya * x1p * x1p;
    const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, numerator / denominator));
    const cxp = (factor * rxa * y1p) / rya;
    const cyp = (-factor * rya * x1p) / rxa;
    const cx = cos * cxp - sin * cyp + (x + ex) / 2;
    const angle = (ux: number, uy: number, vx: number, vy: number) =>
      Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const start = angle(1, 0, (x1p - cxp) / rxa, (y1p - cyp) / rya);
    let delta = angle((x1p - cxp) / rxa, (y1p - cyp) / rya, (-x1p - cxp) / rxa, (-y1p - cyp) / rya);
    if (!sweep && delta > 0) delta -= 2 * Math.PI;
    if (sweep && delta < 0) delta += 2 * Math.PI;
    for (let i = 1; i <= steps; i++) {
      const theta = start + (delta * i) / steps;
      grow(extent, cx + rxa * Math.cos(theta) * cos - rya * Math.sin(theta) * sin);
    }
    x = ex;
    y = ey;
  };

  for (const [, letter = "", body = ""] of commands) {
    const relative = letter === letter.toLowerCase();
    const values = numbersIn(body);
    const ox = () => (relative ? x : 0);
    const oy = () => (relative ? y : 0);
    switch (letter.toUpperCase()) {
      case "M":
      case "L":
        for (let i = 0; i + 1 < values.length; i += 2) {
          x = (values[i] ?? 0) + ox();
          y = (values[i + 1] ?? 0) + oy();
          grow(extent, x);
          if (i === 0 && letter.toUpperCase() === "M") {
            startX = x;
            startY = y;
          }
        }
        break;
      case "H":
        for (const value of values) {
          x = value + ox();
          grow(extent, x);
        }
        break;
      case "V":
        for (const value of values) y = value + oy();
        break;
      case "C":
        for (let i = 0; i + 5 < values.length; i += 6) {
          const [x1, , x2, y2, ex, ey] = values.slice(i, i + 6) as [
            number,
            number,
            number,
            number,
            number,
            number,
          ];
          cubic(x1 + ox(), x2 + ox(), y2 + oy(), ex + ox(), ey + oy());
        }
        break;
      case "S":
        for (let i = 0; i + 3 < values.length; i += 4) {
          const [x2, y2, ex, ey] = values.slice(i, i + 4) as [number, number, number, number];
          const smooth = /[CcSs]/.test(previous);
          cubic(smooth ? 2 * x - lastControlX : x, x2 + ox(), y2 + oy(), ex + ox(), ey + oy());
          previous = "S";
        }
        break;
      case "Q":
        for (let i = 0; i + 3 < values.length; i += 4) {
          const [x1, y1, ex, ey] = values.slice(i, i + 4) as [number, number, number, number];
          quadratic(x1 + ox(), y1 + oy(), ex + ox(), ey + oy());
        }
        break;
      case "T":
        for (let i = 0; i + 1 < values.length; i += 2) {
          const smooth = /[QqTt]/.test(previous);
          quadratic(
            smooth ? 2 * x - lastControlX : x,
            smooth ? 2 * y - lastControlY : y,
            (values[i] ?? 0) + ox(),
            (values[i + 1] ?? 0) + oy(),
          );
          previous = "T";
        }
        break;
      case "A":
        for (let i = 0; i + 6 < values.length; i += 7) {
          const [rx, ry, rotation, large, sweep, ex, ey] = values.slice(i, i + 7) as [
            number,
            number,
            number,
            number,
            number,
            number,
            number,
          ];
          arc(rx, ry, rotation, large, sweep, ex + ox(), ey + oy());
        }
        break;
      case "Z":
        x = startX;
        y = startY;
        break;
    }
    previous = letter;
  }
}

function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}=(?:"([^"]*)"|\\{?'([^']*)'\\}?)`)
    .exec(tag)
    ?.slice(1)
    .find((v) => v !== undefined);
}

function strokeWidthOf(tag: string, fallback: number): number {
  const value = attribute(tag, "strokeWidth") ?? attribute(tag, "stroke-width");
  return value === undefined ? fallback : Number(value);
}

export type IconBox = {
  widthPx: number;
  heightPx: number;
  viewBox: [number, number, number, number];
  /** The drawing's left and right edges, stroke included, in viewBox units. */
  ink: Extent;
};

/** Reads an `<svg>` element, from Paper's get_jsx or plain HTML. */
export function readIcon(svg: string): IconBox {
  const open = /<svg\b[^>]*>/.exec(svg)?.[0];
  if (!open) throw new Error("No <svg> element found.");
  const viewBox = numbersIn(attribute(open, "viewBox") ?? "0 0 24 24") as [
    number,
    number,
    number,
    number,
  ];
  // A style's size wins over the attribute's, as in the browser.
  const styleSize = (name: string) =>
    /'?(\d+(?:\.\d+)?)px'?/.exec(styleValue(open, name) ?? "")?.[1];
  const heightPx = Number(styleSize("height") ?? attribute(open, "height") ?? viewBox[3]);
  const widthPx = Number(styleSize("width") ?? attribute(open, "width") ?? viewBox[2]);
  const svgStroke = strokeWidthOf(open, 2);
  const extent: Extent = { min: Infinity, max: -Infinity };

  for (const [tag = ""] of svg.matchAll(
    /<(path|circle|ellipse|line|rect|polyline|polygon)\b[^>]*>/g,
  )) {
    const stroke = strokeWidthOf(tag, svgStroke);
    const shape: Extent = { min: Infinity, max: -Infinity };
    const number = (name: string) => Number(attribute(tag, name) ?? 0);
    if (tag.startsWith("<path")) pathExtentX(attribute(tag, "d") ?? "", shape);
    else if (tag.startsWith("<circle")) {
      grow(shape, number("cx") - number("r"));
      grow(shape, number("cx") + number("r"));
    } else if (tag.startsWith("<ellipse")) {
      grow(shape, number("cx") - number("rx"));
      grow(shape, number("cx") + number("rx"));
    } else if (tag.startsWith("<line")) {
      grow(shape, number("x1"));
      grow(shape, number("x2"));
    } else if (tag.startsWith("<rect")) {
      grow(shape, number("x"));
      grow(shape, number("x") + number("width"));
    } else {
      const points = numbersIn(attribute(tag, "points") ?? "");
      for (let i = 0; i < points.length; i += 2) grow(shape, points[i] ?? 0);
    }
    if (shape.min <= shape.max) {
      grow(extent, shape.min - stroke / 2);
      grow(extent, shape.max + stroke / 2);
    }
  }
  if (extent.min > extent.max) throw new Error("The <svg> draws nothing.");
  return { widthPx, heightPx, viewBox, ink: extent };
}

/**
 * The visible margins left and right of the drawing, in px. An SVG keeps its
 * drawing's shape: it scales the viewBox to fit the box and centres it, so a box
 * wider than the viewBox adds its spare width to both margins.
 */
export function iconMargins(icon: IconBox): { left: number; right: number } {
  const [x, , width, height] = icon.viewBox;
  const pxPerUnit = Math.min(icon.widthPx / width, icon.heightPx / height);
  const spare = (icon.widthPx - width * pxPerUnit) / 2;
  return {
    left: spare + (icon.ink.min - x) * pxPerUnit,
    right: spare + (x + width - icon.ink.max) * pxPerUnit,
  };
}

/** The narrowest whole-px box that gives the drawing the smallest allowed margin, centred on it. */
export function croppedBox(icon: IconBox): { width: number; viewBox: string } {
  const unitsPerPx = icon.viewBox[3] / icon.heightPx;
  const inkPx = (icon.ink.max - icon.ink.min) / unitsPerPx;
  const width = Math.ceil(inkPx + 2 * MARGIN_MIN * icon.heightPx - 1e-9);
  const viewBoxWidth = width * unitsPerPx;
  const x = (icon.ink.min + icon.ink.max) / 2 - viewBoxWidth / 2;
  const round = (value: number) => Number(value.toFixed(3));
  return {
    width,
    viewBox: `${round(x)} ${icon.viewBox[1]} ${round(viewBoxWidth)} ${icon.viewBox[3]}`,
  };
}

function spacingStep(value: string | undefined): number | undefined {
  const step = /var\(--spacing-(\d+)\)/.exec(value ?? "")?.[1];
  return step === undefined ? undefined : Number(step);
}

function styleValue(style: string, name: string): string | undefined {
  return new RegExp(`\\b${name}: '([^']*)'`).exec(style)?.[1];
}

/**
 * Checks one button with a label and an icon, given Paper's get_jsx of the
 * button itself (the element whose children are the icon and the label).
 * Returns what is wrong; an empty list means it is balanced.
 */
export function checkIconButton(jsx: string): string[] {
  const problems: string[] = [];
  const root = /<div\b[^>]*style=\{\{([^}]*)\}\}[^>]*>/.exec(jsx);
  const svgAt = jsx.indexOf("<svg");
  if (!root || svgAt < 0)
    return ["Pass the get_jsx of a button whose children are an icon and a label."];

  const icon = readIcon(jsx.slice(svgAt));
  const { left, right } = iconMargins(icon);
  const low = MARGIN_MIN * icon.heightPx;
  const high = MARGIN_MAX * icon.heightPx;
  const fix = croppedBox(icon);
  const fixText = `crop it: width="${fix.width}" viewBox="${fix.viewBox}"`;
  for (const [side, margin] of [
    ["left", left],
    ["right", right],
  ] as const) {
    if (margin < low - 0.01 || margin > high + 0.01) {
      problems.push(
        `The icon's ${side} margin is ${margin.toFixed(2)}px; a ${icon.heightPx}px icon needs ${low}-${high}px. ${fixText}.`,
      );
    }
  }
  if (Math.abs(left - right) > CENTRE_TOLERANCE_PX) {
    problems.push(
      `The drawing is off centre in its box (${left.toFixed(2)}px left, ${right.toFixed(2)}px right); ${fixText}.`,
    );
  }

  const style = root[1] ?? "";
  const inline = styleValue(style, "paddingInline") ?? styleValue(style, "padding");
  const leftPad = spacingStep(styleValue(style, "paddingLeft") ?? inline);
  const rightPad = spacingStep(styleValue(style, "paddingRight") ?? inline);
  const firstChildAt = jsx.indexOf("<", root.index + root[0].length);
  const iconFirst = firstChildAt === svgAt;
  const [iconPad, labelPad, iconSide] = iconFirst
    ? [leftPad, rightPad, "left"]
    : [rightPad, leftPad, "right"];
  if (iconPad === undefined || labelPad === undefined) {
    problems.push("Both side paddings must be spacing tokens (var(--spacing-N)).");
  } else {
    const expected = SPACING_STEPS[SPACING_STEPS.indexOf(labelPad) - 1];
    if (iconPad !== expected) {
      problems.push(
        `The icon side (${iconSide}) is padded --spacing-${iconPad}; one step below the label side's --spacing-${labelPad} is --spacing-${expected}.`,
      );
    }
  }
  return problems;
}

/**
 * Finds every button with an icon and a label in Paper's get_jsx of a card or a
 * whole board: an element whose direct children are one <svg> and one or more
 * labels (an element holding only text). An absolutely placed child, such as a
 * tap-area outline or a measuring mark, is drawn on top and doesn't count either
 * way; any other child means the element is not a button. Returns each one's
 * node id and its own get_jsx.
 */
export function iconButtonsIn(jsx: string): { id: string; jsx: string }[] {
  type Kind = "svg" | "label" | "overlay" | "other";
  type Open = {
    name: string;
    start: number;
    id: string;
    overlay: boolean;
    text: boolean;
    children: Kind[];
  };
  const stack: Open[] = [];
  const found: { id: string; jsx: string }[] = [];
  const isOverlay = (tag: string) => /\bposition: 'absolute'/.test(tag);
  let textFrom = 0;
  for (const match of jsx.matchAll(/<(\/?)([a-zA-Z]+)\b(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g)) {
    const [tag, closing, name = "", selfClosing] = match;
    const at = match.index ?? 0;
    const top = stack.at(-1);
    if (top && jsx.slice(textFrom, at).trim() !== "") top.text = true;
    textFrom = at + tag.length;
    if (closing) {
      const element = stack.pop();
      if (!element) continue;
      const kind: Kind = element.overlay
        ? "overlay"
        : element.name === "svg"
          ? "svg"
          : element.text && element.children.length === 0
            ? "label"
            : "other";
      stack.at(-1)?.children.push(kind);
      const count = (wanted: Kind) => element.children.filter((child) => child === wanted).length;
      if (
        element.name === "div" &&
        count("svg") === 1 &&
        count("label") > 0 &&
        count("other") === 0
      ) {
        found.push({ id: element.id, jsx: jsx.slice(element.start, at + tag.length) });
      }
      continue;
    }
    if (selfClosing) {
      top?.children.push(isOverlay(tag) ? "overlay" : "other");
      continue;
    }
    stack.push({
      name,
      start: at,
      id: /\bid="([^"]*)"/.exec(tag)?.[1] ?? "?",
      overlay: isOverlay(tag),
      text: false,
      children: [],
    });
  }
  return found;
}
