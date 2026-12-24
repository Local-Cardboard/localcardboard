import { dirname, join } from "node:path";
import type { Metadata } from "next";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Next compiles a font call away, so the real function only throws.
vi.mock("next/font/local", () => ({ default: () => ({ variable: "font" }) }));

type Title = Metadata["title"];
type Address = { params: Promise<object>; searchParams: Promise<Record<string, string>> };
type Part = {
  metadata?: Metadata;
  generateMetadata?: (address: Address) => Metadata | Promise<Metadata>;
};

declare global {
  interface ImportMeta {
    /** Vite's: each file that fits, by its path, with a function that loads it. */
    glob<Module>(pattern: string): Record<string, () => Promise<Module>>;
  }
}

const APP = "../../app/";
const QUERIES: Record<string, string>[] = [
  {},
  { q: "" },
  { q: "<title>Lightning Bolt</title>", mode: "live" },
  { q: "x".repeat(5_000), title: "Another title" },
];

/** The title a browser tab shows: the last one set from the root layout down to the page. */
async function titleOf(parts: Part[], searchParams: Record<string, string>) {
  let shown: string | undefined;
  let template: string | undefined;
  for (const part of parts) {
    const address = { params: Promise.resolve({}), searchParams: Promise.resolve(searchParams) };
    const title: Title = ((await part.generateMetadata?.(address)) ?? part.metadata)?.title;
    if (title === undefined) continue;
    const around = template;
    const put = (text: string) => around?.replace("%s", text) ?? text;
    if (title === null || typeof title === "string") {
      shown = title === null ? undefined : put(title);
      template = undefined;
    } else {
      if ("absolute" in title) shown = title.absolute;
      else if ("default" in title) shown = put(title.default);
      template = "template" in title ? (title.template ?? undefined) : undefined;
    }
  }
  return shown;
}

describe("the website's pages", { timeout: 60_000 }, () => {
  const pages = import.meta.glob<Part>("../../app/**/page.tsx");
  const layouts = import.meta.glob<Part>("../../app/**/layout.tsx");
  const [missing] = Object.values(
    import.meta.glob<Part & { default: FunctionComponent }>("../../app/not-found.tsx"),
  );
  const addresses = Object.keys(pages).map((path) => path.slice(APP.length));

  // Bug: the tab showed the bare address (#1103).
  it.each([...addresses, "a page that isn't there"])(
    "%s is titled Local Cardboard",
    async (page) => {
      expect(addresses).toContain("page.tsx");
      // An address with no page gets the root layout alone, around the page for a missing one.
      const load = pages[APP + page] ?? missing;
      const folders = pages[APP + page] ? dirname(page).split("/") : [];
      const paths = ["", ...folders].map(
        (_, n) => APP + join(...folders.slice(0, n), "layout.tsx"),
      );
      const loads = [...[...new Set(paths)].map((path) => layouts[path]), load];
      const parts = await Promise.all(loads.flatMap((one) => (one ? [one()] : [])));
      for (const query of QUERIES)
        expect(await titleOf(parts, query)).toEqual(expect.stringContaining("Local Cardboard"));
    },
  );

  // Next's own page for a missing address draws a title of its own beside the layout's.
  it("have one title, also when the page isn't there", async () => {
    const { default: Missing } = await missing!();
    expect(renderToStaticMarkup(createElement(Missing))).not.toContain("<title");
  });
});
