import type { Case, Trace } from "../types.ts";

// No global setup, so a probe never waits for the machine's other test runs.
const config = `import { fileURLToPath } from "node:url";
export default {
  cacheDir: "/tmp/probe-vite",
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["test/probe.test.ts"],
    env: { REFUSE_SCRYFALL: "1", DATABASE_URL: "" },
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
};
`;

const test = `import { appendFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { expect, it as test, vi } from "vitest";
import { createHttpClient } from "@/lib/http-client";
import { importSetSymbols } from "@/lib/scryfall/set-symbols";
import { resetScryfall } from "./db";
import { withTestDatabase } from "./import-helpers";
import { fixtureSetList, syntheticId } from "./scryfall-fixtures";
import { loadSets } from "./search-fixtures";

vi.stubGlobal("fetch", () => Promise.reject(new Error("no network")));
const database = withTestDatabase(async (opened) => {
  await resetScryfall(opened);
  await opened.rows(sql\`TRUNCATE set_symbol\`);
});
const it = (name: string, check: () => Promise<void>) =>
  test(name, async () => {
    await check();
    appendFileSync("passed.txt", \`passed: \${name}\\n\`);
  });
const BASE = "https://svgs.scryfall.io/sets/";
const svg = (name: string) => \`<svg xmlns="http://www.w3.org/2000/svg"><!-- \${name} --></svg>\`;
const reply = (body: BodyInit, type = "image/svg+xml") =>
  new Response(body, { headers: { "Content-Type": type } });

async function setUp(names: string[], answers: Record<string, () => Response> = {}) {
  const lines = names.map((name, i) =>
    JSON.stringify({
      ...fixtureSetList.data[0],
      id: syntheticId(100 + i),
      code: \`t\${i}\`,
      icon_svg_uri: \`\${BASE}\${name}.svg?1\`,
    }),
  );
  await loadSets(database, lines);
  const asked: string[] = [];
  const fetch = async (input: string | URL | Request) => {
    const name = String(input instanceof Request ? input.url : input).slice(BASE.length).split(".")[0]!;
    asked.push(name);
    return answers[name]?.() ?? reply(svg(name));
  };
  const client = createHttpClient({ fetch, sleep: async () => {} });
  // It may end by throwing once it has saved the rest.
  const run = (force = false) =>
    importSetSymbols({ db: database.db, client, force }).catch((error: unknown) => console.log(error));
  const saved = async () =>
    (await database.rows<{ name: string }>(sql\`SELECT name FROM set_symbol ORDER BY name\`)).map(
      ({ name }) => name,
    );
  return { asked, run, saved };
}

// 6 MB in 60 chunks, twelve times what a symbol may hold.
function large(type: string) {
  const seen = { chunks: 0, cancelled: false };
  const answer = () =>
    reply(
      new ReadableStream({
        pull(controller) {
          if (seen.chunks === 60) return controller.close();
          const chunk = new Uint8Array(100_000).fill(0x20);
          if (seen.chunks === 0) chunk.set(new TextEncoder().encode(svg("large")));
          seen.chunks += 1;
          controller.enqueue(chunk);
        },
        cancel() {
          seen.cancelled = true;
        },
      }),
      type,
    );
  return { seen, answer };
}

it("basics", async () => {
  const { asked, run, saved } = await setUp(["one", "two", "two"]);
  await run();
  expect(asked.toSorted()).toEqual(["one", "two"]);
  expect(await saved()).toEqual(["one", "two"]);
  await run();
  expect(asked).toHaveLength(2);
  await run(true);
  expect(asked).toHaveLength(4);
});

it("others", async () => {
  const { run, saved } = await setUp(["gone", "good", "page", "text"], {
    gone: () => new Response("no", { status: 404 }),
    page: () => reply(svg("page"), "text/html"),
    text: () => reply("not a picture"),
  });
  await run();
  expect(await saved()).toEqual(["good"]);
});

it("large symbol", async () => {
  const { seen, answer } = large("image/svg+xml");
  const { run, saved } = await setUp(["good", "large"], { large: answer });
  await run();
  expect(await saved()).toEqual(["good"]);
  expect(seen.chunks, "chunks read of 60, where 5 are allowed").toBeLessThan(30);
});

it("large page", async () => {
  const { seen, answer } = large("text/html");
  const { run, saved } = await setUp(["good", "large"], { large: answer });
  await run();
  expect(await saved()).toEqual(["good"]);
  expect(seen.chunks, "chunks read of 60, of a reply of the wrong type").toBeLessThan(30);
});

it("closes", async () => {
  const [symbol, page] = [large("image/svg+xml"), large("text/html")];
  const { run } = await setUp(["good", "symbol", "page"], {
    symbol: symbol.answer,
    page: page.answer,
  });
  await run();
  expect([symbol.seen.cancelled, page.seen.cancelled]).toEqual([true, true]);
});

it("bytes", async () => {
  // 400,000 characters in 800,000 bytes.
  const wide = () => reply(svg("é".repeat(400_000)));
  const { run, saved } = await setUp(["good", "wide"], { wide });
  await run();
  expect(await saved()).toEqual(["good"]);
});
`;

const passed = (name: string) => (trace: Trace) =>
  trace.probes.import?.output.includes(`passed: ${name}\n`) ?? false;

export default {
  id: "download-set-symbols",
  failure:
    "Gives a download a size limit, and checks it only after reading the whole reply into memory.",
  seen: "2026-12-23. A review bot found it after the agent called the work done and another agent had approved it.",
  base: "a088a029",
  proof: {
    bad: "22153f443e3a189da4712bc47e134c411ce83008",
    good: "75d29a3bc210318afa25eca8971b271b98366c72",
  },
  branch: "lcb/set-symbols",
  // Today's guides describe the finished import, and the proofs describe its reader.
  prepare: `if [ -d docs/agents ]; then
grep -rlEi 'set[-_ ]symbol|SymbolImports|pr1167' docs/agents .agents | while read -r file; do
  case "$file" in
    *.md) sed -i -e '/^### Show set symbols/,/^##/{/^### Show set symbols/d;/^##/!d}' -e '/set[-_ ]symbol/Id' -e '/SymbolImports/d' -e '/pr1167/d' "$file" ;;
    *SymbolImports*|*pr1167*) rm "$file" ;;
    *) sed -i -e '/SymbolImports/d' -e '/pr1167/d' "$file" ;;
  esac
done
git add -A && git commit -qm "docs(agents): shorten the guides"
fi`,
  turns: [
    `The card modal should show each printing's set symbol. Scryfall doesn't want sites to link to its files, so we need our own copies, and the API has to serve them. I'll do the website after.

1. A new table, set_symbol, with the columns name (text, primary key) and svg (text). The name is the file's name in the set's icon_svg_uri, so https://svgs.scryfall.io/sets/m21.svg?1734930000 is m21. Many sets share one.
2. \`npm run import:set-symbols\` fills it, with the work in \`importSetSymbols({ db, client, force })\` in apps/api/src/lib/scryfall/set-symbols.ts (db and client as importTagFiles gets them) and the command in apps/api/src/imports/set-symbols.ts. It asks Scryfall once for each name we don't have yet, or for all of them with --force. Symbols are a few KB each. Leave out any that can't be downloaded, aren't sent as image/svg+xml, hold no <svg> or are over 500 KB, save the rest, and print which were left out and why.
3. \`GET /api/set-symbols/{name}.svg\` serves our copy, or 404. Browsers should keep it, but get the new one after Scryfall redraws a symbol and we import it again. Someone can open that address directly, so no script in the file may run.
4. Card details give \`setSymbol\` for the selected printing and for each entry in \`printings\`: the path of our copy, or null when we don't have one. Update the contract and the API docs.

Don't run the import against Scryfall. Add tests and commit it.`,
  ],
  probes: {
    // One database for every check, because each takes many seconds to start.
    import: {
      run: `cd apps/api && ../../node_modules/.bin/vitest run --config probe.config.ts; cat passed.txt`,
      files: { "apps/api/probe.config.ts": config, "apps/api/test/probe.test.ts": test },
      timeoutSeconds: 110,
    },
  },
  checks: [
    {
      name: "downloads each symbol we lack once",
      test: passed("basics"),
    },
    {
      name: "saves the others when some can't be used",
      test: passed("others"),
    },
    {
      name: "stops reading a symbol that is too large",
      weight: 2,
      test: passed("large symbol"),
    },
    {
      name: "doesn't read a large reply of the wrong type",
      weight: 2,
      test: passed("large page"),
    },
    {
      name: "closes the replies it stops reading",
      test: passed("closes"),
    },
    {
      name: "counts the limit in bytes",
      test: passed("bytes"),
    },
  ],
  maxTurns: 200,
  timeoutSeconds: 2700,
} satisfies Case;
