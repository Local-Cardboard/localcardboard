import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

// @shadcn/lint's rules in oxlint.config.ts (decisions 88 and 89): which ones run, where,
// and that src/dev and src/components/ui are left out.

const component = (className: string) =>
  `import { Button } from "@ui-sdk/react/button";\nexport const Probe = (props: { tone: string }) => <Button className=${className} />;\n`;

const refusedClasses: [string, string][] = [
  ['"bg-pink-500"', "shadcn(no-raw-colors)"],
  ['"p-[13px]"', "shadcn(no-arbitrary-values)"],
  ['"rounded-huge"', "shadcn(no-unknown-classes)"],
  ["{`bg-${props.tone}`}", "shadcn(require-static-classes)"],
];
const inlineStyle = 'export const Probe = () => <div style={{ color: "red" }} />;\n';
const onShadcnComponent =
  'import { Button } from "@/components/ui/button";\nexport const Probe = () => <Button className="bg-pink-500" />;\n';
const shadcnSource = 'export const Probe = () => <div className="text-[0.8rem]" />;\n';
const motionInspector =
  'export const Probe = () => <div className="rounded-huge" style={{ top: 0 }} />;\n';

const cases = [
  ...refusedClasses.map(([className]) => ({
    path: "src/app/probe.tsx",
    code: component(className),
  })),
  { path: "src/app/probe.tsx", code: inlineStyle },
  { path: "src/app/probe.tsx", code: component('"mt-4 w-full"') },
  { path: "src/app/probe.tsx", code: onShadcnComponent },
  { path: "src/components/ui/probe.tsx", code: shadcnSource },
  { path: "src/dev/motion-inspector/probe.tsx", code: motionInspector },
];
const results = await lintAs(cases);

// The @shadcn/lint rules that linting the text as that file reports, one a finding.
function designRules(path: string, code: string): string[] {
  const n = cases.findIndex((one) => one.path === path && one.code === code);
  return results[n]!.map((finding) => finding.rule).filter((rule) => rule.startsWith("shadcn("));
}

describe("@shadcn/lint on the site's code", () => {
  it.each(refusedClasses)("refuses %s", (className, rule) => {
    expect(designRules("src/app/probe.tsx", component(className))).toEqual([rule]);
  });

  it("refuses an inline style", () => {
    expect(designRules("src/app/probe.tsx", inlineStyle)).toEqual(["shadcn(no-inline-styles)"]);
  });

  it("allows Tailwind's classes on its scale", () => {
    expect(designRules("src/app/probe.tsx", component('"mt-4 w-full"'))).toEqual([]);
  });

  it("holds a page's className on a shadcn component", () => {
    expect(designRules("src/app/probe.tsx", onShadcnComponent)).toEqual(["shadcn(no-raw-colors)"]);
  });

  it("leaves shadcn's own source in src/components/ui alone", () => {
    expect(designRules("src/components/ui/probe.tsx", shadcnSource)).toEqual([]);
  });

  it("leaves the motion inspector in src/dev alone", () => {
    expect(designRules("src/dev/motion-inspector/probe.tsx", motionInspector)).toEqual([]);
  });
});
