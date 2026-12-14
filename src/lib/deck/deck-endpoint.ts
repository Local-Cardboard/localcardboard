import { z } from "zod";
import { isDistance, isOnEarth } from "@/db/geography";
import { goPath } from "@/db/go-endpoint";
import type { Db } from "@/db/query";
import type { DeckChecked, DeckRequest } from "@/lib/contract";
import type { LoopbackEndpoint } from "@/lib/http-client/moxfield";
import { getMoxfieldDeck, type MoxfieldDeckFailure } from "@/lib/moxfield/deck";
import { moneyFromCents } from "@/lib/money";
import { describeProblem } from "@/lib/parse";
import { BUSY_SECONDS, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { checkDeck, type DeckCheck } from "./check";
import { PRINTING_MODES } from "./cover";
import { OPTIONAL_SECTIONS, type DeckEntry, type DeckList } from "./deck-list";
import { readPastedDeck } from "./read-paste";

const MOST_BODY_BYTES = 200_000;
const NOT_KEPT = { "Cache-Control": "no-store" };
const CLIENT_LEFT = 499;
// Two connections run checks. One more pair can wait within the five-second limit
// even during a full snapshot build on the rehearsal server (decision 164).
const SLOTS = 4;
const SLOTS_PER_CLIENT = 2;

const KEY = Symbol.for("localcardboard.deckSlots");
interface Slots {
  taken: number;
  byClient: Map<string, number>;
}
type WithSlots = typeof globalThis & { [KEY]?: Slots };

function processWideSlots(): Slots {
  const holder = globalThis as WithSlots;
  holder[KEY] ??= { taken: 0, byClient: new Map() };
  return holder[KEY];
}

function full(slots: Slots, client: string | undefined) {
  return (
    slots.taken >= SLOTS ||
    (client !== undefined && (slots.byClient.get(client) ?? 0) >= SLOTS_PER_CLIENT)
  );
}

async function checkInSlot(
  slots: Slots,
  client: string | undefined,
  ...asked: Parameters<typeof checkDeck>
): Promise<DeckCheck | "busy"> {
  if (full(slots, client)) return "busy";
  slots.taken++;
  if (client !== undefined) slots.byClient.set(client, (slots.byClient.get(client) ?? 0) + 1);
  try {
    return await checkDeck(...asked);
  } finally {
    slots.taken--;
    if (client !== undefined) {
      const left = slots.byClient.get(client)! - 1;
      if (left === 0) slots.byClient.delete(client);
      else slots.byClient.set(client, left);
    }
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
}) satisfies z.ZodType<DeckRequest>;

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

const badRequest = (message: string) => refuse({ refusal: "bad-request", message });

// Map IPv4 to IPv6 first, so URL gives both spellings of the same address one key.
const clientAddress = z.union([z.ipv4().transform((ip) => `::ffff:${ip}`), z.ipv6()]);

function deckClient(headers: Headers): string | undefined | Answer {
  const source = process.env.LCB_DECK_CLIENT_SOURCE;
  if (!source) return undefined;
  if (source !== "cloudflare-tunnel") {
    console.error("Invalid LCB_DECK_CLIENT_SOURCE for deck checks");
  } else {
    const address = clientAddress.safeParse(headers.get("CF-Connecting-IP"));
    const key = address.success && URL.parse(`http://[${address.data}]`)?.hostname;
    if (key) return key;
    console.error("Deck checks need one valid CF-Connecting-IP from the tunnel");
  }
  return refuse({ refusal: "unavailable", message: "Deck checks are temporarily unavailable" });
}

const busyAnswer = () =>
  refuse({
    refusal: "busy",
    message: "Too many deck checks are waiting: try again in a second",
    retryAfterSeconds: BUSY_SECONDS,
  });

// A link that isn't a Moxfield deck's is the player's text, as a pasted list is. Moxfield's
// own busy and too-large get names of their own, apart from this site's.
function moxfieldRefusal({ why, message, waitMs }: MoxfieldDeckFailure): Answer {
  if (why === "link") return refuse({ refusal: "unreadable-link", message });
  if (why === "busy") return refuse({ refusal: "upstream-busy", message });
  if (why === "too-large") return refuse({ refusal: "upstream-too-large", message });
  if (why !== "paused" || waitMs === undefined) return refuse({ refusal: why, message });
  return refuse({ refusal: why, message, retryAfterSeconds: Math.ceil(waitMs / 1000) });
}

const written = ({ lang, ...entry }: DeckEntry) =>
  lang === undefined ? entry : { ...entry, language: lang };

export function deckAnswer(deck: DeckList, check: Extract<DeckCheck, { ok: true }>): DeckChecked {
  const entryIndex = new Map(check.entries.map(({ entry }, index) => [entry, index]));
  return {
    ok: true,
    entries: check.entries.map(({ entry, card }) => ({ entry: written(entry), card })),
    notCounted: deck.entries.filter((entry) => !entryIndex.has(entry)).map(written),
    leftOut: deck.leftOut,
    exactShortfall: check.cover.exactShortfall,
    shops: check.cover.shops.map(({ pricedSubtotalCents, needs, ...cover }) => ({
      ...cover,
      pricedSubtotal: moneyFromCents(pricedSubtotalCents),
      goPath: goPath(cover.shop.slug, "deck"),
      needs: needs.map(({ need, lines, ...covered }) => ({
        entry: entryIndex.get(need.entry)!,
        ...covered,
        lines: lines.map(({ lang, shopPriceCents, lastUpdated, madeUp, ...line }) => ({
          ...line,
          language: lang,
          shopPrice: shopPriceCents === null ? null : moneyFromCents(shopPriceCents),
          lastUpdated: lastUpdated.toISOString(),
          ...(madeUp && { madeUp }),
          goPath: goPath(cover.shop.slug, "deck", line.scryfallId),
        })),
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
  const client = deckClient(request.headers);
  if (typeof client === "object") return client;
  if (new URL(request.url).search !== "") {
    return badRequest("The deck check takes nothing in its address: send the area in the body");
  }
  // A full line answers busy before the body is read. Reading and parsing a long paste
  // takes the site's one thread, which the shop link needs too (decision 164).
  const slots = processWideSlots();
  if (full(slots, client)) return busyAnswer();
  const body = await readJsonBody(request);
  if (body.kind === "left") {
    // 499 is the status nginx logs for a client that closed its request. It is
    // not a 5xx, so the request log does not count it as our failure. No one
    // gets this answer, since the connection is gone.
    const body = { ok: false, refusal: "left", message: "The body stopped before its end" };
    return {
      response: Response.json(body, { status: CLIENT_LEFT, headers: NOT_KEPT }),
      late: false,
    };
  }
  if (body.kind === "too-large") {
    const message = `The deck check's body holds at most ${MOST_BODY_BYTES} bytes`;
    return refuse({ refusal: "too-large", message });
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
    if (!pasted.ok) return refuse({ refusal: "unreadable-list", message: pasted.message });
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
  const check = await checkInSlot(slots, client, dbFor("deck"), deck, {
    include,
    mode,
    area,
    timeLimitMs,
  });
  if (check === "busy") return busyAnswer();
  if (!check.ok) {
    const message = "The deck check took longer than its time limit";
    return refuse({ refusal: check.refusal, message }, true);
  }
  return { response: Response.json(deckAnswer(deck, check), { headers: NOT_KEPT }), late: false };
}
