import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, type TestContext } from "vitest";
import { answerShops } from "@/db/shops-endpoint";
import { loadShops } from "@/db/shops";
import { answerPlaces } from "@/lib/places-endpoint";
import { openTestDatabase, resetShops, type TestDatabase } from "./db";
import { onLinux } from "./linux-only";
import { ADJUNTAS_ZIP, OWASSO, startPhoton } from "./photon-server";
import { testShops } from "./search-fixtures";

const run = promisify(execFile);

const linux = onLinux("dev-sync.test.ts", "the dev machine's updater");

const script =
  (name: string, ...part: string[]) =>
  async ({ signal }: TestContext) => {
    await run(`../../deploy/dev/test-${name}.sh`, part, { signal });
  };

it.runIf(linux).concurrent(
  "alerts on the first failed update and at most once a day until recovery",
  script("tell"),
);

it.runIf(linux).concurrent("publishes saved data and direct edits", script("search", "publishing"));

it.runIf(linux).concurrent(
  "rebuilds the search daemon for the running release",
  script("search", "rebuilds"),
);

it.runIf(linux).concurrent(
  "keeps the saved data while the daemon recovers",
  script("search", "recovery"),
);

// Only the route check touches the database, so the shell tests above avoid booting PGlite.
describe("dev updater route checker", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  it("requires usable places and shops, HTTP 200 and no-store before promotion", async ({
    signal,
  }) => {
    const photon = await startPhoton({ "Owasso, OK": [OWASSO], "00601": [ADJUNTAS_ZIP] });
    let health = '{"ok":true}';
    // Each check asks for its fault in the path before /api.
    async function replyTo(request: IncomingMessage, response: ServerResponse) {
      const [fault, path] = request.url!.split("/api/");
      const url = `http://127.0.0.1/api/${path}`;
      if (path === "health") {
        response.end(health);
        return;
      }
      const lookup = path === "places";
      const body = lookup ? await text(request) : "";
      const answer = lookup
        ? await answerPlaces(new Request(url, { method: "POST", body }))
        : await answerShops(database.db, new Request(url), new Date());
      const reply = await answer.response.json();
      if (fault === "/zip" && body.includes("00601")) delete reply.places[0].lat;
      if (fault === "/point" && body.includes("00601")) reply.places[0].lng = 0;
      if (fault === "/message" && reply.refusal) reply.message = ["invalid"];
      if (fault === "/shops" && !lookup) reply.shops = [{ distanceMiles: 1 }];
      if (fault === "/order" && !lookup) reply.shops.reverse();
      response.writeHead(fault === "/status" ? 201 : answer.response.status, {
        "Content-Type": "application/json",
        "Cache-Control":
          fault === "/cache" ? "public" : answer.response.headers.get("Cache-Control")!,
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
      const check = (fault = "") => run("../../deploy/dev/check.sh", [origin + fault], { signal });
      await check();
      const faults = ["/status", "/cache", "/zip", "/point", "/message", "/shops", "/order"];
      await Promise.all(
        faults.map((fault) => expect(check(fault), fault).rejects.toMatchObject({ code: 1 })),
      );
      // Postgres can answer while the daemon waits for new data. No search at all stops an update.
      health = '{"ok":false,"searches":"postgres"}';
      await check();
      health = '{"ok":false,"searches":"unavailable"}';
      await expect(check()).rejects.toMatchObject({ code: 1 });
    } finally {
      server.close();
      await photon.stop();
    }
  }, 30_000);
});
