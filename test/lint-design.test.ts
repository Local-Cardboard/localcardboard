import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

// The design-system rules in oxlint.config.ts (decision 130), outtrue's and the
// design-gaps ones in oxlint-design-rules.mjs: which ones run, where, and that
// src/components/ui is left out.

const onPage = (element: string) =>
  `import { cn } from "@/lib/utils";\nimport { Button } from "@/components/ui/button";\nimport { Combobox } from "@ui-sdk/react/combobox";\nexport const Probe = (props: { tone: string; wide: boolean; className?: string }) => <>{props.tone}<Button /><Combobox />${element}</>;\n`;

const refused: [string, string][] = [
  ['<div className="p-[13px]" />', "design-system(no-raw-values)"],
  ['<div className="text-[13px]" />', "design-system(no-raw-values)"],
  ['<div className="bg-pink-500" />', "design-system(semantic-tokens-only)"],
  ["<div className={`bg-${props.tone}`} />", "design-system(no-template-classname)"],
  ["<div style={{ width: 13 }} />", "design-system(no-inline-style)"],
  ["<button>Search</button>", "design-system(no-rebuilt-primitives)"],
  ['<Button className="rounded-none" />', "design-system(layout-only-classname)"],
  ['<Combobox className="rounded-none" />', "design-system(layout-only-classname)"],
  // What @shadcn/lint refused and outtrue lets through.
  ['<div className="w-[calc(100%-1rem)]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="leading-[1.3]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="w-[var(--panel)]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="[mask-type:luminance]" />', "design-gaps(no-arbitrary-values)"],
  ['<div className="rounded-huge" />', "design-gaps(no-unknown-classes)"],
  ['<div className="hover:rounded-huge" />', "design-gaps(no-unknown-classes)"],
  ['<div className={cn("mt-4", props.wide && "w-huge")} />', "design-gaps(no-unknown-classes)"],
  ['<style>{".probe { color: red }"}</style>', "design-gaps(no-style-elements)"],
  ["<Button className={props.tone} />", "design-gaps(require-static-classes)"],
  ['<Button className={"mt-" + props.tone} />', "design-gaps(require-static-classes)"],
  ['<Button className={cn("mt-4", props.tone)} />', "design-gaps(require-static-classes)"],
];
const allowed = [
  '<Button className="mt-4 w-full" />',
  '<div className="group peer/row dark data-[state=open]:mt-2 text-sm font-heading bg-primary" />',
  '<Button className={props.wide ? "w-full" : "w-auto"} />',
  '<Button className={cn("mt-4", props.className)} />',
];
const shadcnSource = 'export const Probe = () => <div className="text-[0.8rem] rounded-huge" />;\n';

const cases = [
  ...[...refused.map(([element]) => element), ...allowed].map((element) => ({
    path: "src/app/probe.tsx",
    code: onPage(element),
  })),
  { path: "src/components/ui/probe.tsx", code: shadcnSource },
];
const results = await lintAs(cases);

// The design-system rules that linting the text as that file reports, one a finding.
function designRules(path: string, code: string): string[] {
  const n = cases.findIndex((one) => one.path === path && one.code === code);
  return results[n]!.map((finding) => finding.rule).filter(
    (rule) => rule.startsWith("design-system(") || rule.startsWith("design-gaps("),
  );
}

describe("the design-system rules on the site's code", () => {
  it.each(refused)("refuses %s", (element, rule) => {
    expect(designRules("src/app/probe.tsx", onPage(element))).toEqual([rule]);
  });

  it.each(allowed)("allows %s", (element) => {
    expect(designRules("src/app/probe.tsx", onPage(element))).toEqual([]);
  });

  it("leaves shadcn's own source in src/components/ui alone", () => {
    expect(designRules("src/components/ui/probe.tsx", shadcnSource)).toEqual([]);
  });
});
