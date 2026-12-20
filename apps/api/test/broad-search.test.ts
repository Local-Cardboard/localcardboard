import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const page = { ok: true, page: 1, pageSize: 175, total: 20_000, cards: Array(175).fill({}) };

async function runProbe(spell: (visit: number) => unknown, slowVisits: number[] = []) {
  let visits = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    response.setHeader("Cache-Control", "no-store");
    if (url.pathname === "/api/health") {
      const checks = [{ name: "daemon", status: "ok" }];
      response.end(JSON.stringify({ ok: true, searches: "daemon", checks }));
      return;
    }
    const visit = url.searchParams.get("q") === "is:spell" ? ++visits : 0;
    const body = JSON.stringify(visit ? spell(visit) : page);
    if (slowVisits.includes(visit)) setTimeout(() => response.end(body), 100);
    else response.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  try {
    return await promisify(execFile)(
      process.execPath,
      ["deploy/check/broad-search.mjs", `http://127.0.0.1:${port}`, "daemon"],
      { cwd: "../.." },
    );
  } finally {
    server.close();
  }
}

it("rejects a fast timeout even when the warmup found cards", async () => {
  const run = runProbe((i) => (i === 1 ? page : { ok: false, refusal: "timed-out" }));
  await expect(run).rejects.toMatchObject({
    stderr: expect.stringContaining("is:spell refused: timed-out"),
  });
});

it("rejects a faster answer that lost a match", async () => {
  const run = runProbe((i) => (i === 1 ? page : { ...page, total: page.total - 1 }));
  await expect(run).rejects.toMatchObject({
    stderr: expect.stringContaining("is:spell answer changed"),
  });
});

it("requires all 175 cards even if the site lowers the page size", async () => {
  const run = runProbe(() => ({ ...page, pageSize: 1, cards: [{}] }));
  await expect(run).rejects.toMatchObject({
    stderr: expect.stringContaining("is:spell returned less than a full page"),
  });
});

it("identifies an unexpected page even when the page is full", async () => {
  const run = runProbe(() => ({ ...page, page: 2 }));
  await expect(run).rejects.toMatchObject({
    stderr: expect.stringContaining("is:spell returned page 2 instead of page 1"),
  });
});

it("reports one slow search even when the other searches hide it in the overall p95", async () => {
  const run = runProbe(() => page, [2, 21]);
  await expect(run).rejects.toMatchObject({
    stderr: expect.stringMatching(/Over target: .*is:spell/),
  });
});
