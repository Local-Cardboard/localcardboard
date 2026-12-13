import { z } from "zod";
import { isDistance, isOnEarth } from "@/db/geography";
import type { Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import type { LoopbackEndpoint } from "@/lib/http-client/moxfield";
import {
  getMoxfieldDeck,
  type MoxfieldDeckFailure,
  type MoxfieldDeckProblem,
} from "@/lib/moxfield/deck";
import { describeProblem } from "@/lib/parse";
import type { Answer } from "@/lib/request-log";
import { checkDeck, DECK_TIME_LIMIT_MS, type DeckCheck } from "./check";
import { PRINTING_MODES } from "./cover";
import { OPTIONAL_SECTIONS, type DeckList } from "./deck-list";
import { readPastedDeck } from "./read-paste";

const MOST_BODY_BYTES = 200_000;
const CLIENT_LEFT = 499;
const SLOTS = 4;
const SLOTS_PER_CLIENT = 2;
const MAX_WAIT_MS = 4_000;
const MAX_STALL_MS = 200;
const MAX_WAITING = 44;

const KEY = Symbol.for("localcardboard.deckRequests");
interface Slots {
  line: RequestLine;
  byClient: Map<string, number>;
}
type WithSlots = typeof globalThis & { [KEY]?: Slots };

function processWideSlots(): Slots {
  const holder = globalThis as WithSlots;
  holder[KEY] ??= { line: new RequestLine(MAX_WAITING, MAX_STALL_MS), byClient: new Map() };
  return holder[KEY];
}

function deckAccess(client: string | undefined, signal: AbortSignal, budget = DECK_TIME_LIMIT_MS) {
  const { line, byClient } = processWideSlots();
  const clientFull = () => client !== undefined && (byClient.get(client) ?? 0) >= SLOTS_PER_CLIENT;
  let waited = 0;

  async function inSlot<T>(work: (timeLeftMs: number) => T | Promise<T>): Promise<T | undefined> {
    if (clientFull()) return;
    if (client !== undefined) byClient.set(client, (byClient.get(client) ?? 0) + 1);
    let admitted = line.take(SLOTS);
    try {
      if (!admitted) {
        const start = performance.now();
        admitted = await line.wait(signal, start + Math.min(budget, MAX_WAIT_MS) - waited);
        if (!admitted) return;
        waited += performance.now() - start;
      }
      return await work(budget - waited);
    } finally {
      if (admitted) line.release(SLOTS);
      if (client !== undefined) {
        const left = byClient.get(client)! - 1;
        if (left === 0) byClient.delete(client);
        else byClient.set(client, left);
      }
    }
  }

  return { clientFull, mustWait: () => line.full(SLOTS), inSlot };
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

function jsonAnswer(status: number, text: string, late = false): Answer {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  return { response: new Response(text, { status, headers }), late };
}

const answer = (status: number, body: object, late = false) =>
  jsonAnswer(status, JSON.stringify(body), late);

const badRequest = (message: string) => answer(400, { refusal: "bad-request", message });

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
  return answer(503, {
    refusal: "unavailable",
    message: "Deck checks are temporarily unavailable",
  });
}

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

interface WaitingPaste {
  close(): void;
  json?: string;
}

const waitingPastes = new WeakMap<Db, Map<string, WaitingPaste>>();

function joinWaitingPastes(db: Db, key: string) {
  let waiting = waitingPastes.get(db);
  if (!waiting) waitingPastes.set(db, (waiting = new Map()));
  const existing = waiting.get(key);
  if (existing) return existing;
  const group: WaitingPaste = {
    close() {
      if (waiting.get(key) === group) waiting.delete(key);
    },
  };
  waiting.set(key, group);
  return group;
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
  const access = deckAccess(client, request.signal, timeLimitMs);
  if (access.clientFull()) return busyAnswer();
  if (access.mustWait() && !(await access.inSlot(() => true))) return busyAnswer();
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
  const db = dbFor("deck");
  const group =
    list !== undefined && access.mustWait()
      ? joinWaitingPastes(db, JSON.stringify(asked.data))
      : undefined;
  try {
    const checked = await access.inSlot(async (timeLeftMs) => {
      group?.close();
      if (group?.json) return jsonAnswer(200, group.json);
      const check = await checkDeck(db, deck, {
        include: new Set(asked.data.include),
        mode,
        area,
        timeLimitMs: timeLeftMs,
      });
      if (!check.ok) {
        const message = "The deck check took longer than its time limit";
        return answer(503, { refusal: check.refusal, message }, true);
      }
      const text = JSON.stringify(deckAnswer(deck, check));
      if (group) group.json = text;
      return jsonAnswer(200, text);
    });
    return checked ?? busyAnswer();
  } finally {
    group?.close();
  }
}
