import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, type TestContext } from "vitest";
import { answerShops } from "@/db/shops-endpoint";
import { loadShops } from "@/db/shops";
import { answerPlaces } from "@/lib/places-endpoint";
import { openTestDatabase, resetShops, type TestDatabase } from "./db";
import { onLinux } from "./linux-only";
import { ADJUNTAS_ZIP, OWASSO, startPhoton } from "./photon-server";
import { testShops } from "./search-fixtures";

const run = promisify(execFile);

const linux = onLinux("dev-sync.test.ts", "the dev machine's updater");

// The scripts start hundreds of short processes, so a busy machine slows them several times
// over. Each test runs one part, well inside its limit. The signal stops a script that passes
// its limit, or it would keep running and slow the tests after it.
const script =
  (name: string, ...part: string[]) =>
  async ({ signal }: TestContext) => {
    await run(`../../deploy/dev/test-${name}.sh`, part, { signal });
  };

let database: TestDatabase;

// Starting PGlite can take most of a test's limit. Hooks have a longer one.
beforeAll(async () => {
  database = await openTestDatabase();
});

afterAll(async () => {
  await database.close();
});

it.runIf(linux)(
  "checks the upgrade source before pausing and preserves a pause through retries",
  script("upgrade", "updates"),
  30_000,
);

it.runIf(linux)(
  "keeps the installed updater when a replacement is invalid",
  script("upgrade", "sources"),
  30_000,
);

it.runIf(linux)(
  "keeps the installed updater when a replacement cannot install or start",
  script("upgrade", "startups"),
  30_000,
);

it.runIf(linux)(
  "keeps the last good release through failed and interrupted updates",
  script("sync", "recovery"),
  60_000,
);

it.runIf(linux)(
  "updates across API layouts and uses up a contract check once",
  script("sync", "layouts"),
  60_000,
);

it.runIf(linux)(
  "skips web and documentation changes and deploys every other change",
  script("sync", "skips"),
  60_000,
);

it.runIf(linux)(
  "holds a failed release until its inputs change, then refreshes search and queues upgrades",
  script("sync", "holds"),
  60_000,
);

// The guide's steps for an operator (docs/agents/local-dev.md) beside the updater.
it.runIf(linux).for([
  [
    "holds a database change if a branch migrates the database while the updater asks about CI",
    "moved-history",
  ],
  ["releases a database change only from the build that was tried on it", "another-build"],
  ["migrates only to what main has once it holds the lock", "migrate-after-wait"],
  ["runs none of the guide's steps while an update is unfinished", "unfinished-update"],
  ["records no check if an update starts while the guide waits for the IDs", "record-after-wait"],
  ["lets no manual rollback start during an update", "rollback-beside-run"],
  ["keeps a checked release live when a folder is in a record's place", "folder-as-record"],
  ["releases the fix for a running release that a killed update left on hold", "broken-on-hold"],
])("%s", { timeout: 30_000 }, async ([, name], { signal }) => {
  await run("test/updater-cases.sh", [name!], { signal });
});

it.runIf(linux)(
  "alerts on the first failed update and at most once a day until recovery",
  script("tell"),
);

it.runIf(linux)("publishes saved data and direct edits", script("search", "publishing"));

it.runIf(linux)("rebuilds the search daemon for the running release", script("search", "rebuilds"));

it.runIf(linux)("keeps the saved data while the daemon recovers", script("search", "recovery"));

it("requires usable places and shops, HTTP 200 and no-store before promotion", async ({
  signal,
}) => {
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
    const check = () => run("../../deploy/dev/check.sh", [origin], { signal });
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
  }
}, 30_000);
