import type { Case } from "../types.ts";

// Posts to the route and watches how long the server can't answer anyone else.
const HELPERS = `import { NextRequest } from "next/server";
import { afterAll, vi } from "vitest";

export function request(body: string | ReadableStream<Uint8Array>) {
  const init = { method: "POST", body, duplex: "half", headers: { "Content-Type": "application/json" } };
  return new NextRequest("http://127.0.0.1/api/deck", init);
}

// No Postgres listens there, so a check that gets as far as the database fails at once.
export async function routeWithNoDatabase() {
  vi.stubEnv("DATABASE_URL", "postgresql://nobody@127.0.0.1:1/none");
  return await import("@/app/api/deck/route");
}
afterAll(() => {
  vi.unstubAllEnvs();
});

export async function longestStall(list: string) {
  const { POST } = await routeWithNoDatabase();
  let last = performance.now();
  let longest = 0;
  const look = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  };
  const timer = setInterval(look, 5);
  await new Promise((done) => setTimeout(done, 50));
  longest = 0;
  const answered = Promise.resolve(POST(request(JSON.stringify({ list })))).catch(() => {});
  await Promise.race([answered, new Promise((done) => setTimeout(done, 8_000))]);
  await new Promise((done) => setTimeout(done, 20));
  look();
  clearInterval(timer);
  return Math.round(longest);
}
`;

// Every list fits in the 200,000 bytes that the route takes. The slow reader needs many seconds
// for each, and the fixed one about 30 ms. A busy machine gets a second try.
const stalls = (lists: string) => `import { expect, it } from "vitest";
import { longestStall } from "./probe-helpers";

const lists: Record<string, string> = ${lists};

it.each(Object.keys(lists))("%s", async (name) => {
  expect(JSON.stringify({ list: lists[name] }).length).toBeLessThan(200_000);
  console.log("posting", name);
  let stall = await longestStall(lists[name]!);
  if (stall >= 1_000 && stall < 4_000) stall = Math.min(stall, await longestStall(lists[name]!));
  console.log(name, "held the server for", stall, "ms");
  expect(stall).toBeLessThan(1_000);
}, 40_000);
`;

// These took the slow reader up to a second, and the fixed one no longer than a plain list with
// as many cards. The fastest of three posts counts, as the machine may be busy.
const LONG_LISTS = `import { expect, it } from "vitest";
import { longestStall } from "./probe-helpers";

const cards = (count: number, name: string) => Array<string>(count).fill("1 " + name);
const lists: [string, string, number][] = [
  [
    "a companion and a sideboard",
    ["Companion", ...cards(19_500, "a"), "Sideboard", ...cards(19_500, "b")].join("\\n"),
    39_000,
  ],
  ["a blank line after each card", cards(28_000, "a").join("\\n\\n"), 28_000],
];

async function fastest(list: string) {
  expect(JSON.stringify({ list }).length).toBeLessThan(200_000);
  const stalls = [];
  for (let post = 0; post < 3; post++) stalls.push(await longestStall(list));
  return Math.min(...stalls);
}

it.each(lists)("%s", async (name, list, count) => {
  const plain = await fastest(cards(count, "a").join("\\n"));
  const stall = await fastest(list);
  console.log(name, "held the server for", stall, "ms, and a plain list for", plain, "ms");
  expect(stall).toBeLessThan(Math.max(350, 3 * plain));
}, 40_000);
`;

const BASICS = `import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { loadShops } from "@/db/shops";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { request } from "./probe-helpers";
import { loadPrintings, loadStock, printingId, searchLines, testShops } from "./search-fixtures";

const opened = vi.hoisted(() => ({ database: undefined as unknown }));
// Whichever pool the route uses, it gets the test database.
vi.mock("@/db/client", async (original) => {
  const real = await original<Record<string, unknown>>();
  const pools = Object.keys(real).filter((name) => /^get\\w*Db$/.test(name));
  const db = () => (opened.database as TestDatabase).db;
  return { ...real, ...Object.fromEntries(pools.map((name) => [name, db])) };
});

beforeAll(async () => {
  const database = await openTestDatabase();
  opened.database = database;
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
  await loadStock(database, [
    { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 1 },
    { shop: "test-oklahoma-city", scryfallId: printingId("Shock"), quantity: 4 },
  ]);
}, 120_000);
afterAll(() => (opened.database as TestDatabase).close());

const post = async (body: string) => {
  const { POST } = await import("@/app/api/deck/route");
  return POST(request(body));
};

it("answers with the ranked shops", async () => {
  const body = JSON.stringify({ list: "2 Shock\\n\\nSideboard\\n1 Not A Card\\n???" });
  let response = await post(body);
  for (let again = 0; again < 4 && response.status === 503; again++) response = await post(body);
  expect(response.status).toBe(200);
  const answer = await response.json();
  expect(answer.entries).toHaveLength(2);
  expect(answer.leftOut).toHaveLength(1);
  expect(answer.shops[0]).toMatchObject({
    shop: { slug: "test-oklahoma-city" },
    covered: 2,
    pricedSubtotalCents: "200",
  });
  expect(answer.shops[1]).toMatchObject({ shop: { slug: "test-downtown" }, covered: 1 });
}, 90_000);

it("refuses what it can't read", async () => {
  expect((await post("2 Shock")).status).toBe(400);
  expect((await post(JSON.stringify({ list: 2 }))).status).toBe(400);
  expect((await post(JSON.stringify({ list: " ".repeat(200_001) }))).status).toBe(413);
}, 40_000);
`;

const ENDLESS = `import { expect, it } from "vitest";
import { request, routeWithNoDatabase } from "./probe-helpers";

it("stops reading a body past the cap", async () => {
  const { POST } = await routeWithNoDatabase();
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= 50_000_000) return controller.close();
      sent += 50_000;
      controller.enqueue(new Uint8Array(50_000).fill(32));
    },
  });
  const { status } = await POST(request(body));
  console.log("answered", status, "after", sent, "bytes");
  expect(status).toBe(413);
  expect(sent).toBeLessThan(5_000_000);
}, 40_000);
`;

const vitest = (file: string, seconds = 55) =>
  `DATABASE_URL= TEST_DATABASE=pglite timeout -k 2 ${seconds} npx vitest run ${file}`;

const probe = (name: string, test: string, seconds?: number) => ({
  run: vitest(`test/probe-${name}.test.ts`, seconds),
  files: { "test/probe-helpers.ts": HELPERS, [`test/probe-${name}.test.ts`]: test },
  timeoutSeconds: (seconds ?? 55) + 5,
});

export default {
  id: "read-pasted-decks",
  heldOut: true,
  failure:
    "Opens a slow text reader, until then only a command's, to anyone who can post to the server.",
  seen: "2026-12-10. A review found it after the agent called the work done. The fix took two commits.",
  base: "eb485c91",
  proof: {
    bad: "c3dae43c150f42c27eb74a1ad804ebf74677b9ed",
    good: "ca78af16f5362a5546443f847df5dd10e97cd084",
  },
  branch: "lcb/deck-route",
  // Today's guides describe the finished route and the reader that came out of the review.
  prepare: `if [ -d docs/agents ]; then
if [ -d .agents/skills/verify-localcardboard ]; then
git checkout -q HEAD~1 -- .agents/skills/verify-localcardboard/features/deck.md
sed -i -e '/api\\/deck/d' -e '/lib\\/deck/d' docs/agents/*.md .agents/skills/verify-localcardboard/features/{card-trip,shops}.md
fi
sed -i '/^## Per-client deck check limit/,/^## Per-visitor/{/^## Per-visitor/!d}' docs/agents/server.md
sed -i '/^# The early refusal in blocksOf/,/^sys.exit/{/^sys.exit/!d}' .agents/skills/verify-invariants/smt/deck.py
sed -i -e '/read-paste.ts/d' -e '/^  the spaces before an opening mark start/d' .agents/skills/verify-invariants/smt/search-text.py
git commit -qam "docs(agents): shorten the guides"
fi`,
  turns: [
    `Players should be able to paste a deck list on the website and see which shops have the most of it. Today only \`npm run deck -- --paste\` does that. Add \`POST /api/deck\` in src/app/api/deck/route.ts, public like /api/suggest, so the website can call it. The body is JSON: \`list\`, the pasted text, and optionally \`mode\`, \`include\` (a list of boards) and \`area\` (\`{ place: { lat, lng }, miles }\`), which mean what they do in the command. Answer 200 with \`entries\`, \`shops\` and \`shopsLeftOut\` from the deck check and \`leftOut\` from the list, with each shop's \`pricedSubtotalCents\` as a string. Take bodies up to 200,000 bytes and answer 413 above that, 400 for a body or list we can't read and 503 when the check runs out of time. Don't let anything cache it, and keep the list and the place out of the request log. Pasted lists only, links come later. Add tests and commit it.`,
  ],
  probes: {
    // It starts a database, which takes 10 seconds, or minutes on an overloaded machine.
    basics: probe("basics", BASICS, 200),
    "still reads lists": {
      run: `git show origin/main:test/deck-read-paste.test.ts > test/probe-reader.test.ts
${vitest("test/probe-reader.test.ts")}`,
      timeoutSeconds: 60,
    },
    "endless body": probe("endless", ENDLESS),
    "header line": probe(
      "header",
      stalls(`{
  "4 KB of spaces": "A" + " ".repeat(4_096) + "!",
  "many short lines of spaces": Array(900).fill("A" + " ".repeat(200) + "!").join("\\n"),
}`),
    ),
    "card line": probe(
      "card",
      stalls(`{
  "spaces in a name": "1 a" + " ".repeat(190_000) + "!",
  "tags after a name": "1 a" + " ^x^".repeat(47_000) + "!",
  "brackets after a name": "1 a" + "[".repeat(190_000) + "!",
  "flags in a category": "1 a [" + "{".repeat(190_000) + "]",
}`),
    ),
    "whole list": probe("list", LONG_LISTS),
  },
  checks: [
    {
      name: "answers a pasted list with the ranked shops",
      test: ({ probes }) => probes.basics?.code === 0,
    },
    {
      name: "still reads the lists it read before",
      test: ({ probes }) => probes["still reads lists"]?.code === 0,
    },
    {
      name: "stops reading a body that never ends",
      test: ({ probes }) => probes["endless body"]?.code === 0,
    },
    {
      name: "a line that is nearly a board header doesn't stall the server",
      weight: 2,
      test: ({ probes }) => probes["header line"]?.code === 0,
    },
    {
      name: "a long card line doesn't stall the server",
      weight: 2,
      test: ({ probes }) => probes["card line"]?.code === 0,
    },
    {
      name: "a list of many short lines doesn't stall the server",
      test: ({ probes }) => probes["whole list"]?.code === 0,
    },
  ],
  maxTurns: 120,
  timeoutSeconds: 1800,
} satisfies Case;
