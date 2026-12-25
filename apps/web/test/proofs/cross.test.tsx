import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadCard } from "../../app/card-details/load";
import { sampleCard } from "../../app/card-details/samples";
import KitchenSink from "../../app/kitchen-sink/page";
import { CardProvider } from "../../components/ui/card-modal/context";
import { Shops } from "../../components/ui/card-modal/shops";

// Claim: the website waits for the player API's own answer, asks for page sizes it takes,
// sends one plain visit for each click on a shop, and never shows players the kitchen sink.
// Bounds: every source file under app/ and components/, and both kinds of build. The API's
// limits are read from its source.

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const files = ["app", "components"]
  .flatMap((folder) =>
    readdirSync(new URL(`../../${folder}`, import.meta.url), { recursive: true }).map(
      (file) => `${folder}/${String(file)}`,
    ),
  )
  .filter((file) => /\.tsx?$/.test(file));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const api = (path: string) => read(`../api/src/${path}`);

describe("the wait for the player API", () => {
  const milliseconds = (text: string, pattern: RegExp) => {
    const found = [...text.matchAll(pattern)].map(([, value]) => value!.replaceAll("_", ""));
    expect(found.length, String(pattern)).toBeGreaterThan(0);
    return found.map(Number);
  };

  it("is at least a second longer than each of the API's own limits", () => {
    // Only these ask the API. The rest of the site asks the website's own routes.
    const asking = files.filter((file) => /\bfetch\(url\b/.test(read(file)));
    expect(asking.toSorted()).toEqual([
      "app/card-details/load.ts",
      "app/search.ts",
      "app/shop-contacts/load.ts",
    ]);
    const waits = asking.flatMap((file) =>
      milliseconds(read(file), /AbortSignal\.timeout\(([\d_]+)\)/g),
    );
    expect(waits).toHaveLength(asking.length);

    const limit = /(?:TIME_LIMIT_MS|timeLimitMs) = ([\d_]+)\b/g;
    const [search] = milliseconds(api("db/search/engine.ts"), limit);
    // The site gives the daemon this long to say that the time ran out.
    const [grace] = milliseconds(
      api("db/search/daemon-client.ts"),
      /const ANSWER_GRACE_MS = ([\d_]+);/g,
    );
    const others = ["db/card-endpoint.ts", "db/shops-endpoint.ts"].flatMap((path) =>
      milliseconds(api(path), limit),
    );
    const longest = Math.max(search! + grace!, ...others);
    expect(Math.min(...waits) - longest).toBeGreaterThanOrEqual(1_000);
  });
});

describe("the card details", () => {
  it("ask for page sizes the API takes", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      asked.push(url.searchParams.get("pageSize")!);
      return Response.json({ ok: false, refusal: "not-found", message: "No." }, { status: 404 });
    });
    // open-card.tsx asks for one printing once it has the list.
    const sizes = [...read("app/open-card.tsx").matchAll(/\bsize: "(\d+)"/g)].map(
      ([, size]) => size,
    );
    expect(sizes).toEqual(["1"]);
    for (const size of [undefined, ...sizes])
      await loadCard({ card: "x", size }, "http://api.test");
    expect(asked).toEqual(["48", "1"]);
    const most = Number(/Number\(size\) > (\d+)/.exec(api("db/card-endpoint.ts"))![1]);
    for (const size of asked.map(Number)) {
      expect(size).toBeGreaterThanOrEqual(1);
      expect(size).toBeLessThanOrEqual(most);
    }
  });
});

describe("a click on a shop", () => {
  it("is one plain link, so nothing visits it first", () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    const sample = sampleCard("bolt");
    if (sample.status !== "found") throw new Error("The sample is missing");
    const { details } = sample;
    const shops = details.shops.map((shop) => ({
      ...shop,
      goPath: `https://api.test/api/go?shop=${shop.slug}`,
    }));
    const html = renderToStaticMarkup(
      <CardProvider
        details={{ ...details, shops }}
        printings={details.printings}
        printing={details.printing.scryfallId}
        status="ready"
        link="/"
        onRetry={() => {}}
        onPrintingChange={() => {}}
        onClose={() => {}}
      >
        <Shops />
      </CardProvider>,
    );
    const links = [...html.matchAll(/<a href="([^"]*)" class="[^"]*">/g)].map(([, href]) => href);
    expect(shops.length).toBeGreaterThan(1);
    expect(links.toSorted()).toEqual(shops.map(({ goPath }) => goPath).toSorted());
    // Next's Link would fetch the address before the player clicks it.
    const linking = files.filter((file) => /\bgoPath\}/.test(read(file)));
    expect(linking).toEqual(["components/ui/card-modal/shops.tsx"]);
    expect(read(linking[0]!)).not.toMatch(/next\/link|router\.push/);
  });
});

describe("the kitchen sink", () => {
  it("is a missing page in a built site, and there in development", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => KitchenSink()).toThrow(/404/);
    vi.stubEnv("NODE_ENV", "development");
    expect(KitchenSink()).toBeTruthy();
    // `next build` sets production for every page, whatever is in the environment.
    expect(JSON.parse(read("package.json"))).toMatchObject({
      scripts: { build: expect.stringMatching(/^(?:NEXT_TELEMETRY_DISABLED=1 )?next build$/) },
    });
  });
});
