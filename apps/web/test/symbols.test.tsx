import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import symbolData from "../components/ui/card-modal/symbol-data.json";
import { DRAWN, ManaCost, symbolFile, Symbols } from "../components/ui/card-modal/symbols";

const folder = new URL("../public/card-symbols/", import.meta.url);

function parseSvg(svg: string) {
  const trimmed = svg.trim();
  const vb = /viewBox=["']([^"']+)["']/.exec(trimmed)![1]!.split(/\s+/).map(Number);
  expect(vb.slice(0, 2)).toEqual([0, 0]);
  const inner = trimmed.replace(/^<svg\b[^>]*>/, "").replace(/<\/svg>$/, "");
  const parseAttrs = (str: string) => {
    const out: Record<string, string> = {};
    for (const match of str.matchAll(/([a-zA-Z0-9:-]+)=(?:"([^"]*)"|'([^']*)')/g)) {
      if (match[1] === "id") continue;
      out[match[1]!] = match[2] ?? match[3]!;
    }
    return out;
  };
  let group: Record<string, string> | undefined;
  let body = inner;
  const gMatch = /^<g\b([^>]*)>([\s\S]*)<\/g>$/.exec(inner);
  if (gMatch) {
    const ga = parseAttrs(gMatch[1]!);
    group = {};
    if (ga.fill !== undefined) group.fill = ga.fill;
    if (ga["fill-rule"] !== undefined) group.fillRule = ga["fill-rule"];
    if (ga.opacity !== undefined) group.opacity = ga.opacity;
    if (ga.stroke !== undefined) group.stroke = ga.stroke;
    if (ga.transform !== undefined) group.transform = ga.transform;
    body = gMatch[2]!;
  }
  const shapes: string[][] = [];
  for (const match of body.matchAll(/<(circle|path)\b([^>]*?)\/>/g)) {
    const [, tag, attrStr] = match;
    const attrs = parseAttrs(attrStr!);
    if (tag === "circle") {
      shapes.push(["c", attrs.cx!, attrs.cy!, attrs.r!, attrs.fill!]);
    } else {
      const tuple = ["p", attrs.d!];
      if (attrs.fill !== undefined || attrs["fill-rule"] !== undefined)
        tuple.push(attrs.fill ?? "");
      if (attrs["fill-rule"] !== undefined) tuple.push(attrs["fill-rule"]);
      shapes.push(tuple);
    }
  }
  expect(body.replace(/<(circle|path)\b[^>]*?\/>/g, "").trim()).toBe("");
  return { w: vb[2], h: vb[3], ...(group ? { g: group } : {}), s: shapes };
}

it("has a picture for every symbol it says it can draw, and matches the inlined data", () => {
  const files = readdirSync(folder).toSorted();
  expect(files).toEqual([...DRAWN].map(symbolFile).toSorted());
  const expected: Record<string, unknown> = {};
  for (const file of files) {
    const svg = readFileSync(new URL(file, folder), "utf8");
    expect(svg).toMatch(/^<svg/);
    expected[file] = parseSvg(svg);
  }
  expect(symbolData).toEqual(expected);
});

it("draws the symbols inline with explicit dimensions, and spells out unknown ones", () => {
  const html = renderToStaticMarkup(<Symbols text="{T}, Pay {B/G/P}: Add {NEW}." />);
  expect(html).toContain('role="img" aria-label="T" viewBox="0 0 100 100" width="18" height="18"');
  expect(html).toContain(
    'role="img" aria-label="B/G/P" viewBox="0 0 100 100" width="18" height="18"',
  );
  expect(html).toContain(">NEW</span>.");
  expect(html.match(/<svg\b/g)).toHaveLength(2);
  expect(html).not.toContain("<img");
});

it("scales non-square symbols proportionally so layout never shifts", () => {
  const html = renderToStaticMarkup(<Symbols text="{100} {1000000} {PW}" />);
  expect(html).toContain('aria-label="100" viewBox="0 0 28 15" width="34" height="18"');
  expect(html).toContain('aria-label="1000000" viewBox="0 0 76 15" width="91" height="18"');
  expect(html).toContain('aria-label="PW" viewBox="0 0 54 100" width="10" height="18"');
});

it("keeps a split card's two costs apart", () => {
  const text = renderToStaticMarkup(<ManaCost cost="{R} // {1}{U}" />);
  expect(text).toMatch(
    /aria-label="R"[^>]*width="22" height="22".*\/\/<\/span>.*aria-label="1".*aria-label="U"/,
  );
});
