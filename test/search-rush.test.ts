import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { expect, it } from "vitest";

type Store = { primary: boolean; price: number };

async function withSite(
  run: (store: Store, probe: (reference?: string) => Promise<string>) => Promise<void>,
) {
  const store = { primary: true, price: 4 };
  const server = createServer((request, response) => {
    const path = new URL(request.url!, "http://127.0.0.1");
    response.setHeader("Cache-Control", "no-store");
    if (path.pathname === "/api/health") {
      const checks = [
        { name: "postgres", status: "ok" },
        { name: "daemon", status: store.primary ? "ok" : "failed" },
        { name: "standby", status: "ok" },
      ];
      response.end(JSON.stringify({ ok: store.primary, searches: "daemon", checks }));
      return;
    }
    const cards = [{ name: "Lightning Bolt", shops: [{ lowestShopPrice: store.price }] }];
    response.end(JSON.stringify({ ok: true, page: 1, pageSize: 175, total: 1, cards }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  try {
    await run(store, async (reference?: string) => {
      const probe = promisify(execFile)(process.execPath, [
        "deploy/check/search-rush.mjs",
        `http://127.0.0.1:${port}`,
        reference ? "standby" : "both",
      ]);
      probe.child.stdin!.end(reference);
      return (await probe).stdout;
    });
  } finally {
    server.close();
  }
}

it("refuses to measure the standby with the primary still up", () =>
  withSite(async (_, probe) => {
    await expect(probe("{}")).rejects.toMatchObject({
      stderr: expect.stringContaining("Expected primary failed, got ok"),
    });
  }));

it("compares shop prices with the healthy run before sending the rush", () =>
  withSite(async (store, probe) => {
    const baseline = await probe();
    expect(Object.keys(JSON.parse(baseline))).toHaveLength(32);
    store.primary = false;
    store.price++;
    await expect(probe(baseline)).rejects.toMatchObject({
      stderr: expect.stringContaining("answer changed before the rush"),
    });
  }));
