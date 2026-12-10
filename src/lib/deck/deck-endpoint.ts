import { z } from "zod";
import { isDistance, isOnEarth } from "@/db/geography";
import type { Db } from "@/db/query";
import { describeProblem } from "@/lib/parse";
import type { Answer } from "@/lib/request-log";
import { checkDeck } from "./check";
import { PRINTING_MODES } from "./cover";
import { includedSections, OPTIONAL_SECTIONS } from "./deck-list";
import { readPastedDeck } from "./read-paste";

// The 300-entry bench list is 5,696 bytes, so 1,000 entries and the JSON around them fit.
const MOST_BODY_BYTES = 200_000;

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

const answer = (status: number, body: unknown, late = false): Answer => ({
  response: Response.json(body, { status, headers: { "Cache-Control": "no-store" } }),
  late,
});

const badRequest = (message: string) => answer(400, { refusal: "bad-request", message });

// The body as text, or undefined once it passes MOST_BODY_BYTES, when the rest is never read.
async function readBody(request: Request): Promise<string | undefined> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    bytes += read.value.byteLength;
    if (bytes > MOST_BODY_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(read.value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function readJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

// The place travels in the body, so no address, proxy log or browser history holds it.
export async function answerDeck(db: Db, request: Request, timeLimitMs?: number): Promise<Answer> {
  if (new URL(request.url).search !== "") {
    return badRequest("The deck check takes nothing in its address: send the area in the body");
  }
  const text = await readBody(request);
  if (text === undefined) {
    const message = `The deck check's body holds at most ${MOST_BODY_BYTES} bytes`;
    return answer(413, { refusal: "too-large", message });
  }
  const json = readJson(text);
  if (!json.ok) return badRequest("The deck check's body is not JSON");
  const asked = deckRequest.safeParse(json.value);
  if (!asked.success) {
    return badRequest(`The deck check's body can't be read: ${describeProblem(asked.error)}`);
  }
  const { list, mode, area } = asked.data;
  const pasted = readPastedDeck(list);
  if (!pasted.ok) return badRequest(pasted.message);
  const include = new Set(asked.data.include);
  const check = await checkDeck(db, pasted.deck, { include, mode, area, timeLimitMs });
  if (!check.ok) {
    const message = "The deck check took longer than its time limit";
    return answer(503, { refusal: check.refusal, message }, true);
  }
  const sections = includedSections(include);
  const placeOf = new Map(check.entries.map(({ entry }, place) => [entry, place]));
  return answer(200, {
    entries: check.entries,
    notCounted: pasted.deck.entries.filter(({ section }) => !sections.has(section)),
    leftOut: pasted.deck.leftOut,
    exactShortfall: check.cover.exactShortfall,
    // Each need points at its entry by place, so a shop never repeats the entries.
    shops: check.cover.shops.map(({ pricedSubtotalCents, needs, ...cover }) => ({
      ...cover,
      // Cents as text: a subtotal can pass what a JSON number holds exactly.
      pricedSubtotalCents: String(pricedSubtotalCents),
      needs: needs.map(({ need, ...covered }) => ({ entry: placeOf.get(need.entry)!, ...covered })),
    })),
    shopsLeftOut: check.shopsLeftOut,
  });
}
