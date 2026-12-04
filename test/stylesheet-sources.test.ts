import { readFileSync } from "node:fs";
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
});
