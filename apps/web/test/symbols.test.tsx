import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DRAWN, ManaCost, symbolFile, Symbols } from "../components/ui/card-modal/symbols";

const folder = new URL("../public/card-symbols/", import.meta.url);

it("has a picture for every symbol it says it can draw, and no others", () => {
  const files = readdirSync(folder);
  expect(files.toSorted()).toEqual([...DRAWN].map(symbolFile).toSorted());
  for (const file of files) expect(readFileSync(new URL(file, folder), "utf8")).toMatch(/^<svg/);
});

it("draws the symbols in a text, and spells out one it has no picture for", () => {
  const html = renderToStaticMarkup(<Symbols text="{T}, Pay {B/G/P}: Add {NEW}." />);
  expect(html).toContain('src="/card-symbols/T.svg" alt="T"');
  expect(html).toContain('src="/card-symbols/BGP.svg" alt="B/G/P"');
  expect(html).toContain(">NEW</span>.");
  expect(html.match(/<img/g)).toHaveLength(2);
});

it("keeps a split card's two costs apart", () => {
  const text = renderToStaticMarkup(<ManaCost cost="{R} // {1}{U}" />);
  expect(text).toMatch(/R\.svg.*\/\/<\/span>.*1\.svg.*U\.svg/);
});
