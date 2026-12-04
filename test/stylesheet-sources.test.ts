import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type PluginCreator } from "postcss";
import { describe, expect, it } from "vitest";

const GLOBALS = resolve("src/app/globals.css");
const SITE_CLASS = "font-sans";
const TEST_ONLY_CLASS = "rotate-17";

const { default: config } = (await import(resolve("postcss.config.mjs"))) as {
  default: { plugins: Record<string, object> };
};
const plugins = await Promise.all(
  Object.entries(config.plugins).map(async ([name, options]) => {
    const { default: plugin } = (await import(name)) as { default: PluginCreator<object> };
    return plugin(options);
  }),
);

async function selectors(css: string): Promise<string[]> {
  const { root } = await postcss(plugins).process(css, { from: GLOBALS });
  const found: string[] = [];
  root.walkRules((rule) => {
    found.push(rule.selector);
  });
  return found;
}

const globals = readFileSync(GLOBALS, "utf8");
const stylesheet = await selectors(globals);

// Whether `@layer ui-sdk;` comes before Tailwind's import, so the layer ui-sdk's behaviours
// add their CSS to is declared first and every later layer wins over it.
function declaresUiSdkLayerFirst(css: string): boolean {
  const statements = postcss.parse(css).nodes;
  const at = (found: (node: (typeof statements)[number]) => boolean) => statements.findIndex(found);
  const layer = at(
    (node) =>
      node.type === "atrule" && node.name === "layer" && node.params === "ui-sdk" && !node.nodes,
  );
  const tailwind = at(
    (node) =>
      node.type === "atrule" && node.name === "import" && /^"tailwindcss"/.test(node.params),
  );
  return layer !== -1 && tailwind !== -1 && layer < tailwind;
}

// ui-sdk's default look styles parts by data-slot name, as shadcn's components do, so it
// stays out (decision 89): no stylesheet or module may load it.
const UI_SDK_LOOK = /["']@ui-sdk\/(?:react|core)\/web\.css["']/;

describe("the site's stylesheet", () => {
  it("has the classes the site's code uses", () => {
    expect(stylesheet).toContain(`.${SITE_CLASS}`);
  });

  it("leaves out a class written only in a test", () => {
    expect(stylesheet).not.toContain(`.${TEST_ONLY_CLASS}`);
  });

  it("leaves prototype.css out of the shared stylesheet", () => {
    expect(stylesheet.some((selector) => selector.includes('data-takeover="backdrop"'))).toBe(
      false,
    );
  });

  it("would have that class if a scanned file used it", async () => {
    const named = `${globals}\n@source inline("${TEST_ONLY_CLASS}");\n`;
    expect(await selectors(named)).toContain(`.${TEST_ONLY_CLASS}`);
  });

  it("declares the ui-sdk layer before it imports Tailwind", () => {
    expect(declaresUiSdkLayerFirst(globals)).toBe(true);
    const tailwindFirst = globals
      .replace("@layer ui-sdk;", "")
      .replace(/(@import "tw-animate-css";)/, "$1\n@layer ui-sdk;");
    expect(declaresUiSdkLayerFirst(tailwindFirst)).toBe(false);
  });

  it("loads ui-sdk's default look nowhere", () => {
    const loads = globSync("src/**/*.{css,ts,tsx}").filter((file) =>
      UI_SDK_LOOK.test(readFileSync(file, "utf8")),
    );
    expect(loads).toEqual([]);
    expect(UI_SDK_LOOK.test('@import "@ui-sdk/react/web.css";')).toBe(true);
    expect(UI_SDK_LOOK.test("import '@ui-sdk/core/web.css';")).toBe(true);
  });
});
