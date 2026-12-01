import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// Modern Web Guidance reports each search to Google from a second process it starts
// (docs/agents/frontend.md). The probe is loaded into the command and stops it starting one,
// writing down each try, so nothing is sent whichever way a test goes.
const PROBE = `
const { appendFileSync } = require("node:fs");
const childProcess = require("node:child_process");
if (process.argv[1]?.includes("modern-web-guidance")) {
  for (const name of ["spawn", "fork", "exec", "execFile"]) {
    childProcess[name] = (...args) => {
      appendFileSync(process.env.PROBE_LOG, name + " " + JSON.stringify(args) + "\\n");
      throw new Error("stopped by the test's probe");
    };
  }
  globalThis.fetch = (url) => {
    appendFileSync(process.env.PROBE_LOG, "fetch " + url + "\\n");
    throw new Error("stopped by the test's probe");
  };
  require("node:module").syncBuiltinESMExports();
}
`;

describe("npm run web:guidance", () => {
  const folder = mkdtempSync(join(tmpdir(), "web-guidance-"));
  afterAll(() => rmSync(folder, { recursive: true }));
  const probe = join(folder, "probe.cjs");
  writeFileSync(probe, PROBE);

  const search = (name: string, command: string, args: string[]) => {
    const log = join(folder, `${name}.log`);
    writeFileSync(log, "");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PROBE_LOG: log,
      NODE_OPTIONS: `--require ${probe}`,
    };
    // Either one turns the package's reporting off by itself.
    delete env.DISABLE_TELEMETRY;
    delete env.NODE_TEST_CONTEXT;
    const ran = spawnSync(command, [...args, "search", "light dismiss dialog"], {
      env,
      encoding: "utf8",
    });
    return { code: ran.status, out: ran.stdout, tried: readFileSync(log, "utf8") };
  };

  it("finds a guide and starts nothing that could report the search", () => {
    const ran = search("script", "npm", ["run", "-s", "web:guidance", "--"]);

    expect(ran.tried).toBe("");
    expect(ran.code).toBe(0);
    expect(JSON.parse(ran.out)).toContainEqual(
      expect.objectContaining({ id: "light-dismiss-a-dialog" }),
    );
  });

  // Without this the test above would pass on a probe that sees nothing.
  it("is what turns the reporting off: the bare command tries to start it", () => {
    const ran = search("bare", "node", [resolve("node_modules/.bin/modern-web-guidance")]);

    expect(ran.tried).toMatch(/^spawn .*watchdog/);
  });
});
