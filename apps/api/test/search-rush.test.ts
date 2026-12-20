import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { expect, it } from "vitest";

type Store = { primary: boolean; standby: boolean; price: number };
type Probe = (reference?: string, mode?: "standby" | "postgres") => Promise<string>;

async function withSite(run: (store: Store, probe: Probe) => Promise<void>) {
  const store = { primary: true, standby: true, price: 4 };
  const server = createServer((request, response) => {
    const path = new URL(request.url!, "http://127.0.0.1");
    response.setHeader("Cache-Control", "no-store");
    if (path.pathname === "/api/health") {
      const checks = [
        { name: "postgres", status: "ok" },
        { name: "daemon", status: store.primary ? "ok" : "failed" },
        { name: "standby", status: store.standby ? "ok" : "failed" },
      ];
      const searches = store.primary || store.standby ? "daemon" : "postgres";
      response.end(JSON.stringify({ ok: store.primary && store.standby, searches, checks }));
      return;
    }
    const cards = [{ name: "Lightning Bolt", shops: [{ lowestShopPrice: store.price }] }];
    response.end(JSON.stringify({ ok: true, page: 1, pageSize: 175, total: 1, cards }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  try {
    await run(store, async (reference, mode = "standby") => {
      const probe = promisify(execFile)(
        process.execPath,
        ["deploy/check/search-rush.mjs", `http://127.0.0.1:${port}`, reference ? mode : "both"],
        { cwd: "../.." },
      );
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

it("refuses to measure Postgres with a standby still answering", () =>
  withSite(async (store, probe) => {
    store.primary = false;
    await expect(probe("{}", "postgres")).rejects.toMatchObject({
      stderr: expect.stringContaining("Expected standby failed, got ok"),
    });
  }));

it.each(["standby", "postgres"] as const)("checks prices before sending the rush to %s", (mode) =>
  withSite(async (store, probe) => {
    const baseline = await probe();
    expect(Object.keys(JSON.parse(baseline))).toHaveLength(32);
    store.primary = false;
    store.standby = mode === "standby";
    store.price++;
    await expect(probe(baseline, mode)).rejects.toMatchObject({
      stderr: expect.stringContaining("answer changed before the rush"),
    });
  }),
);
