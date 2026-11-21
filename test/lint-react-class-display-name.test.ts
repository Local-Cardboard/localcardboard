import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

// The local react-class-display-name (oxlint-local-rules.mjs): eslint-plugin-react's
// display-name for a class component without a name, which Oxlint's react/display-name
// never reports (decision 92).

const component = (code: string) => ({
  path: "src/components/probe.tsx",
  code: `import React, { Component } from "react";\n${code}\n`,
});
const cases = [
  component("export const K = class extends Component { render() { return null; } };"),
  component("export default class extends React.PureComponent { render() { return null; } }"),
  component("export const K = class Named extends Component { render() { return null; } };"),
  component(
    'export const K = class extends Component { static displayName = "K"; render() { return null; } };',
  ),
  component(
    'export const K = class extends Component { render() { return null; } };\nK.displayName = "K";',
  ),
  component(
    'export const ui = { K: class extends Component { render() { return null; } } };\nui.K.displayName = "K";',
  ),
  component("export const K = class extends Base { render() { return null; } };\nclass Base {}"),
];
const results = await lintAs(cases);
const missing = (n: number) =>
  results[n]!.filter((finding) => /display-name/.test(finding.rule)).map((finding) => finding.text);
const MISSING = ["Component definition is missing display name"];

describe("a class component's display name", () => {
  it("refuses a class expression without a name", () => {
    expect(missing(0)).toEqual(MISSING);
  });

  it("refuses an exported default class without a name", () => {
    expect(missing(1)).toEqual(MISSING);
  });

  it("allows a class with a name of its own", () => {
    expect(missing(2)).toEqual([]);
  });

  it("allows a static displayName", () => {
    expect(missing(3)).toEqual([]);
  });

  it("allows displayName set on the variable that holds the class", () => {
    expect(missing(4)).toEqual([]);
  });

  it("allows displayName set through an object that holds the class", () => {
    expect(missing(5)).toEqual([]);
  });

  it("passes over a class that isn't a component", () => {
    expect(missing(6)).toEqual([]);
  });
});
