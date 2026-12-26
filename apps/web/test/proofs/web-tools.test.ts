// Proofs about the card modal, run on the real components: useCardDetails and Opened
// (app/open-card.tsx), CardProvider (components/ui/card-modal/context.tsx), its listings.ts,
// CardLink and loadCard. Each covers every value of a finite domain, which its comment names.
// A normal run takes a small domain. LCB_PROOFS=full takes the whole one.
import type {
  CardFound,
  Condition,
  Finish,
  PrintingShop,
  StockLine,
} from "@localcardboard/contracts";
import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { loadCard } from "../../app/card-details/load";
import { sampleCard } from "../../app/card-details/samples";
import { CardLink } from "../../components/ui/card-modal/card-link";
import {
  type CardDetails,
  type CardModalProps,
  CardProvider,
  useCardFace,
  useCardSelection,
  useCardShops,
} from "../../components/ui/card-modal/context";
import {
  age,
  filterOptions,
  label,
  matchingShops,
  NO_FILTERS,
  reported,
  SORTS,
  type Sort,
  summary,
} from "../../components/ui/card-modal/listings";
import { draw, found, gone, openCard } from "../tiny-browser";

const full = process.env.LCB_PROOFS === "full";

const line = (details: Partial<StockLine>): StockLine => ({
  finish: "nonfoil",
  condition: "near_mint",
  language: "en",
  inStock: true,
  quantity: 1,
  shopPrice: null,
  lastUpdated: "2026-12-01T00:00:00.000Z",
  ...details,
});

/** What the modal's parts read, for these props. */
function read(props: CardModalProps & { details: CardDetails }) {
  let card: (ReturnType<typeof useCardSelection> & ReturnType<typeof useCardShops>) | undefined;
  const Read = () => {
    card = { ...useCardSelection(), ...useCardShops() };
    return null;
  };
  const children = createElement(Read);
  renderToStaticMarkup(createElement(CardProvider, { ...props, children }));
  return card!;
}

describe("an open card", () => {
  // A card with printings a and b on its first page and c on its second. From three addresses,
  // every order of up to `steps` things a player or the API can do: choose a printing in the
  // strip or with a missing one's button, ask for more, try again, and answer or drop any request,
  // also in the moment between a choice and React drawing it.
  type Page = Awaited<ReturnType<typeof openCard>>;
  /** What the API has said: the printings that are missing, and whether the last page came. */
  type Said = { missing: Set<string>; last: boolean };
  function moves({ asked, shown }: Page, said: Said) {
    const { status, details, printing, printings, more, onMore, onRetry, onPrintingChange } =
      shown();
    const answers = asked
      .filter(({ over }) => !over)
      .flatMap((one) => {
        const failed = () => one.answer({ status: "failed" });
        const more = () => {
          said.last = true;
          one.answer(found("a", ["c"]));
        };
        if (one.cursor) return [more, failed];
        const id = one.printing;
        const missing = () => {
          said.missing.add(id!);
          const others = ["a", "b"].filter((other) => other !== id);
          // Once the list is here, the modal asks for a page of one printing.
          one.answer(gone(others, printings.length ? "a" : "b"));
        };
        return [
          () => one.answer(found(id ?? "a", ["a", "b"], { nextCursor: "b" })),
          ...(id ? [missing] : []),
          () => one.answer({ status: "missing" }),
          () => one.drop(),
        ];
      });
    const lost = status === "gone" || status === "missing" || (status === "failed" && !details);
    const offered = (lost ? printings.slice(0, status === "failed" ? 0 : 1) : printings)
      .map(({ scryfallId }) => scryfallId)
      // Only the button can offer the printing already chosen.
      .filter((id) => lost || id !== printing);
    const choices = offered.map((id) => () => onPrintingChange(id));
    const plain = [
      ...answers,
      ...choices,
      ...(more && !lost ? [() => onMore!()] : []),
      ...(status === "failed" ? [onRetry] : []),
    ];
    const between = choices.flatMap((choose) => answers.map((one) => () => (choose(), one())));
    return [...plain, ...between];
  }

  async function follow(address: string, path: number[]) {
    const page = await openCard(address);
    await page.wait(80);
    const said: Said = { missing: new Set(), last: false };
    let before: string[] = [];
    let stepped = false;
    for (const move of path) {
      const { printing } = page.shown();
      before = page.shown().printings.map(({ scryfallId }) => scryfallId);
      moves(page, said)[move]!();
      await page.wait(80);
      stepped ||= printing !== undefined && page.shown().printing !== printing;
    }
    const { status, details, printing, printings, more } = page.shown();
    const listed = printings.map(({ scryfallId }) => scryfallId);
    if (status === "gone") expect(listed).not.toContain(printing);
    // Printings keep their places, so stepping and the count stay right. Only a missing one may go.
    const kept = before.filter((id) => !said.missing.has(id) || listed.includes(id));
    expect(listed.slice(0, kept.length)).toEqual(kept);
    expect(new Set(listed).size).toBe(listed.length);
    if (listed.length) expect(more).toBe(!said.last);
    for (const { cursor } of page.asked) expect([null, "b"]).toContain(cursor);
    if (status === "ready") {
      expect(listed).toContain(printing);
      expect(details!.printing.scryfallId).toBe(printing);
      expect(details!.shops.map(({ slug }) => slug)).toEqual([printing]);
      const entry = printings.find(({ scryfallId }) => scryfallId === printing)!;
      expect(entry.shopCount).toBe(details!.shops.length);
    }
    if (details) {
      // While another printing loads, the last one's shops are gone.
      const own = details.printing.scryfallId === printing;
      const { current, shops } = read({ ...page.shown(), details });
      expect(current).toBe(own ? details : undefined);
      expect(shops.map(({ slug }) => slug)).toEqual(own ? [printing] : []);
    }
    const waiting = page.asked
      .filter(({ over, cursor }) => !over && !cursor)
      .map((one) => one.printing);
    if (status === "ready" && waiting.length) {
      // After a step, one printing beside the chosen one can be on its way.
      expect(stepped).toBe(true);
      expect(waiting).toHaveLength(1);
      expect(Math.abs(listed.indexOf(waiting[0]!) - listed.indexOf(printing!))).toBe(1);
    } else expect(waiting).toEqual(status === "loading" ? [printing ?? null] : []);
    const next = moves(page, said).length;
    await page.close();
    return next;
  }

  it("lists the selected printing once, with its own shops, and loads just that and one beside it", async () => {
    const steps = full ? 6 : 3;
    let paths = 0;
    const explore = async (address: string, path: number[]) => {
      const next = await follow(address, path);
      paths++;
      for (let move = 0; path.length < steps && move < next; move++)
        await explore(address, [...path, move]);
    };
    for (const printing of ["", "&printing=a", "&printing=c"])
      await explore(`/?card=bolt${printing}`, []);
    expect(paths).toBeGreaterThan(full ? 20_000 : 90);
  }, 600_000);

  // Every way a request can end: each reply, an error status and a lost connection.
  it("can ask for more printings again however the last request for them ended", async () => {
    const ends = [
      found("a", ["c"], { nextCursor: "c" }),
      gone(["a"]),
      { status: "missing" },
      { status: "failed" },
    ] as const;
    for (const end of [...ends, "error", "dropped"] as const) {
      const page = await openCard("/?card=bolt&printing=a");
      await page.wait(80);
      page.asked[0]!.answer(found("a", ["a", "b"], { nextCursor: "b" }));
      await page.wait();
      page.shown().onMore!();
      page.shown().onMore!();
      expect(page.asked).toHaveLength(2);
      if (end === "dropped") page.asked[1]!.drop();
      else if (end === "error") page.asked[1]!.answer({ status: "failed" }, false);
      else page.asked[1]!.answer(end);
      await page.wait();
      page.shown().onMore!();
      expect(page.asked).toHaveLength(3);
      await page.close();
    }
  });
});

describe("a player's way back from a card", () => {
  type Entry = { address: string; state: unknown };
  const SITE = "https://web.test";
  /** Next marks every entry it makes. */
  const marked = { __NA: true };
  const isCard = (address: string) => new URL(address).searchParams.has("card");

  /** What the page itself can do to its history entry: the entry it adds or changes, or a step back. */
  async function pageMoves({ address, state: kept }: Entry) {
    const moves: ((entries: Entry[], at: number) => [Entry[], number])[] = [];
    const add = (entry: Entry) =>
      moves.push((entries, at) => [[...entries.slice(0, at + 1), entry], at + 1]);
    const change = (entry: Entry) => moves.push((entries, at) => [entries.with(at, entry), at]);
    if (!isCard(address)) {
      const { default: Home } = await import("../../app/page");
      const params = Object.fromEntries(new URL(address).searchParams);
      const stream = await renderToReadableStream(
        await Home({ searchParams: Promise.resolve(params) }),
      );
      await stream.allReady;
      const html = await new Response(stream).text();
      const links = [...html.matchAll(/href="([^"]*card=[^"]*)"/g)];
      for (const [, href] of links) {
        const link = CardLink({ href: href!.replaceAll("&amp;", "&"), children: null });
        const pushState = (next: unknown, _: string, url: string) =>
          add({ address: new URL(url, SITE).href, state: { ...marked, ...(next as object) } });
        vi.stubGlobal("history", { pushState });
        link.props.onClick!({ preventDefault() {} } as never);
        vi.unstubAllGlobals();
      }
      return moves;
    }
    for (const id of ["a", "b"]) {
      const page = await openCard(address, { state: kept });
      await page.wait(80);
      page.asked[0]!.answer(found(id, ["a", "b"]));
      await page.wait(200);
      change({ address: page.location.href, state: page.history.state });
      page.shown().onClose();
      const [closed] = page.replace.mock.calls;
      if (closed) change({ address: new URL(closed[0], SITE).href, state: marked });
      else {
        // The test below checks what is before each of these entries.
        expect(kept).toMatchObject({ fromResults: true });
        expect(page.history.back).toHaveBeenCalledOnce();
        moves.push((entries, at) => [entries, at - 1]);
      }
      await page.close();
    }
    return moves;
  }

  // Every history of up to six entries that a player can make from another site, a search or
  // a card's link, by opening either of two cards, choosing either of two printings, closing,
  // going back or forward and searching again. A browser keeps an entry's state on a reload.
  it("goes to the results the card was opened from", async () => {
    vi.stubEnv("API_BASE_URL", undefined);
    onTestFinished(() => void vi.unstubAllEnvs());
    const results = { address: `${SITE}/?mode=mock&q=lightning`, state: marked };
    const other = { address: `${SITE}/?mode=mock&q=strike`, state: marked };
    const link = { address: `${SITE}/?card=bolt&mode=mock`, state: marked };
    const elsewhere = { address: "https://elsewhere.test/", state: null };
    const known = new Map<string, Awaited<ReturnType<typeof pageMoves>>>();
    const seen = new Set<string>();
    const todo: [Entry[], number][] = [
      [[elsewhere, results], 1],
      [[elsewhere, link], 1],
    ];
    let opened = 0;
    for (let next = todo.pop(); next; next = todo.pop()) {
      const [entries, at] = next;
      const key = JSON.stringify(next);
      if (at < 0 || at >= entries.length || entries.length > 6 || seen.has(key)) continue;
      seen.add(key);
      for (const [i, { address, state }] of entries.entries()) {
        if (!(state as { fromResults?: boolean } | null)?.fromResults) continue;
        opened++;
        const page = new URL(address).searchParams;
        page.delete("card");
        page.delete("printing");
        const before = new URL(entries[i - 1]!.address);
        expect(before.origin).toBe(SITE);
        expect([...before.searchParams].toSorted()).toEqual([...page].toSorted());
      }
      todo.push([entries, at - 1], [entries, at + 1]);
      const entry = entries[at]!;
      if (entry === elsewhere || entry.address === elsewhere.address) continue;
      todo.push([[...entries.slice(0, at + 1), other], at + 1]);
      const own = JSON.stringify(entry);
      if (!known.has(own)) known.set(own, await pageMoves(entry));
      for (const move of known.get(own)!) todo.push(move(entries, at));
    }
    expect(opened).toBeGreaterThan(1_000);
  });
});

describe("a printing's faces", () => {
  // Every printing of up to 5 faces with no picture, one, or two of which the first is face 0's.
  // Nothing checks that Scryfall sends no third picture. A card has two sides, so it can't.
  it("are each shown once across the sides a player can turn to", async () => {
    const sample = sampleCard("bolt");
    if (sample.status !== "found") throw new Error("The sample is missing");
    const { details } = sample;
    let card: ReturnType<typeof useCardFace> | undefined;
    const Read = () => {
      card = useCardFace();
      return null;
    };
    for (let count = 1; count <= 5; count++) {
      const all = Array.from({ length: count }, (_, face) => ({
        ...details.card,
        name: `${face}`,
      }));
      const second = Array.from({ length: count - 1 }, (_, i) => [0, i + 1]);
      for (const pictures of [[], ...all.map((_, face) => [face]), ...second]) {
        const urls = { thumb: "", grid: "", display: "" };
        const images = pictures.map((face) => ({ face, name: "", urls }));
        const printing = { ...details.printing, images };
        const faces = all as unknown as CardFound["faces"];
        const drawn = await draw(
          createElement(CardProvider, {
            details: { ...details, printing, faces },
            printing: printing.scryfallId,
            printings: [],
            status: "ready",
            link: "/",
            onRetry() {},
            onPrintingChange() {},
            onClose() {},
            children: createElement(Read),
          }),
        );
        const names = () => card!.faces.map(({ name }) => name);
        const sides = [names()];
        card!.turn();
        await drawn.wait();
        if (card!.side === 1) sides.push(names());
        expect(sides.flat()).toEqual(all.map(({ name }) => name));
        expect(sides).toHaveLength(Math.max(1, pictures.length));
        await drawn.close();
      }
    }
  });
});

describe("the shops with a printing", () => {
  const PRICES = [null, "0.99", "1.00", "10.00"];
  const DAYS = ["2026-12-01T09:00:00.000Z", "2026-12-01T10:00:00.000Z", "2026-12-02T00:00:00.000Z"];
  const cents = (price: string | null) =>
    price === null ? Infinity : Number(BigInt(price.replace(".", "")));
  const shop = (name: string, distanceMiles: number | undefined, ...lines: StockLine[]) =>
    ({ slug: name, name, distanceMiles, openNow: "unknown", goPath: "", lines }) as PrintingShop;
  /** What the shops are sorted by. Sorting two shops hides one that says "after" both ways round. */
  function comparator(sort: Sort) {
    const sorted = vi.spyOn(Array.prototype, "toSorted");
    matchingShops([shop("a", 0, line({})), shop("b", 0, line({}))], NO_FILTERS, sort);
    const compare = sorted.mock.lastCall![0] as (a: PrintingShop, b: PrintingShop) => number;
    sorted.mockRestore();
    return (a: PrintingShop, b: PrintingShop) => Math.sign(compare(a, b));
  }

  // The order only compares two shops' prices, distances, times and names, so a few values of
  // each, and a missing one, stand for every three shops: 128 shops, 6.3 million triples.
  it("have one order for each sort, whatever order they arrive in", () => {
    const shops = [undefined, 0, 1.5, 20].flatMap((miles) =>
      ["Ann’s", "bolt", "Čapek", "Bolt"].flatMap((name) =>
        PRICES.flatMap((shopPrice) =>
          DAYS.slice(1).map((lastUpdated) => shop(name, miles, line({ shopPrice, lastUpdated }))),
        ),
      ),
    );
    for (const sort of SORTS) {
      const compare = comparator(sort);
      const table = shops.map((a) => shops.map((b) => compare(a, b)));
      // All that the sort reads. Shops keep the order they came in only when this is the same.
      const facts = shops.map(({ name, distanceMiles = 0, lines: [only] }) => {
        const { shopPrice, lastUpdated } = only!;
        return `${name} ${distanceMiles} ${{ shop: "", price: shopPrice, freshness: lastUpdated }[sort]}`;
      });
      for (const [a, row] of table.entries()) {
        for (const [b, ab] of row.entries()) {
          const next = table[b]!;
          let right = ab === -next[a]! && (ab === 0) === (facts[a] === facts[b]);
          for (let c = 0; ab <= 0 && c < shops.length; c++)
            if (next[c]! <= 0 && row[c] !== Math.sign(ab + next[c]!)) right = false;
          if (!right) throw new Error(`${sort}: ${facts[a]} and ${facts[b]}`);
        }
      }
      const sorted = matchingShops(shops.toReversed(), NO_FILTERS, sort);
      expect(sorted).toHaveLength(shops.length);
      for (const [i, one] of sorted.slice(1).entries())
        expect(compare(sorted[i]!, one)).toBeLessThanOrEqual(0);
    }
  });

  // Every pair of shops with one or two listings at 4 prices, and every price to `top`, in one shop.
  it("compare by their lowest price, to the cent", () => {
    const lists = [
      ...PRICES.map((one) => [one]),
      ...PRICES.flatMap((a) => PRICES.map((b) => [a, b])),
    ];
    const shops = lists.map((prices, i) =>
      shop(`${i}`, 0, ...prices.map((shopPrice) => line({ shopPrice }))),
    );
    const lowest = lists.map((prices) => Math.min(...prices.map(cents)));
    const compare = comparator("price");
    for (const [a, one] of shops.entries())
      for (const [b, two] of shops.entries())
        if (lowest[a] !== lowest[b])
          expect(compare(one, two)).toBe(lowest[a]! < lowest[b]! ? -1 : 1);

    const top = full ? 1_000_000 : 10_000;
    const amounts = Array.from({ length: top }, (_, i) => i);
    // The largest price the database holds, and each side of every added digit.
    for (let digits = 10 ** 6; digits <= 10 ** 10; digits *= 10)
      amounts.push(digits - 1, digits % 10 ** 10);
    const written = (amount: number) =>
      `${Math.floor(amount / 100)}.${`${amount % 100}`.padStart(2, "0")}`;
    const mixed = amounts.toSorted((a, b) => ((a * 7919) % 10_007) - ((b * 7919) % 10_007));
    const lines = mixed.map((amount) => line({ shopPrice: written(amount) }));
    const [sorted] = matchingShops([{ ...shop("one", 0), lines }], NO_FILTERS, "price");
    expect(sorted!.lines.map(({ shopPrice }) => shopPrice)).toEqual(
      amounts.toSorted((a, b) => a - b).map(written),
    );
  }, 60_000);

  // Every list of up to `most` listings with 5 prices and 3 counts. Each listing only updates
  // the lowest, the highest and the sum so far, so longer lists add nothing new.
  it("never state a price or a number of copies that no listing gives", () => {
    const kinds = [null, "0.00", "0.99", "1.00", "10.00"].flatMap((shopPrice) =>
      [null, 1, 2].map((quantity) => line({ shopPrice, quantity })),
    );
    const most = full ? 4 : 2;
    let lists: StockLine[][] = [[]];
    let checked = 0;
    for (let length = 1; length <= most; length++) {
      lists = lists.flatMap((list) => kinds.map((one) => [...list, one]));
      for (const lines of lists) {
        const prices = lines
          .flatMap(({ shopPrice }) => shopPrice ?? [])
          .toSorted((a, b) => cents(a) - cents(b));
        const [low, high] = [prices[0], prices.at(-1)];
        const { count, range, unpriced } = summary(lines);
        if (low === undefined) expect([range, unpriced]).toEqual([false, undefined]);
        else {
          expect(range).toBe(low === high ? `$${low}` : `$${low}–$${high}`);
          const missing = lines.length - prices.length;
          expect(unpriced).toBe(missing ? `${missing} without a price` : undefined);
        }
        const known = lines.every(({ quantity }) => quantity !== null);
        const copies = lines.reduce((sum, { quantity }) => sum + (quantity ?? 0), 0);
        expect(count.split(" · ")[1]).toBe(
          known ? `${copies} ${copies === 1 ? "copy" : "copies"}` : "In stock",
        );
        checked++;
      }
    }
    expect(checked).toBe(full ? 54_240 : 240);
  });

  // The API writes every time alike (apps/api/test/proofs/web-tools.test.ts).
  it("reported their newest listing a whole number of hours or days ago", () => {
    for (const a of DAYS)
      for (const b of DAYS)
        expect(reported(shop("one", 0, line({ lastUpdated: a }), line({ lastUpdated: b })))).toBe(
          new Date(Math.max(Date.parse(a), Date.parse(b))).toISOString(),
        );
    const now = Date.parse("2026-12-23T12:00:00.000Z");
    for (let hours = -48; hours <= 10_000; hours++) {
      for (const ms of [0, 1, 3_599_999]) {
        const days = Math.floor(hours / 24);
        const expected =
          hours < 1
            ? "in the last hour"
            : hours === 1
              ? "1 hour ago"
              : hours < 24
                ? `${hours} hours ago`
                : days === 1
                  ? "yesterday"
                  : `${days} days ago`;
        const then = new Date(now - hours * 3_600_000 - ms).toISOString();
        if (age(then, now) !== expected) throw new Error(`${then}: ${age(then, now)}`);
      }
    }
  });

  // The types make both lists whole.
  it("can be filtered by every finish and condition, each by its name", () => {
    const finishes: Record<Finish, true> = { nonfoil: true, foil: true, etched: true };
    const conditions: Record<Condition, string> = {
      near_mint: "Near Mint",
      lightly_played: "Lightly Played",
      moderately_played: "Moderately Played",
      heavily_played: "Heavily Played",
      damaged: "Damaged",
    };
    for (const finish of Object.keys(finishes) as Finish[])
      expect(filterOptions([shop("one", 0, line({ finish }))], [], NO_FILTERS).finish).toEqual([
        finish,
      ]);
    for (const [condition, name] of Object.entries(conditions) as [Condition, string][]) {
      expect(
        filterOptions([shop("one", 0, line({ condition }))], [], NO_FILTERS).condition,
      ).toEqual([condition]);
      expect(label("condition", condition)).toBe(name);
    }
  });
});

// Every pair of replies the API can give, to a request with a cursor and to one without, and with a
// printing whose ID is whole, damaged or left out. The API refuses a cursor only when it got one
// (apps/api/test/proofs/web-tools.test.ts), and only after it has read both IDs.
it("asks the API at most twice for one card", async () => {
  onTestFinished(() => void vi.unstubAllGlobals());
  const refusals = ["printing-unavailable", "invalid-cursor", "not-found", "bad-request", "busy"];
  const details = { ok: true, ...found("a", ["a"]).details, shops: [] };
  const kinds = [...refusals, "found", "broken", "offline"];
  for (const [cursor, printing] of [undefined, "b"].flatMap((cursor) =>
    [undefined, "whole", "damaged"].map((printing) => [cursor, printing]),
  )) {
    for (const first of kinds) {
      for (const second of kinds) {
        const request = vi.fn(async (url: URL) => {
          let kind = request.mock.calls.length === 1 ? first : second;
          const { searchParams } = url;
          const isRead = !["broken", "offline", "busy"].includes(kind);
          if (isRead && searchParams.get("printing") === "damaged") kind = "bad-request";
          else if (kind === "bad-request" && searchParams.has("printing")) kind = "found";
          if (kind === "invalid-cursor" && !searchParams.has("cursor")) kind = "found";
          if (kind === "offline") throw new Error(kind);
          if (kind === "broken") return new Response("<html>", { status: 502 });
          if (kind === "found") return Response.json(details);
          const reply = {
            ok: false,
            refusal: kind,
            message: "No",
            name: "Bolt",
            printings: [],
            nextCursor: null,
          };
          return Response.json(reply, { status: 400 });
        });
        vi.stubGlobal("fetch", request);
        await loadCard({ card: "bolt", cursor, printing }, "https://api.test");
        const damaged = printing === "damaged" && !["broken", "offline", "busy"].includes(first);
        const again = damaged || (cursor && first === "invalid-cursor");
        expect(request).toHaveBeenCalledTimes(again ? 2 : 1);
      }
    }
  }
});
