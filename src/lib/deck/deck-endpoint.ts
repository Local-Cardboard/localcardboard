import { z } from "zod";
import { isDistance, isOnEarth } from "@/db/geography";
import type { Db } from "@/db/query";
import type { LoopbackEndpoint } from "@/lib/http-client/moxfield";
import {
  getMoxfieldDeck,
  type MoxfieldDeckFailure,
  type MoxfieldDeckProblem,
} from "@/lib/moxfield/deck";
import { describeProblem } from "@/lib/parse";
import type { Answer } from "@/lib/request-log";
import { checkDeck, type DeckCheck } from "./check";
import { PRINTING_MODES } from "./cover";
import { OPTIONAL_SECTIONS, type DeckList } from "./deck-list";
import { readPastedDeck } from "./read-paste";

const MOST_BODY_BYTES = 200_000;
const CLIENT_LEFT = 499;
// The deck pool runs 2 checks at a time. With deck checks and searches flooding together,
// the rehearsal box finished about 7 checks of 1,000 cards a second, so the last of 16
// places waits about 2.3 s, under half the 5 s time limit. A check past them answers busy
// at once, instead of waiting until it runs out of time (decision 164).
const SLOTS = 16;

const KEY = Symbol.for("localcardboard.deckSlots");
type WithSlots = typeof globalThis & { [KEY]?: { taken: number } };

function processWideSlots(): { taken: number } {
  const holder = globalThis as WithSlots;
  holder[KEY] ??= { taken: 0 };
  return holder[KEY];
}

async function checkInSlot(...asked: Parameters<typeof checkDeck>): Promise<DeckCheck | "busy"> {
  const slots = processWideSlots();
  if (slots.taken >= SLOTS) return "busy";
  slots.taken++;
  try {
    return await checkDeck(...asked);
  } finally {
    slots.taken--;
  }
}

const deckRequest = z.strictObject({
  list: z.string().optional(),
  link: z.string().optional(),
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

type Body =
  | { kind: "json"; value: unknown }
  | { kind: "too-large" }
  | { kind: "not-json" }
  | { kind: "left" };

// The body comes over the player's connection, so a read fails only when that
// connection breaks: the player left before sending all of it.
async function readJsonBody(request: Request): Promise<Body> {
  const chunks: Uint8Array[] = [];
  if (request.body) {
    const reader = request.body.getReader();
    let bytes = 0;
    for (;;) {
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await reader.read();
      } catch {
        return { kind: "left" };
      }
      if (read.done) break;
      bytes += read.value.byteLength;
      if (bytes > MOST_BODY_BYTES) {
        // The cancel fails if the player left just now. The body is too large
        // either way.
        await reader.cancel().catch(() => {});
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

function busyAnswer(): Answer {
  const message = "Too many deck checks are waiting: try again in a second";
  const busy = answer(503, { refusal: "busy", message });
  busy.response.headers.set("Retry-After", "1");
  return busy;
}

const MOXFIELD_STATUS = {
  "not-found-or-private": 404,
  private: 404,
  busy: 503,
  paused: 503,
  unconfigured: 503,
  mismatch: 502,
  shape: 502,
  "too-large": 502,
  aborted: 502,
  trouble: 502,
} as const satisfies Record<Exclude<MoxfieldDeckProblem, "link">, number>;

function moxfieldRefusal({ why, message, waitMs }: MoxfieldDeckFailure): Answer {
  if (why === "link") return badRequest(message);
  const refused = answer(MOXFIELD_STATUS[why], { refusal: why, message });
  if (waitMs !== undefined) {
    refused.response.headers.set("Retry-After", String(Math.ceil(waitMs / 1000)));
  }
  return refused;
}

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

export async function answerDeck(
  dbFor: (pool: "deck" | "moxfield") => Db,
  request: Request,
  { timeLimitMs, endpoint }: { timeLimitMs?: number; endpoint?: LoopbackEndpoint } = {},
): Promise<Answer> {
  if (new URL(request.url).search !== "") {
    return badRequest("The deck check takes nothing in its address: send the area in the body");
  }
  // A full line answers busy before the body is read. Reading and parsing a long paste
  // takes the site's one thread, which the shop link needs too (decision 164).
  if (processWideSlots().taken >= SLOTS) return busyAnswer();
  const body = await readJsonBody(request);
  if (body.kind === "left") {
    // 499 is the status nginx logs for a client that closed its request. It is
    // not a 5xx, so the request log does not count it as our failure. No one
    // gets this answer, since the connection is gone.
    return answer(CLIENT_LEFT, { refusal: "left", message: "The body stopped before its end" });
  }
  if (body.kind === "too-large") {
    const message = `The deck check's body holds at most ${MOST_BODY_BYTES} bytes`;
    return answer(413, { refusal: "too-large", message });
  }
  if (body.kind === "not-json") return badRequest("The deck check's body is not JSON in UTF-8");
  const asked = deckRequest.safeParse(body.value);
  if (!asked.success) {
    return badRequest(`The deck check's body can't be read: ${describeProblem(asked.error)}`);
  }
  const { list, link, mode, area } = asked.data;
  let deck: DeckList;
  if (list !== undefined && link === undefined) {
    const pasted = readPastedDeck(list);
    if (!pasted.ok) return badRequest(pasted.message);
    deck = pasted.deck;
  } else if (link !== undefined && list === undefined) {
    const read = await getMoxfieldDeck(dbFor("moxfield"), link, {
      signal: request.signal,
      endpoint,
    });
    if (!read.ok) return moxfieldRefusal(read);
    deck = read.deck;
  } else {
    return badRequest("The deck check's body holds either a list or a link");
  }
  const include = new Set(asked.data.include);
  const check = await checkInSlot(dbFor("deck"), deck, { include, mode, area, timeLimitMs });
  if (check === "busy") return busyAnswer();
  if (!check.ok) {
    const message = "The deck check took longer than its time limit";
    return answer(503, { refusal: check.refusal, message }, true);
  }
  return answer(200, deckAnswer(deck, check));
}
