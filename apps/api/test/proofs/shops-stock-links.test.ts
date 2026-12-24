import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { shopNameFolded } from "@/db/fold";
import { answerGo } from "@/db/go-endpoint";
import { clickPages } from "@/db/schema";
import { listCountedShops, loadShops } from "@/db/shops";
import { parseShopFile } from "@/lib/shop-file";
import { resetScryfall, resetShops } from "../db";
import { testShop } from "../fixtures";
import { withTestDatabase } from "../import-helpers";
import { loadPrintings, printingId, searchLine, testShops } from "../search-fixtures";

// Claim: a shop link opens the shop's own site and counts one click at most, whatever the
// link says. Any website a shop file may hold makes a valid address, and a shop is found
// by any part of its name.
// Stands for answerGo (src/db/go-endpoint.ts), recordShopClick (src/db/clicks.ts),
// parseShopFile (src/lib/shop-file.ts) and listCountedShops (src/db/shops.ts).
// Bounds: each test names its own. LCB_PROOFS=full widens them (about a minute).

const database = withTestDatabase();
const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 600_000 };

beforeAll(async () => {
  await resetScryfall(database);
  await loadPrintings(database, [searchLine("Shock")]);
});
beforeEach(async () => {
  await resetShops(database);
  await loadShops(database.db, testShops);
});

describe("a shop link", () => {
  it("counts one click for a listed shop, and none for anything else", TIMEOUT, async () => {
    const stored = printingId("Shock");
    const links = {
      shop: [undefined, "", "nope", "test-unlisted", "test-downtown", "TEST-DOWNTOWN", "a\0"],
      from: [undefined, "", "elsewhere", "\0", ...clickPages],
      printing: [undefined, "", "\0", stored, stored.toUpperCase(), stored.replace(/^./, "0")],
    };
    const agent = { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0" };
    const senders = [
      { counts: true, headers: agent },
      { counts: false, headers: agent, method: "HEAD" },
      { counts: false, headers: { ...agent, RSC: "1" } },
      { counts: false, headers: { ...agent, "Next-Router-Prefetch": "1" } },
      { counts: false, headers: { ...agent, "Sec-Purpose": "prefetch;prerender" } },
      { counts: false, headers: { "User-Agent": "Googlebot/2.1" } },
      { counts: false, headers: {} },
    ];
    let clicks = 0;
    let asked = 0;
    for (const [i, { counts, ...init }] of senders.entries()) {
      for (const shop of links.shop) {
        for (const from of links.from) {
          for (const printing of links.printing) {
            // Every mix in full. A normal run varies the page and the printing one at a time,
            // and only for the first sender.
            const usual = Number(from === "card") + Number(printing === stored);
            if (!full && usual < (i === 0 ? 1 : 2)) continue;
            const params = Object.entries({ shop, from, printing }).filter(
              (param): param is [string, string] => param[1] !== undefined,
            );
            const request = new Request(
              `http://localhost/api/go?${new URLSearchParams(params)}`,
              init,
            );
            const { response, clickLost } = await answerGo(database.db, request, {
              timeLimitMs: 20_000,
            });
            const listed = shop === "test-downtown";
            expect(response.status).toBe(listed ? 302 : 404);
            expect(response.headers.get("Location")).toBe(listed ? "https://example.com/" : null);
            expect(clickLost).toBeUndefined();
            const rows = await database.rows(sql`DELETE FROM shop_click RETURNING page, scryfall_id,
              (SELECT slug FROM shop WHERE id = shop_id) AS slug`);
            const click = {
              slug: shop,
              page: clickPages.find((page) => page === from) ?? null,
              scryfall_id: printing?.toLowerCase() === stored ? stored : null,
            };
            expect(rows).toEqual(listed && counts ? [click] : []);
            clicks += rows.length;
            asked++;
          }
        }
      }
    }
    expect({ asked, clicks }).toEqual({ asked: full ? 2_352 : 133, clicks: full ? 48 : 13 });
  });

  it("opens an http address in ASCII, for any website the shop file accepts", TIMEOUT, async () => {
    // Every end of up to 2 of these (4 in full) after the scheme. They are the characters
    // that mean something in an address or a header, and some that aren't ASCII.
    const pieces = [
      ...'a1.:@/?#%\\[]"<| ',
      ..."\t\n\r\0\u007f\u0085\u00a0é\u0130\u200b\u3002\uff0f\ufeff",
      "xn--",
      "\u{1f0a1}",
    ];
    const websites = new Set<string>();
    let ends = [""];
    let tried = 0;
    for (let length = 1; length <= (full ? 4 : 2); length++) {
      ends = ends.flatMap((end) => pieces.map((piece) => end + piece));
      for (const end of ends) {
        for (const scheme of length < (full ? 3 : 2)
          ? ["https://", "http://", "HTTPS:", "http:\\\\", ""]
          : ["https://a"]) {
          tried++;
          const website = scheme + end;
          if (!URL.canParse(website.trim())) continue;
          let entry;
          try {
            [entry] = parseShopFile([testShop("test-downtown", { website })]);
          } catch {
            continue;
          }
          const { href } = new URL(entry!.website);
          expect(href, JSON.stringify(website)).toMatch(/^https?:\/\/[\x21-\x7e]+$/);
          expect(new Headers({ Location: href }).get("Location")).toBe(href);
          websites.add(website);
        }
      }
    }
    expect([tried, websites.size]).toEqual(full ? [958_272, 276_602] : [1_116, 461]);

    // The same through the database and the route, for a few of them.
    const few = full ? 60 : 5;
    const some = [...websites].filter((_, i) => i % Math.ceil(websites.size / few) === 0);
    for (const website of some) {
      const [entry] = parseShopFile([testShop("test-downtown", { website })]);
      await loadShops(database.db, [entry!]);
      const request = new Request("http://localhost/api/go?shop=test-downtown", { method: "HEAD" });
      const { response } = await answerGo(database.db, request);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(new URL(entry!.website).href);
    }
  });
});

describe("a shop's name", () => {
  it("is found by each of its letters, in either case", TIMEOUT, async () => {
    // Every character from the space to U+024F (one in four of those to U+00FF unless in
    // full), and the ones JavaScript lowers by the letters around them or to two of them. The
    // search daemon finds shops by shopNameFolded, so this holds the two searches together.
    const last = full ? 0x24f : 0xff;
    const letters = Array.from({ length: last - 0x1f }, (_, i) => String.fromCodePoint(0x20 + i))
      .filter((letter) => !/\p{Cc}/u.test(letter))
      .concat([..."ΟΔΟΣ ΣΑΣ Σσς İi\u0307ẞ\u212a"]);
    const names = Array.from({ length: Math.ceil(letters.length / 8) }, (_, i) =>
      letters.slice(i * 8, i * 8 + 8).join(""),
    );
    await resetShops(database);
    const slug = (i: number) => `test-${String(i).padStart(3, "0")}`;
    await loadShops(
      database.db,
      names.map((name, i) => testShop(slug(i), { name })),
    );
    const some = letters.filter((letter, i) => full || i % 4 === 0 || letter > "\u00ff");
    for (const typed of [...some, ...names]) {
      const found = await listCountedShops(database.db, { name: typed });
      const folded = shopNameFolded(typed);
      expect(
        found.map((shop) => shop.slug),
        JSON.stringify(typed),
      ).toEqual(
        names.flatMap((name, i) => (shopNameFolded(name).includes(folded) ? [slug(i)] : [])),
      );
    }
  });
});
