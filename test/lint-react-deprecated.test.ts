import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

// The local react-no-deprecated (oxlint-local-rules.mjs): eslint-plugin-react's
// no-deprecated, which Oxlint's react plugin lacks (decision 95).

const cases = [
  {
    path: "src/components/probe.tsx",
    code: 'import ReactDOM from "react-dom";\nReactDOM.render(null, document.body);\n',
  },
  {
    path: "src/components/probe.mjs",
    code: 'import { hydrate } from "react-dom";\nhydrate(null, document.body);\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'import { Component } from "react";\nexport class Old extends Component { componentWillMount() {} render() { return null; } }\n',
  },
  {
    path: "src/components/probe.tsx",
    code: 'import { createRoot } from "react-dom/client";\ncreateRoot(document.body).render(null);\n',
  },
];
const results = await lintAs(cases);
const deprecated = (n: number) =>
  results[n]!.filter((finding) => finding.rule === "local(react-no-deprecated)").map(
    (finding) => finding.text,
  );

describe("React's deprecated calls", () => {
  it("refuses ReactDOM.render in TypeScript", () => {
    expect(deprecated(0)).toEqual([expect.stringContaining("ReactDOM.render is deprecated")]);
  });

  it("refuses hydrate in JavaScript", () => {
    expect(deprecated(1)).toEqual([expect.stringContaining("ReactDOM.hydrate is deprecated")]);
  });

  it("refuses a legacy lifecycle method", () => {
    expect(deprecated(2)).toEqual([expect.stringContaining("componentWillMount is deprecated")]);
  });

  it("allows createRoot", () => {
    expect(deprecated(3)).toEqual([]);
  });
});
