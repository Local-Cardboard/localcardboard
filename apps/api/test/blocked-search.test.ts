import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { onLinux } from "./linux-only";
import { verificationCheckout } from "./verify-checkout";

const it = test.runIf(onLinux("blocked-search.test.ts", "lcb-verify.sh"));

// Let the real launcher choose the name and port and check the listener. Keep a
// request log even when the probe loses the reply or exits with an assertion.
const site = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[3] === "build") {
  fs.mkdirSync(".next");
  fs.writeFileSync(".next/BUILD_ID", "our-build");
  process.exit();
}
require("node:http").createServer((req, res) => {
  const path = req.url.split("?")[0];
  fs.appendFileSync("requests", path + "\\n");
  const fault = fs.readFileSync("fault", "utf8");
  if (path === "/_next/static/our-build/_buildManifest.js") {
    res.writeHead(fault === "manifest" ? 404 : 200).end();
  } else if (path === "/api/search") {
    const wait = setInterval(() => {
      if (!fs.existsSync("released")) return;
      clearInterval(wait);
      res.end(JSON.stringify({ ok: fault !== "search", cards: [{name: "Lightning Bolt"}], total: 1 }));
    }, 5);
  } else if (path === "/api/go") {
    if (fault === "lost") req.socket.destroy();
    else res.writeHead(302, {location: "http://" + req.headers.host + (fault === "destination" ? "/wrong" : "/destination")}).end();
  } else res.end();
}).listen(+process.argv.at(-1), "127.0.0.1");
`;

const database = `
const fs = require("node:fs");
module.exports = () => {
  const fault = fs.readFileSync("fault", "utf8");
  let counts = 0;
  let locked = false;
  const sql = (parts) => {
    const query = parts.join("?");
    if (query.includes("pg_control_system")) return fault === "copy" ? [] : [{locker: 9}];
    if (query.includes("FROM shop_click")) {
      const clicks = counts++ * (fault === "duplicate" ? 2 : 1);
      return [{clicks, matching: fault === "wrong click" ? 0 : clicks}];
    }
    if (query.includes("FROM shop")) return fault === "stock" || (locked && fault === "withdrawn") ? [] : [{
      id: 1, slug: "board-wipe-owasso", scryfall_id: "bolt", website: process.argv[2] + "/destination",
    }];
    if (query.includes("LOCK TABLE")) { locked = true; console.log("took lock"); }
    if (query.includes("pg_stat_activity")) {
      return [1, fault === "changed" && counts > 1 ? 3 : 2].map(pid => ({pid, application_name:"localcardboard-search"}));
    }
  };
  sql.begin = async work => {
    try { await work(sql); } finally { fs.writeFileSync("released", ""); }
  };
  sql.end = () => console.log("closed");
  return sql;
};
`;

let copy: ReturnType<typeof verificationCheckout>;
let base: string;
let url: string;

beforeAll(() => {
  copy = verificationCheckout({ npx: site, psql: "echo 1", curl: "#!/bin/sh\necho 200" });
  const check = join(copy.checkout, "../../deploy/check");
  const driver = join(check, "node_modules/postgres");
  mkdirSync(driver, { recursive: true });
  writeFileSync(join(driver, "index.js"), database);
  copyFileSync("../../deploy/check/blocked-search.mjs", join(check, "blocked-search.mjs"));
  for (const file of ["call.mjs", "card-database-tests.mjs"]) {
    copyFileSync(join("src/tools", file), join(copy.checkout, "src/tools", file));
  }
  const start = copy.verifyWith({ PGHOST: copy.pg }, "web", "prod");
  expect(start.code, start.out).toBe(0);
  base = /site ready at (\S+)/.exec(start.out)![1]!;
  url = /DATABASE_URL=(\S+)/.exec(copy.verify("env").stdout)![1]!;
});

afterAll(() => {
  copy.verify("web", "stop");
  copy.cleanup();
});

function probe(fault = "", target = base, ...settings: string[]) {
  writeFileSync(join(copy.checkout, "fault"), fault);
  writeFileSync(join(copy.checkout, "requests"), "");
  rmSync(join(copy.checkout, "released"), { force: true });
  const result = copy.verifyWith(
    { PGHOST: copy.pg },
    "run",
    "blocked",
    "--",
    "env",
    ...settings,
    "node",
    "../../deploy/check/blocked-search.mjs",
    target,
  );
  const requests = readFileSync(join(copy.checkout, "requests"), "utf8");
  return { ...result, requests };
}

it("accepts the launcher's hyphenated name and counts one visit during four searches", () => {
  expect(url).toMatch(/\/lcb_verify_checkout-[a-f0-9]{16}$/);
  const result = probe();
  expect(result.code, result.out).toBe(0);
  expect(result.requests.match(/\/api\/search/g)).toHaveLength(4);
  expect(result.requests.match(/\/api\/go/g)).toHaveLength(1);
  expect(result.requests).not.toMatch(/\/(destination|wrong)/);
  expect(result.out.match(/cards after release/g)).toHaveLength(4);
});

// Each probe runs the real launcher and script, which a busy machine slows several times over.
// Run one per test to stay well inside the default limit.
it.each<[string, () => [string, ...string[]]]>([
  ["another copy", () => [base, "DATABASE_URL=postgresql:///lcb_verify_other-0123456789abcdef"]],
  ["a database override", () => [base, "DATABASE_URL=" + url + "?database=localcardboard"]],
  ["two Postgres hosts", () => [base, "PGHOST=/socket,localhost"]],
  ["another socket", () => [base, "PGHOST=/another/socket"]],
  ["the dev API", () => ["http://127.0.0.1:3000"]],
  [
    "another run's site",
    () => [base.endsWith("3100") ? "http://127.0.0.1:3101" : "http://127.0.0.1:3100"],
  ],
])("rejects %s before any request or lock", (_, pick) => {
  const [target, ...settings] = pick();
  const result = probe("", target, ...settings);
  expect(result.code, result.out).toBe(1);
  expect(result.requests).toBe("");
  expect(result.out).not.toContain("took lock");
});

it.each(["DB_ID=1:4:3", "BUILD_ID=another", "WEB_MODE=dev", "WEB_SETTING_NAMES=DATABASE_URL"])(
  "leaves the site and stock alone when the run's state says %s",
  (field) => {
    const state = readFileSync(copy.state, "utf8");
    try {
      const key = field.split("=")[0];
      writeFileSync(copy.state, state.replace(new RegExp("^" + key + "=.*", "m"), field));
      const result = probe();
      expect(result.code, result.out).toBe(1);
      expect(result.requests).toBe("");
      expect(result.out).not.toContain("took lock");
    } finally {
      writeFileSync(copy.state, state);
    }
  },
);

it("releases the lock without a visit if the line disappears during acquisition", () => {
  const result = probe("withdrawn");
  expect(result.code, result.out).toBe(1);
  expect(result.out).toContain("Stock changed");
  expect(result.requests).not.toContain("/api/");
});

it.each(["manifest", "copy", "stock"])(
  "refuses a missing %s before locking or driving the API",
  (fault) => {
    const result = probe(fault);
    expect(result.code, result.out).toBe(1);
    expect(result.requests).toBe("/_next/static/our-build/_buildManifest.js\n");
    expect(result.out).not.toContain("took lock");
  },
);

it.each(["lost", "destination", "changed", "wrong click", "duplicate", "search"])(
  "fails on %s and releases without a second visit",
  (fault) => {
    const result = probe(fault);
    expect(result.code, result.out).toBe(1);
    expect(result.out).toContain("closed");
    expect(result.requests.match(/\/api\/go/g)).toHaveLength(1);
    expect(result.requests).not.toMatch(/\/(destination|wrong)/);
  },
);
