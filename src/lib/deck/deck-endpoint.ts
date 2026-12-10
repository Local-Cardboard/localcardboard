import { z } from "zod";
import { isDistance, isOnEarth } from "@/db/geography";
import type { Db } from "@/db/query";
import { describeProblem } from "@/lib/parse";
import type { Answer } from "@/lib/request-log";
import { checkDeck, type DeckCheck } from "./check";
import { PRINTING_MODES } from "./cover";
import { OPTIONAL_SECTIONS, type DeckList } from "./deck-list";
import { readPastedDeck } from "./read-paste";

const MOST_BODY_BYTES = 200_000;
const SLOTS = 32;
const RETRY_AFTER_SECONDS = 1;

// On globalThis, so Next's bundles share one count.
const KEY = Symbol.for("localcardboard.deckSlots");
type WithSlots = typeof globalThis & { [KEY]?: { taken: number } };

function theSlots(): { taken: number } {
  const holder = globalThis as WithSlots;
  holder[KEY] ??= { taken: 0 };
  return holder[KEY];
}

async function checkInSlot(...asked: Parameters<typeof checkDeck>): Promise<DeckCheck | "busy"> {
  const slots = theSlots();
  if (slots.taken >= SLOTS) return "busy";
  slots.taken++;
  try {
    return await checkDeck(...asked);
  } finally {
    slots.taken--;
  }
}

const deckRequest = z.strictObject({
  list: z.string(),
  mode: z.enum(PRINTING_MODES).optional(),
  include: z.array(z.enum(OPTIONAL_SECTIONS)).optional(),
  area: z
    .strictObject({
      place: z
        .strictObject({ lat: z.number(), lng: z.number() })
        .refine(isOnEarth, "is not on the earth"),
      miles: z.number().refine(isDistance, "is not a distance above 0"),
    })
    .optional(),
});

type Body = { kind: "json"; value: unknown } | { kind: "too-large" } | { kind: "not-json" };

async function readJsonBody(request: Request): Promise<Body> {
  const chunks: Uint8Array[] = [];
  if (request.body) {
    const reader = request.body.getReader();
    let bytes = 0;
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      bytes += read.value.byteLength;
      if (bytes > MOST_BODY_BYTES) {
        await reader.cancel();
        return { kind: "too-large" };
      }
      chunks.push(read.value);
    }
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    return { kind: "json", value: JSON.parse(text) };
  } catch {
    return { kind: "not-json" };
  }
}

const answer = (status: number, body: unknown, late = false): Answer => ({
  response: Response.json(body, { status, headers: { "Cache-Control": "no-store" } }),
  late,
});

const badRequest = (message: string) => answer(400, { refusal: "bad-request", message });

export function deckAnswer(deck: DeckList, check: Extract<DeckCheck, { ok: true }>) {
  const entryIndex = new Map(check.entries.map(({ entry }, index) => [entry, index]));
  return {
    entries: check.entries,
    notCounted: deck.entries.filter((entry) => !entryIndex.has(entry)),
    leftOut: deck.leftOut,
    exactShortfall: check.cover.exactShortfall,
    shops: check.cover.shops.map(({ pricedSubtotalCents, needs, ...cover }) => ({
      ...cover,
      pricedSubtotalCents: String(pricedSubtotalCents),
      needs: needs.map(({ need, ...covered }) => ({
        entry: entryIndex.get(need.entry)!,
        ...covered,
      })),
    })),
    shopsLeftOut: check.shopsLeftOut,
  };
}

export async function answerDeck(db: Db, request: Request, timeLimitMs?: number): Promise<Answer> {
  if (new URL(request.url).search !== "") {
    return badRequest("The deck check takes nothing in its address: send the area in the body");
  }
  const body = await readJsonBody(request);
  if (body.kind === "too-large") {
    const message = `The deck check's body holds at most ${MOST_BODY_BYTES} bytes`;
    return answer(413, { refusal: "too-large", message });
  }
  if (body.kind === "not-json") return badRequest("The deck check's body is not JSON in UTF-8");
  const asked = deckRequest.safeParse(body.value);
  if (!asked.success) {
    return badRequest(`The deck check's body can't be read: ${describeProblem(asked.error)}`);
  }
  const { list, mode, area } = asked.data;
  const pasted = readPastedDeck(list);
  if (!pasted.ok) return badRequest(pasted.message);
  const include = new Set(asked.data.include);
  const check = await checkInSlot(db, pasted.deck, { include, mode, area, timeLimitMs });
  if (check === "busy") {
    const message = "Too many deck checks are waiting: try again in a second";
    const busy = answer(503, { refusal: "busy", message });
    busy.response.headers.set("Retry-After", String(RETRY_AFTER_SECONDS));
    return busy;
  }
  if (!check.ok) {
    const message = "The deck check took longer than its time limit";
    return answer(503, { refusal: check.refusal, message }, true);
  }
  return answer(200, deckAnswer(pasted.deck, check));
}
