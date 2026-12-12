import type { CardResponse } from "@/lib/cards";
import type { Answer } from "@/lib/request-log";
import { readUrlArea } from "@/lib/search-area";
import { isScryfallId } from "@/lib/scryfall/shapes";
import { readCardPage, type CardSubject } from "./card-page";
import { isTimedOut, readsBefore, type Db } from "./query";

const STATUS = {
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

const KEY = Symbol.for("localcardboard.cardSlots");
const holder = globalThis as typeof globalThis & { [KEY]?: number };
const SLOTS = 4;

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
  holder[KEY] ??= 0;
  if (holder[KEY] >= SLOTS) return answer({ ok: false, refusal: "busy" });
  holder[KEY]++;
  try {
    const read = readsBefore(db, performance.now() + timeLimitMs);
    const options = { ...asked, cursor, pageSize: Number(size), now: new Date() };
    return answer(await read((tx) => readCardPage(tx, subject, options)));
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return answer({ ok: false, refusal: "timed-out" });
  } finally {
    holder[KEY]--;
  }
}
