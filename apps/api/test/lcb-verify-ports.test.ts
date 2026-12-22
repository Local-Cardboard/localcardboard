import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { onLinux } from "./linux-only";
import { verificationCheckout } from "./verify-checkout";

const linux = onLinux("lcb-verify-ports.test.ts", "lcb-verify.sh");

const NPX = `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { existsSync, writeFileSync } = require("node:fs");
const http = require("node:http");
const port = Number(process.argv.at(-1));
const other = process.env.FAKE_PG + "/other";
const serve = () => http.createServer((_, res) => res.end("ours")).listen(port, "127.0.0.1");
if (!existsSync(other)) {
  const listen = \`require("node:http").createServer((_, res) => res.end("other"))
    .listen(\${port}, "127.0.0.1", () => require("node:fs").writeFileSync(
      \${JSON.stringify(other)}, process.pid + " " + \${port}))\`;
  const taking = spawn(process.execPath, ["-e", listen], { detached: true, stdio: "ignore" });
  taking.unref();
  taking.on("exit", () => {
    console.error("Error: listen EADDRINUSE: address already in use");
    process.exit(1);
  });
  const wait = setInterval(() => {
    if (!existsSync(other)) return;
    clearInterval(wait);
    setTimeout(serve, 1000);
  }, 20);
} else if (existsSync(process.env.FAKE_PG + "/crash")) process.exit(1);
else serve();
`;

let copy: ReturnType<typeof verificationCheckout>;

function other() {
  const [pid, port] = readFileSync(join(copy.pg, "other"), "utf8").split(" ").map(Number);
  return { pid: pid!, port: port! };
}

function readyPort(out: string) {
  return Number(/site ready at http:\/\/127\.0\.0\.1:(\d+)/.exec(out)?.[1]);
}

async function answer(port: number) {
  return fetch(`http://127.0.0.1:${port}/`).then(
    (res) => res.text(),
    () => "no answer",
  );
}

beforeAll(() => {
  copy = verificationCheckout({ psql: "#!/bin/sh\necho 1\n", npx: NPX });
  mkdirSync(copy.pg);
});

afterEach(async () => {
  copy.verify("web", "stop");
  if (existsSync(join(copy.pg, "other"))) {
    const { pid, port } = other();
    process.kill(pid);
    await vi.waitFor(async () => expect(await answer(port)).not.toBe("other"));
  }
  rmSync(join(copy.pg, "other"), { force: true });
  rmSync(join(copy.pg, "crash"), { force: true });
});

afterAll(() => {
  copy.cleanup();
});

describe.runIf(linux)("lcb-verify's site port", () => {
  it("moves past a port even when the process that took it has already left", () => {
    const site = verificationCheckout({
      psql: "#!/bin/sh\necho 1\n",
      npx: `#!/usr/bin/env node
const fs = require("node:fs");
const port = process.argv.at(-1);
const tried = process.env.FAKE_PG;
if (!fs.existsSync(tried)) {
  fs.writeFileSync(tried, port);
  console.error("Error: listen EADDRINUSE");
  process.exit(1);
}
if (fs.readFileSync(tried, "utf8") === port) process.exit(1);
require("node:http").createServer((_, res) => res.end()).listen(+port, "127.0.0.1");
`,
    });
    try {
      const start = site.verify("web", "dev");
      expect(start.code, start.out).toBe(0);
      expect(readyPort(start.out)).not.toBe(Number(readFileSync(site.pg, "utf8")));
    } finally {
      site.verify("web", "stop");
      site.cleanup();
    }
  });

  it("moves on when another program takes the port as the site starts", async () => {
    const start = copy.verify("web", "dev");
    expect(start.code, start.out).toBe(0);
    const port = readyPort(start.out);
    expect(await answer(port), start.out).toBe("ours");
    expect(start.out).toContain(`port ${other().port} is taken, so the site moves to`);
    expect(copy.verify("web", "status").code).toBe(0);

    copy.verify("web", "stop");
    expect(await answer(port)).not.toBe("ours");
    expect(await answer(other().port)).toBe("other");
  }, 30_000);

  it("won't call the site ready when it exits and another program answers its port", () => {
    writeFileSync(join(copy.pg, "crash"), "");
    const start = copy.verify("web", "dev");
    expect(start.code, start.out).toBe(1);
    expect(start.out).not.toContain("site ready");
    expect(copy.verify("web", "status").code).toBe(1);
  }, 30_000);
});
