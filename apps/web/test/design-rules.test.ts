import { fileURLToPath } from "node:url";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import design from "../scripts/ds-rules.ts";

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "tsx" } } });

const page = fileURLToPath(new URL("../app/page.tsx", import.meta.url));
const component = fileURLToPath(new URL("../components/ui/button.tsx", import.meta.url));
const nested = fileURLToPath(new URL("../components/ui/card-modal/shops.tsx", import.meta.url));
const imported = 'import { Button as Press } from "../components/ui/button";';
const main = "<Press>Search</Press>";

tester.run("use-component", design.rules["use-component"], {
  valid: [
    { filename: page, code: "<a href='/'>Home</a>" },
    { filename: page, code: `<input type="hidden" name="mode" value="live" />` },
  ],
  invalid: [
    { filename: page, code: "<button>Close</button>", errors: [/Use <Button> instead/] },
    {
      filename: page,
      code: `<><input type="checkbox" /><select /><textarea /></>`,
      errors: [/plain <input>/, /plain <select>/, /plain <textarea>/],
    },
  ],
});

tester.run("limits", design.rules.limits, {
  valid: [
    { filename: page, code: `${imported} <>${main}<Press variant="secondary">Close</Press></>` },
    // Another library's Button follows its own rules.
    {
      filename: page,
      code: `import { Button } from "other"; <><Button>a</Button><Button>b</Button></>`,
    },
    // Only known at run time.
    {
      filename: page,
      code: `${imported} <Press>Show {count} more shops near this address</Press>`,
    },
  ],
  invalid: [
    {
      filename: page,
      code: `${imported} <>${main}<Press variant={"primary"}>Close</Press></>`,
      errors: [/Keep 1 <Button variant="primary">/],
    },
    {
      filename: page,
      code: `import { Button } from "@/components/ui/button"; <Button>Search every shop near me</Button>`,
      errors: [/has 25 characters/],
    },
  ],
});

tester.run("tokens", design.rules.tokens, {
  valid: [
    {
      filename: page,
      code: `["CLU #141", "#components", "var(--color-accent)", "bg-(--color-accent)"]`,
    },
    // @shadcn/lint reports these, so each mistake gets one error.
    { filename: page, code: `<p style={{ color: "#fff" }}><svg fill="#fff" /></p>` },
    { filename: page, code: `<a href="#add">Add</a>` },
  ],
  invalid: [
    {
      filename: page,
      code: `const ink = "#FBB040";`,
      errors: [/matches accent \(light\) and accent \(dark\)/],
    },
    { filename: page, code: `const ink = "rgb(1 2 3)";`, errors: [/Raw color/] },
    { filename: page, code: `"var(--color-brand)"`, errors: [/--color-brand isn't in DESIGN.md/] },
    { filename: page, code: `"flex md:dark:bg-surface"`, errors: [/Drop dark:/] },
    { filename: component, code: `"p-2 bg-[#333]"`, errors: [/Raw color/] },
    { filename: nested, code: `"p-2 bg-[#333]"`, errors: [/Raw color/] },
  ],
});
