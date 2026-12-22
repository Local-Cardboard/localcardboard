import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { answerShops } from "@/db/shops-endpoint";
import { loadShops } from "@/db/shops";
import { answerPlaces } from "@/lib/places-endpoint";
import { openTestDatabase, resetShops } from "./db";
import { onLinux } from "./linux-only";
import { ADJUNTAS_ZIP, OWASSO, startPhoton } from "./photon-server";
import { testShops } from "./search-fixtures";

const run = promisify(execFile);

const linux = onLinux("dev-sync.test.ts", "the dev machine's updater");

it.runIf(linux)(
  "checks the upgrade source before pausing and preserves a pause through retries",
  async () => {
    await run("../../deploy/dev/test-upgrade.sh");
  },
  30_000,
);

it.runIf(linux)(
  "keeps the last good release through failed and interrupted updates",
  async () => {
    await run("../../deploy/dev/test-sync.sh");
  },
  60_000,
);

it.runIf(linux)(
  "alerts on the first failed update and at most once a day until recovery",
  async () => {
    await run("../../deploy/dev/test-tell.sh");
  },
);

it.runIf(linux)("keeps the search daemon on the running release and the saved data", async () => {
  await run("../../deploy/dev/test-search.sh");
});

it("requires usable places and shops, HTTP 200 and no-store before promotion", async () => {
  const database = await openTestDatabase();
  const photon = await startPhoton({ "Owasso, OK": [OWASSO], "00601": [ADJUNTAS_ZIP] });
  let fault = "";
  let health = '{"ok":true}';
  async function replyTo(request: IncomingMessage, response: ServerResponse) {
    const url = "http://127.0.0.1" + request.url;
    if (request.url === "/api/health") {
      response.end(health);
      return;
    }
    const lookup = request.url === "/api/places";
    const body = lookup ? await text(request) : "";
    const answer = lookup
      ? await answerPlaces(new Request(url, { method: "POST", body }))
      : await answerShops(database.db, new Request(url), new Date());
    const reply = await answer.response.json();
    if (fault === "zip" && body.includes("00601")) delete reply.places[0].lat;
    if (fault === "point" && body.includes("00601")) reply.places[0].lng = 0;
    if (fault === "message" && reply.refusal) reply.message = ["invalid"];
    if (fault === "shops" && !lookup) reply.shops = [{ distanceMiles: 1 }];
    if (fault === "order" && !lookup) reply.shops.reverse();
    response.writeHead(fault === "status" ? 201 : answer.response.status, {
      "Content-Type": "application/json",
      "Cache-Control": fault === "cache" ? "public" : answer.response.headers.get("Cache-Control")!,
    });
    response.end(JSON.stringify(reply));
  }
  const server = createServer((request, response) => {
    replyTo(request, response).catch((error: Error) => response.destroy(error));
  });
  try {
    await resetShops(database);
    await loadShops(database.db, testShops);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const check = () => run("../../deploy/dev/check.sh", [origin]);
    await check();
    for (fault of ["status", "cache", "zip", "point", "message", "shops", "order"]) {
      await expect(check(), fault).rejects.toMatchObject({ code: 1 });
    }
    // Postgres can answer while the daemon waits for new data. No search at all stops an update.
    fault = "";
    health = '{"ok":false,"searches":"postgres"}';
    await check();
    health = '{"ok":false,"searches":"unavailable"}';
    await expect(check()).rejects.toMatchObject({ code: 1 });
  } finally {
    server.close();
    await photon.stop();
    await database.close();
  }
}, 30_000);
