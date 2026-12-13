import type { CardResponse } from "@/lib/cards";
import { hiddenTagIds } from "@/lib/hidden-tag-file";
import type { Answer } from "@/lib/request-log";
import { readUrlArea } from "@/lib/search-area";
import { isScryfallId } from "@/lib/scryfall/shapes";
import { shopSlug } from "@/lib/shop-file";
import { readCardPage, type CardSubject } from "./card-page";
import { offerPlansFor } from "./offer-plans";
import { isTimedOut, readsBefore, type Db } from "./query";
import { RequestLine } from "./request-line";
import { prepareSqlSearch } from "./search/engine";

const STATUS = {
  "search-refused": 200,
  "bad-request": 400,
  "invalid-cursor": 400,
  "not-found": 404,
  "printing-unavailable": 409,
  busy: 503,
  "timed-out": 503,
} as const;

function answer(body: CardResponse): Answer {
  const status = body.ok ? 200 : STATUS[body.refusal];
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (status === 503) headers.set("Retry-After", "1");
  return {
    response: Response.json(body, { status, headers }),
    late: !body.ok && body.refusal === "timed-out",
  };
}

type Path = { cardKey: string } | { printingId: string };

function readSubject(path: Path, params: URLSearchParams): CardSubject | null {
  if ("printingId" in path) {
    return !params.has("printing") && isScryfallId(path.printingId) ? path : null;
  }
  if (!isScryfallId(path.cardKey)) return null;
  const ids = params.getAll("printing");
  if (!ids.length) return path;
  return ids.length === 1 && isScryfallId(ids[0]) ? { ...path, printingId: ids[0] } : null;
}

function readQuote(params: URLSearchParams, subject: CardSubject) {
  const fields = ["shop", "q", "price"];
  if (!fields.some((name) => params.has(name))) return undefined;
  if (!("cardKey" in subject) || !subject.printingId) return null;
  if (fields.some((name) => params.getAll(name).length !== 1)) return null;
  const shop = params.get("shop")!;
  const text = params.get("q")!;
  const previousPrice = params.get("price")!;
  if (!shopSlug.test(shop)) return null;
  if (!/^(?:0|[1-9]\d{0,7})\.\d{2}$/.test(previousPrice) || previousPrice === "0.00") return null;
  return { shop, previousPrice, text };
}

const SLOTS = 4;
const MAX_WAITING = 44;
const MAX_WAIT_MS = 750;
const MAX_STALL_MS = 200;
const KEY = Symbol.for("localcardboard.cardRequests");
const holder = globalThis as typeof globalThis & { [KEY]?: RequestLine };
const line = (holder[KEY] ??= new RequestLine(MAX_WAITING, MAX_STALL_MS));

export async function answerCard(
  db: Db,
  request: Request,
  path: Path,
  timeLimitMs = 1_000,
): Promise<Answer> {
  const params = new URL(request.url).searchParams;
  const asked = readUrlArea(params);
  const subject = readSubject(path, params);
  const size = params.get("pageSize") ?? "24";
  if (
    "invalid" in asked ||
    !subject ||
    params.getAll("pageSize").length > 1 ||
    !/^[1-9]\d?$/.test(size) ||
    Number(size) > 48
  ) {
    return answer({ ok: false, refusal: "bad-request" });
  }
  const cursor = params.get("cursor");
  if (cursor !== null && (!isScryfallId(cursor) || params.getAll("cursor").length > 1)) {
    return answer({ ok: false, refusal: "invalid-cursor" });
  }
  const quote = readQuote(params, subject);
  if (quote === null) return answer({ ok: false, refusal: "bad-request" });
  const start = performance.now();
  if (
    !line.take(SLOTS) &&
    !(await line.wait(request.signal, start + Math.min(MAX_WAIT_MS, timeLimitMs)))
  ) {
    return answer({ ok: false, refusal: "busy" });
  }
  try {
    const deadline = start + timeLimitMs;
    const read = readsBefore(db, deadline, quote && "repeatable read");
    const options = { ...asked, cursor, pageSize: Number(size), now: new Date() };
    if (!quote) return answer(await read((tx) => readCardPage(tx, subject, options)));
    return answer(
      await read(async (tx): Promise<CardResponse> => {
        const nested = readsBefore(tx, deadline);
        const prepared = await prepareSqlSearch(nested, quote.text, {
          area: asked.area,
          hiddenTags: hiddenTagIds(),
        });
        if (!prepared.ok) {
          const { refusal, message, warnings } = prepared;
          if (refusal === "timed-out") return { ok: false, refusal };
          return {
            ok: false,
            refusal: "search-refused",
            search: { ok: false, refusal, message, warnings },
          };
        }
        const { pair, printing, result, extras, preference, warnings } = prepared;
        const offer = {
          plans: offerPlansFor(db),
          shop: quote.shop,
          previousPrice: quote.previousPrice,
          condition: pair ?? printing,
          result,
          extras,
          preference,
          warnings,
        };
        return nested((db) => readCardPage(db, subject, { ...options, offer }));
      }),
    );
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return answer({ ok: false, refusal: "timed-out" });
  } finally {
    line.release(SLOTS);
  }
}
