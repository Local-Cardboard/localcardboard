import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

// #377 (B5): the local rule in oxlint-local-rules.mjs, beside oxlint.config.ts.
// A path in a variable, since the plugin is plain JavaScript that tsc doesn't read.
const pluginPath = "../oxlint-local-rules.mjs";
const { default: local } = (await import(pluginPath)) as {
  default: { rules: Record<string, Parameters<RuleTester["run"]>[1]> };
};

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const MESSAGE = "This test checks only an exit code: check what was printed as well.";

new RuleTester().run("exit-code-only", local.rules["exit-code-only"]!, {
  valid: [
    // #366's kind of test, with what was printed checked too.
    `it("refuses a wrong argument", async () => {
      const { code, printed } = await ran(["main"]);
      expect(printed).toBe("Usage: npm run ci:times <run>");
      expect(code).toBe(2);
    });`,
    // No expect of its own: a helper does the checking.
    `it("ignores b>wwk", async () => { await expectIgnored("b>wwk"); });`,
  ],
  invalid: [
    {
      code: `it("refuses a wrong argument", async () => {
        const { code } = await ran(["main"]);
        expect(code).toBe(2);
      });`,
      errors: [{ message: MESSAGE }],
    },
    {
      code: `test.each([["a"], ["b"]])("refuses %s", async (arg) => {
        expect((await ran([arg])).exitCode).toBe(2);
        expect(result.status).not.toBe(0);
      });`,
      errors: [{ message: MESSAGE }],
    },
  ],
});
