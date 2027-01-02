import type { CardPrintingsResponse, CardResponse } from "@/lib/contract";
import { hiddenTagIds } from "@/lib/hidden-tag-file";
import { BUSY_SECONDS, busyAnswer, clientLeft, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { readUrlArea } from "@/lib/search-area";
import { isScryfallId } from "@/lib/scryfall/shapes";
import { shopSlug } from "@/lib/shop-file";
import {
  readCardPage,
  readCardPrintings,
  type CardSubject,
  type PrintingListingsOption,
} from "./card-page";
import { offerPlansFor } from "./offer-plans";
import {
  AbortedError,
  canReadAgain,
  DeadlineExceeded,
  isAborted,
  isTimedOut,
  readsBefore,
  type Db,
} from "./query";
import { RequestLine } from "./request-line";
import {
  isCacheableDb,
  readCardFreshness,
  responseCacheFor,
  type CacheComputeResult,
  type CardFreshness,
} from "./response-cache";
import { prepareSqlSearch } from "./search/engine";
import { setSymbolCacheGeneration } from "./set-symbols";

function answer(body: CardResponse | CardPrintingsResponse): Answer {
  if (!body.ok) return refuse(body, body.refusal === "timed-out");
  const headers = { "Cache-Control": "no-store" };
  return { response: Response.json(body, { headers }), late: false };
}

const badRequest = (message: string) => answer({ ok: false, refusal: "bad-request", message });

const TIMED_OUT = {
  ok: false,
  refusal: "timed-out",
  message: "The card took too long to load. Try again in a second.",
  retryAfterSeconds: BUSY_SECONDS,
} as const;

type Path = { cardKey: string } | { printingId: string };

function readSubject(path: Path, params: URLSearchParams): CardSubject | null {
  if ("printingId" in path) {
    return !params.has("printing") && isScryfallId(path.printingId) ? path : null;
  }
  if (!isScryfallId(path.cardKey)) return null;
  const ids = params.getAll("printing");
  if (!ids.length) return path;
  // A refusal repeats this ID, and the contract's IDs are in lower case.
  return ids.length === 1 && isScryfallId(ids[0])
    ? { ...path, printingId: ids[0].toLowerCase() }
    : null;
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

const MAX_PROBE_TIMEOUT_MS = 2_147_483_647;

interface ColdProbe {
  readonly promise: Promise<boolean>;
  waiters: number;
}

const coldProbesByDb = new WeakMap<Db, ColdProbe>();

function awaitColdProbe(probe: ColdProbe, deadline: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.reject(new AbortedError());
  const leftMs = deadline - performance.now();
  if (leftMs <= 0) return Promise.reject(new DeadlineExceeded());
  probe.waiters++;
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new AbortedError());
    };
    const timer = Number.isFinite(leftMs)
      ? setTimeout(
          () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new DeadlineExceeded());
          },
          Math.max(0, Math.min(Math.ceil(leftMs), MAX_PROBE_TIMEOUT_MS)),
        )
      : undefined;
    signal.addEventListener("abort", onAbort, { once: true });
    probe.promise.then(
      (published) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (signal.aborted) reject(new AbortedError());
        else if (performance.now() >= deadline) reject(new DeadlineExceeded());
        else resolve(published);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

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
  const printingListings = params.get("printingListings") ?? "all";
  if (
    "invalid" in asked ||
    !subject ||
    params.getAll("pageSize").length > 1 ||
    !/^[1-9]\d?$/.test(size) ||
    Number(size) > 48 ||
    params.getAll("printingListings").length > 1 ||
    (printingListings !== "all" && printingListings !== "none")
  ) {
    return badRequest(
      "Check the ID, pageSize from 1 to 48, printingListings as all or none, and place with miles. Send each once. Only the card route takes printing.",
    );
  }
  const cursor = params.get("cursor");
  if (cursor !== null && (!isScryfallId(cursor) || params.getAll("cursor").length > 1)) {
    return answer({
      ok: false,
      refusal: "invalid-cursor",
      message: "The cursor must be one printing ID from nextCursor. Start again without it.",
    });
  }
  const quote = readQuote(params, subject);
  if (quote === null) {
    return badRequest(
      "A shop price needs the card route with printing, q, shop and price together, each once, and price as decimal dollars such as 18.55.",
    );
  }
  const pageSize = Number(size);
  const listingsOption = printingListings as PrintingListingsOption;
  const now = new Date();
  const start = performance.now();
  const deadline = start + timeLimitMs;

  const loadFromDb = async (
    signal: AbortSignal,
    readStart: number,
    readDeadline: number,
    hasSlot = false,
  ): Promise<CardResponse | "busy"> => {
    if (!hasSlot) {
      const waitLimitMs = Math.max(0, readDeadline - readStart);
      if (
        !line.take(SLOTS) &&
        !(await line.wait(signal, readStart + Math.min(MAX_WAIT_MS, waitLimitMs)))
      ) {
        if (signal.aborted) throw new AbortedError();
        return "busy";
      }
    }
    try {
      const read = readsBefore(db, readDeadline, quote && "repeatable read", signal);
      const options = {
        ...asked,
        cursor,
        pageSize,
        printingListings: listingsOption,
        now,
      };
      const lookUp = () =>
        read(async (tx): Promise<CardResponse> => {
          if (!quote) return readCardPage(tx, subject, options);
          const nested = readsBefore(tx, readDeadline, undefined, signal);
          const prepared = await prepareSqlSearch(nested, quote.text, {
            area: asked.area,
            hiddenTags: hiddenTagIds(),
            oneCard: true,
          });
          if (!prepared.ok) {
            const { refusal, message, warnings } = prepared;
            if (refusal === "timed-out") return TIMED_OUT;
            return { ok: false, refusal, message, warnings };
          }
          const { pair, printing, result, extras, taggings, preference, warnings } = prepared;
          const offer = {
            plans: offerPlansFor(db),
            shop: quote.shop,
            previousPrice: quote.previousPrice,
            condition: pair ?? printing,
            result,
            extras,
            taggings,
            preference,
            warnings,
          };
          return nested((txDb) => readCardPage(txDb, subject, { ...options, offer }));
        });
      return await lookUp().catch((error: unknown) => {
        if (!canReadAgain(error) || signal.aborted) throw error;
        return lookUp();
      });
    } finally {
      line.release(SLOTS);
    }
  };

  try {
    if (!quote && timeLimitMs > 0 && isCacheableDb(db) && !line.full(SLOTS)) {
      const cache = responseCacheFor(db, "cards");
      const minuteBucket = Math.floor(now.getTime() / 60_000);
      const subjectKey =
        "cardKey" in subject
          ? `c:${subject.cardKey.toLowerCase()}:${subject.printingId ?? ""}`
          : `p:${subject.printingId.toLowerCase()}`;
      const areaKey = asked.area
        ? `${asked.area.place.lat},${asked.area.place.lng},${asked.area.miles}`
        : "";
      const keyFor = (freshness: CardFreshness) =>
        `${freshness.revision}\0${freshness.generation}\0${freshness.cardAux}\0${setSymbolCacheGeneration()}\0${minuteBucket}\0${subjectKey}\0${areaKey}\0${cursor?.toLowerCase() ?? ""}\0${pageSize}\0${listingsOption}`;

      const serveCached = (freshness: CardFreshness, transferSlot?: () => boolean) =>
        cache.getOrLoad({
          epoch: freshness,
          key: keyFor(freshness),
          deadline,
          signal: request.signal,
          compute: async (groupSignal, groupDeadline): Promise<CacheComputeResult> => {
            const hasSlot = transferSlot?.() ?? false;
            const loaded = await loadFromDb(groupSignal, performance.now(), groupDeadline, hasSlot);
            if (loaded === "busy") {
              return { cacheable: false, retryable: true, build: () => busyAnswer() };
            }
            if (loaded.ok) return { cacheable: true, body: loaded };
            return {
              cacheable: false,
              retryable: loaded.refusal === "timed-out",
              build: () => answer(loaded),
            };
          },
        });

      if (cache.hasPublishedEpoch) {
        const freshness = await readCardFreshness(db, deadline, request.signal);
        if (freshness !== null) return await serveCached(freshness);
        cache.clear();
      } else {
        const activeProbe = coldProbesByDb.get(db);
        if (activeProbe) {
          const published = await awaitColdProbe(activeProbe, deadline, request.signal);
          if (published && !line.full(SLOTS)) {
            const freshness = await readCardFreshness(db, deadline, request.signal);
            if (freshness !== null) return await serveCached(freshness);
            cache.clear();
          }
        } else if (line.take(SLOTS)) {
          let resolveProbe!: (published: boolean) => void;
          const probe: ColdProbe = {
            promise: new Promise<boolean>((resolve) => {
              resolveProbe = resolve;
            }),
            waiters: 0,
          };
          coldProbesByDb.set(db, probe);
          let probeSettled = false;
          const releaseProbe = (published: boolean) => {
            if (probeSettled) return;
            probeSettled = true;
            if (coldProbesByDb.get(db) === probe) coldProbesByDb.delete(db);
            resolveProbe(published);
          };
          let slotTransferred = false;
          try {
            const freshness = await readCardFreshness(db, deadline, request.signal);
            if (freshness !== null) {
              const pendingAnswer = serveCached(freshness, () => {
                if (slotTransferred) return false;
                slotTransferred = true;
                return true;
              });
              releaseProbe(true);
              return await pendingAnswer;
            }
            const hadWaiters = probe.waiters > 0;
            releaseProbe(false);
            if (hadWaiters) await Promise.resolve();
            slotTransferred = true;
            const loaded = await loadFromDb(request.signal, start, deadline, true);
            return loaded === "busy" ? busyAnswer() : answer(loaded);
          } finally {
            releaseProbe(false);
            if (!slotTransferred) line.release(SLOTS);
          }
        }
      }
    }
    const loaded = await loadFromDb(request.signal, start, deadline);
    return loaded === "busy" ? busyAnswer() : answer(loaded);
  } catch (error) {
    if (isAborted(error)) return clientLeft();
    if (!isTimedOut(error)) throw error;
    return answer(TIMED_OUT);
  }
}

const MOST_PRINTINGS_WITHOUT_LISTINGS = 1_000;
const MOST_PRINTINGS_WITH_LISTINGS = 48;

export async function answerCardPrintings(
  db: Db,
  request: Request,
  path: { cardKey: string },
  timeLimitMs = 1_000,
): Promise<Answer> {
  const params = new URL(request.url).searchParams;
  const asked = readUrlArea(params);
  const printingListings = params.get("printingListings") ?? "none";
  const maxSize =
    printingListings === "all" ? MOST_PRINTINGS_WITH_LISTINGS : MOST_PRINTINGS_WITHOUT_LISTINGS;
  const size = params.get("pageSize") ?? (printingListings === "all" ? "24" : String(maxSize));
  if (
    "invalid" in asked ||
    !isScryfallId(path.cardKey) ||
    params.getAll("pageSize").length > 1 ||
    !/^[1-9]\d{0,3}$/.test(size) ||
    Number(size) > maxSize ||
    params.getAll("printingListings").length > 1 ||
    (printingListings !== "all" && printingListings !== "none")
  ) {
    return badRequest(
      "Check the ID, pageSize (1 to 1000 with printingListings=none, 1 to 48 with all), printingListings as none or all, and place with miles. Send each once.",
    );
  }
  const cursor = params.get("cursor");
  if (cursor !== null && (!isScryfallId(cursor) || params.getAll("cursor").length > 1)) {
    return answer({
      ok: false,
      refusal: "invalid-cursor",
      message: "The cursor must be one printing ID from nextCursor. Start again without it.",
    });
  }
  const start = performance.now();
  if (
    !line.take(SLOTS) &&
    !(await line.wait(request.signal, start + Math.min(MAX_WAIT_MS, timeLimitMs)))
  ) {
    return request.signal.aborted ? clientLeft() : busyAnswer();
  }
  try {
    const deadline = start + timeLimitMs;
    const read = readsBefore(db, deadline, undefined, request.signal);
    const options = {
      ...asked,
      cursor,
      pageSize: Number(size),
      printingListings: printingListings as PrintingListingsOption,
      now: new Date(),
    };
    const lookUp = () => read((tx) => readCardPrintings(tx, path.cardKey, options));
    return answer(
      await lookUp().catch((error: unknown) => {
        if (!canReadAgain(error) || request.signal.aborted) throw error;
        return lookUp();
      }),
    );
  } catch (error) {
    if (isAborted(error)) return clientLeft();
    if (!isTimedOut(error)) throw error;
    return answer(TIMED_OUT);
  } finally {
    line.release(SLOTS);
  }
}
