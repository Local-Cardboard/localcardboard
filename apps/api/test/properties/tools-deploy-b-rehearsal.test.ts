import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { onLinux } from "../linux-only";
import { temporaryFolder } from "../temporary-folder";
import { bash, repoFile, write } from "./tools-deploy-b-scripts";

const linux = onLinux("properties/tools-deploy-b-rehearsal.test.ts", "the recovery rehearsal");
const id = "11111111-2222-4333-8444-555555555555";
const receipt = JSON.stringify({
  step: "visit",
  status: 302,
  offer: { matches: [{ scryfallId: id }] },
});
const health = (searches: string) => JSON.stringify({ ok: true, searches });

async function rehearsal(
  step: string,
  data: Partial<Record<"BEFORE" | "TRIP" | "LAST" | "HEALTH" | "CURL_STATUS", string>>,
) {
  const cwd = temporaryFolder("lcb-restore-");
  const command = "deploy/check/verify-restore.sh";
  write(join(cwd, command), repoFile(command));
  write(
    join(cwd, "deploy/check/box.sh"),
    `#!/bin/bash
set -eu
echo "$*" >>calls
case $* in
  exec*'SELECT count('* ) echo "$BEFORE";;
  exec*'runuser -u postgres'*) grep -q "^UPDATE shop SET phone='[a-f0-9-]*' WHERE slug='rehearsal-1'" ;;
  exec*'runuser -u rehearsal'*) grep -q 'shop_click' && echo "$LAST";;
  probe*) echo "$TRIP";;
  exec*'curl '*) echo "$HEALTH"; exit "$CURL_STATUS";;
  exec*'live-unit.sh '*|exec*'systemctl restart '*) exit 0;;
  *) exit 9;;
esac`,
  );
  write(join(cwd, "calls"), "");
  const run = await bash(`bash ${command} ${step}`, {
    cwd,
    env: {
      PATH: process.env.PATH,
      BEFORE: "3",
      TRIP: receipt,
      LAST: `4|rehearsal-1|card|${id}`,
      CURL_STATUS: "0",
      ...data,
    },
  });
  return { ...run, calls: readFileSync(join(cwd, "calls"), "utf8") };
}

describe.runIf(linux)("restore rehearsal", () => {
  it("requires one reply on the selected search path and a successful probe", async () => {
    for (const [step, target] of [
      ["source", "postgres"],
      ["restart", "daemon"],
    ] as const) {
      const valid = health(target);
      const opposite = health(target === "postgres" ? "daemon" : "postgres");
      const result = await rehearsal(step, { HEALTH: valid });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.out)).toEqual({ ok: true, searches: target });
      expect(result.calls).toContain("http://127.0.0.1:3000/api/health");
      for (const bad of [
        "",
        opposite,
        `${opposite}\n${valid}`,
        '{"ok":true}',
        valid.slice(0, -2),
      ]) {
        expect((await rehearsal(step, { HEALTH: bad })).status, bad).not.toBe(0);
      }
      const failed = await rehearsal(step, { HEALTH: valid, CURL_STATUS: "7" });
      expect(failed.status).not.toBe(0);
      expect(failed.out).toBe("");
    }
  });

  it("checks the count before mutating and verifies the new visit's printing and destination", async () => {
    const step = "visit recover_first";
    const visit = await rehearsal(step, {});
    expect(visit.status).toBe(0);
    expect(visit.out.trim()).toEqual(receipt);
    expect(visit.calls).toContain("psql -XAt -d recover_first");
    for (const name of ["postgres", "recover_", "recover_first.extra"]) {
      expect((await rehearsal(`visit ${name}`, {})).calls).toEqual("");
    }
    for (const before of ["", "1+2", "3\n3", "-1"]) {
      const result = await rehearsal(step, { BEFORE: before });
      expect(result.calls).not.toContain("runuser -u postgres");
      expect(result.status).not.toBe(0);
    }
    for (const data of [
      { LAST: `3|rehearsal-1|card|${id}` },
      { LAST: `4|rehearsal-2|card|${id}` },
      { LAST: `4|rehearsal-1|card|${id.slice(0, -1)}6` },
      { TRIP: receipt.replace("302", "200") },
      { TRIP: `{}\n${receipt}` },
      { TRIP: receipt.replace(id, ""), LAST: "4|rehearsal-1|card|" },
    ])
      expect((await rehearsal(step, data)).status).not.toBe(0);
  });
});
