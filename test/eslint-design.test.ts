import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// @shadcn/lint's rules in eslint.config.mjs (decisions 88 and 89): which ones run, where,
// and that src/dev and src/components/ui are left out. Without the type-aware rules, as in eslint-imports.test.ts.
const eslint = new ESLint({
  overrideConfig: {
    languageOptions: { parserOptions: { projectService: false } },
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/await-thenable": "off",
      "@typescript-eslint/switch-exhaustiveness-check": "off",
    },
  },
});

// The @shadcn/lint rules that linting the text as that file reports, one a message.
async function designRules(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  const fatal = result!.messages.find((message) => message.fatal);
  if (fatal) throw new Error(`${filePath} didn't parse: ${fatal.message}`);
  return result!.messages
    .map((message) => message.ruleId ?? "")
    .filter((ruleId) => ruleId.startsWith("shadcn/"));
}

const component = (className: string) =>
  `import { Button } from "@ui-sdk/react/button";\nexport const Probe = (props: { tone: string }) => <Button className=${className} />;\n`;

describe("@shadcn/lint on the site's code", () => {
  it.each([
    ['"bg-pink-500"', "shadcn/no-raw-colors"],
    ['"p-[13px]"', "shadcn/no-arbitrary-values"],
    ['"rounded-huge"', "shadcn/no-unknown-classes"],
    ["{`bg-${props.tone}`}", "shadcn/require-static-classes"],
  ])("refuses %s", async (className, ruleId) => {
    expect(await designRules("src/app/probe.tsx", component(className))).toEqual([ruleId]);
  });

  it("refuses an inline style", async () => {
    const code = 'export const Probe = () => <div style={{ color: "red" }} />;\n';
    expect(await designRules("src/app/probe.tsx", code)).toEqual(["shadcn/no-inline-styles"]);
  });

  it("allows Tailwind's classes on its scale", async () => {
    expect(await designRules("src/app/probe.tsx", component('"mt-4 w-full"'))).toEqual([]);
  });

  it("holds a page's className on a shadcn component", async () => {
    const code =
      'import { Button } from "@/components/ui/button";\nexport const Probe = () => <Button className="bg-pink-500" />;\n';
    expect(await designRules("src/app/probe.tsx", code)).toEqual(["shadcn/no-raw-colors"]);
  });

  it("leaves shadcn's own source in src/components/ui alone", async () => {
    const code = 'export const Probe = () => <div className="text-[0.8rem]" />;\n';
    expect(await designRules("src/components/ui/probe.tsx", code)).toEqual([]);
  });

  it("leaves the motion inspector in src/dev alone", async () => {
    const code =
      'export const Probe = () => <div className="rounded-huge" style={{ top: 0 }} />;\n';
    expect(await designRules("src/dev/motion-inspector/probe.tsx", code)).toEqual([]);
  });
});
