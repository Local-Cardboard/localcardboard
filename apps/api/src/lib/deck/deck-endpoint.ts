import { z } from "zod";
import { isDistance, isOnEarth } from "@/db/geography";
import { goPath } from "@/db/go-endpoint";
import { isAborted, type Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import { deckSubmissionHeaders, type DeckChecked, type DeckRequest } from "@/lib/contract";
import type { LoopbackEndpoint } from "@/lib/http-client/moxfield";
import {
  getMoxfieldDeck,
  parseMoxfieldDeckUrl,
  type MoxfieldDeckFailure,
} from "@/lib/moxfield/deck";
import { moneyFromCents } from "@/lib/money";
import { readJsonBody } from "@/lib/json-body";
import { describeProblem } from "@/lib/parse";
import { BUSY_SECONDS, clientLeft, refuse, refuseTooLarge } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { visitorFrom } from "@/lib/visitor";
import { checkDeck, DECK_TIME_LIMIT_MS, type DeckCheck } from "./check";
import { PRINTING_MODES } from "./cover";
import { OPTIONAL_SECTIONS, type DeckEntry, type DeckList } from "./deck-list";
import { readPastedDeck } from "./read-paste";
import {
  acceptsGzip,
  answerOnce,
  isKnownSubmission,
  unrecorded,
  type RepeatLimits,
  type SharedAttempt,
} from "./same-submission";
import { submissionAttempt } from "./submission-claims";

const MOST_BODY_BYTES = 200_000;
const NOT_KEPT = { "Cache-Control": "no-store" };
// Two Postgres connections run deck checks and two more wait at the pool gate. Up to 44
// more can wait in line while places keep opening, sharing the five-second check budget.
const SLOTS = 4;
const SLOTS_PER_CLIENT = 2;
const MAX_WAIT_MS = 4_000;
// Slow 200-300 ms deck checks should not evict waiting players; keep under the 1 s claim limit.
const MAX_STALL_MS = 800;
const MAX_WAITING = 44;
// If reading a body after waiting in line takes longer than this, release the place so
// slow uploads cannot hold active check slots.
const MAX_READ_HOLD_MS = 100;

const KEY = Symbol.for("localcardboard.deckRequests");
interface DeckSlots {
  line: RequestLine;
  byClient: Map<string, number>;
}
type WithSlots = typeof globalThis & { [KEY]?: DeckSlots };

function processWideSlots(): DeckSlots {
  const holder = globalThis as WithSlots;
  holder[KEY] ??= { line: new RequestLine(MAX_WAITING, MAX_STALL_MS), byClient: new Map() };
  return holder[KEY];
}

interface DeckPlace {
  release(): void;
}

type DeckAdmission =
  | { kind: "admitted"; place: DeckPlace }
  | { kind: "busy" }
  | { kind: "aborted" };

// Single decision point for admitting, waiting or refusing a deck check. The wait in line
// and the check share one budget. A Moxfield fetch counts against neither. An upload counts
// only against the wait, so a slow connection still gets a full check when a place is free.
function createDeckAdmission(client: string | undefined, budget = DECK_TIME_LIMIT_MS) {
  const { line, byClient } = processWideSlots();
  const started = performance.now();
  const maxWaitMs = Math.min(budget, MAX_WAIT_MS);
  let excludedMs = 0;
  let uploadMs = 0;

  const clientFull = () => client !== undefined && (byClient.get(client) ?? 0) >= SLOTS_PER_CLIENT;

  const releaseClient = () => {
    if (client === undefined) return;
    const left = byClient.get(client)! - 1;
    if (left === 0) byClient.delete(client);
    else byClient.set(client, left);
  };

  const holdPlace = (): DeckPlace => {
    let held = true;
    return {
      release() {
        if (!held) return;
        held = false;
        releaseClient();
        line.release(SLOTS);
      },
    };
  };

  async function reservePlace(signal: AbortSignal): Promise<DeckAdmission> {
    if (clientFull()) return { kind: "busy" };
    if (client !== undefined) byClient.set(client, (byClient.get(client) ?? 0) + 1);
    let admitted = line.take(SLOTS);
    if (!admitted) {
      const waitUntil = started + excludedMs + maxWaitMs;
      admitted = await line.wait(signal, waitUntil);
      if (!admitted) {
        releaseClient();
        return signal.aborted ? { kind: "aborted" } : { kind: "busy" };
      }
    }
    return { kind: "admitted", place: holdPlace() };
  }

  function waitBeforeReading(
    signal: AbortSignal,
  ): DeckAdmission | Promise<DeckAdmission> | undefined {
    if (clientFull()) return { kind: "busy" };
    if (!line.full(SLOTS)) return undefined;
    return reservePlace(signal);
  }

  function excludeTime(durationMs: number) {
    excludedMs += durationMs;
  }

  function excludeUpload(durationMs: number) {
    uploadMs += durationMs;
  }

  function timeLeftMs() {
    return started + excludedMs + uploadMs + budget - performance.now();
  }

  return { waitBeforeReading, reservePlace, excludeTime, excludeUpload, timeLeftMs };
}

const optionalSections: ReadonlySet<unknown> = new Set(OPTIONAL_SECTIONS);

// zod describes every wrong section, and one body can hold 100,000 of them. Drop what follows
// the first, so refusing the body doesn't hold up the site's one thread.
function upToFirstWrongSection(include: unknown): unknown {
  if (!Array.isArray(include)) return include;
  const wrong = include.findIndex((section) => !optionalSections.has(section));
  return wrong === -1 ? include : include.slice(0, wrong + 1);
}

const deckRequest = z.strictObject({
  list: z.string().optional(),
  link: z.string().optional(),
  mode: z.enum(PRINTING_MODES).optional(),
  include: z.preprocess(upToFirstWrongSection, z.array(z.enum(OPTIONAL_SECTIONS))).optional(),
  area: z
    .strictObject({
      place: z
        .strictObject({ lat: z.number(), lng: z.number() })
        .refine(isOnEarth, "is not on the earth"),
      miles: z.number().refine(isDistance, "is not a distance above 0"),
    })
    .optional(),
}) satisfies z.ZodType<DeckRequest>;

const badRequest = (message: string) => refuse({ refusal: "bad-request", message });

function deckClient(headers: Headers): string | undefined | Answer {
  const source = process.env.LCB_DECK_CLIENT_SOURCE;
  if (!source) return undefined;
  if (source !== "cloudflare-tunnel") {
    console.error("Invalid LCB_DECK_CLIENT_SOURCE for deck checks");
  } else {
    const visitor = visitorFrom(headers);
    if (visitor) return visitor;
    console.error("Deck checks need one valid CF-Connecting-IP from the tunnel");
  }
  return refuse({ refusal: "unavailable", message: "Deck checks are temporarily unavailable" });
}

const ID_HEADER = "Deck-Submission-ID";
const ATTEMPT_HEADER = "Deck-Submission-Attempt";

function readSubmission(headers: Headers): { id: string; recovery: boolean } | undefined | Answer {
  const id = headers.get(ID_HEADER);
  const attempt = headers.get(ATTEMPT_HEADER);
  if (id === null && attempt === null) return undefined;
  const sent = deckSubmissionHeaders.safeParse({
    ...(id !== null && { [ID_HEADER]: id }),
    ...(attempt !== null && { [ATTEMPT_HEADER]: attempt }),
  });
  // Name the headers without repeating what they held.
  if (!sent.success) {
    return badRequest(
      `${ID_HEADER} must be one random UUID (version 4), and ${ATTEMPT_HEADER} original or recovery`,
    );
  }
  return {
    id: sent.data[ID_HEADER].toLowerCase(),
    recovery: sent.data[ATTEMPT_HEADER] === "recovery",
  };
}

const holdsLink = (body: unknown) => typeof body === "object" && body !== null && "link" in body;

const alreadySubmitted = () =>
  refuse({
    refusal: "already-submitted",
    message: "This deck check already started and its answer is gone. Submit the deck again.",
  });

// What to answer when this request may not start its attempt. Each copy of the attempt
// gets an answer of its own.
async function notStarted(attempt: SharedAttempt): Promise<(() => Answer) | undefined> {
  const claim = await attempt.claim();
  if (claim === "claimed" && !attempt.started) return undefined;
  return claim === "uncertain" ? unrecorded : alreadySubmitted;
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
  const entryIndex = new Map<DeckEntry, number>();
  const checked = new Set<DeckEntry>();
  for (let i = 0; i < check.entries.length; i++) {
    const { entry } = check.entries[i]!;
    entryIndex.set(entry, i);
    checked.add(entry);
  }
  for (let i = 0; i < check.basicLands.length; i++) checked.add(check.basicLands[i]!.entry);
  const answered = ({ entry, card }: (typeof check.entries)[number]) => ({
    entry: written(entry),
    card,
  });
  const isoCache = new Map<Date, string>();
  const isoOf = (date: Date) => {
    let cached = isoCache.get(date);
    if (cached === undefined) {
      cached = date.toISOString();
      isoCache.set(date, cached);
    }
    return cached;
  };
  // Every shop covers the same list of needs in the same order, so resolve entry indexes once.
  const firstNeeds = check.cover.shops[0]?.needs;
  const needEntries = firstNeeds?.map(({ need }) => entryIndex.get(need.entry)!);
  const shops = check.cover.shops.map(({ pricedSubtotalCents, needs: coverNeeds, ...cover }) => {
    const shopGoPath = goPath(cover.shop.slug, "deck");
    const lineGoPrefix = `${shopGoPath}&printing=`;
    const mappedNeeds = new Array<DeckChecked["shops"][number]["needs"][number]>(coverNeeds.length);
    for (let i = 0; i < coverNeeds.length; i++) {
      const { need, lines: srcLines, ...covered } = coverNeeds[i]!;
      const entry =
        needEntries && firstNeeds![i]?.need.entry === need.entry
          ? needEntries[i]!
          : entryIndex.get(need.entry)!;
      let lines: DeckChecked["shops"][number]["needs"][number]["lines"];
      if (srcLines.length === 0) {
        lines = [];
      } else {
        lines = new Array(srcLines.length);
        for (let j = 0; j < srcLines.length; j++) {
          const { lang, shopPriceCents, lastUpdated, madeUp, ...line } = srcLines[j]!;
          lines[j] = {
            ...line,
            language: lang,
            shopPrice: shopPriceCents === null ? null : moneyFromCents(shopPriceCents),
            lastUpdated: isoOf(lastUpdated),
            ...(madeUp && { madeUp }),
            goPath: `${lineGoPrefix}${line.scryfallId}`,
          };
        }
      }
      mappedNeeds[i] = {
        entry,
        ...covered,
        lines,
      };
    }
    return {
      ...cover,
      pricedSubtotal: moneyFromCents(pricedSubtotalCents),
      goPath: shopGoPath,
      needs: mappedNeeds,
    };
  });
  return {
    ok: true,
    entries: check.entries.map(answered),
    basicLandsLeftOut: check.basicLands.map(answered),
    notCounted: deck.entries.filter((entry) => !checked.has(entry)).map(written),
    leftOut: deck.leftOut,
    exactShortfall: check.cover.exactShortfall,
    shops,
    shopsLeftOut: check.shopsLeftOut,
  };
}

interface DeckOptions extends RepeatLimits {
  timeLimitMs?: number;
  endpoint?: LoopbackEndpoint;
}

export async function answerDeck(
  dbFor: (pool: "deck" | "moxfield" | "claims") => Db,
  request: Request,
  { timeLimitMs, endpoint, ...limits }: DeckOptions = {},
): Promise<Answer> {
  const client = deckClient(request.headers);
  if (typeof client === "object") return client;
  if (new URL(request.url).search !== "") {
    return badRequest("The deck check takes nothing in its address: send the area in the body");
  }
  const sent = readSubmission(request.headers);
  if (sent && "response" in sent) return sent;
  const submission = sent && submissionAttempt(() => dbFor("claims"), sent.id, sent);
  const admission = createDeckAdmission(client, timeLimitMs);
  // A full or stopped line answers busy before the body is read. Reading and parsing a
  // long paste takes the site's one thread, which the shop link needs too. A copy of a
  // submission this process is answering needs no place, so it is never told busy here.
  const known = submission !== undefined && isKnownSubmission(submission.id);
  const waiting = known ? undefined : admission.waitBeforeReading(request.signal);
  const preRead = waiting instanceof Promise ? await waiting : waiting;
  if (preRead && preRead.kind !== "admitted") return busyAnswer();

  let reserved: DeckPlace | undefined = preRead?.place;
  const releaseReserved = () => {
    reserved?.release();
    reserved = undefined;
  };
  let body: Awaited<ReturnType<typeof readJsonBody>>;
  const readHold = reserved ? setTimeout(releaseReserved, MAX_READ_HOLD_MS) : undefined;
  const uploadStart = performance.now();
  try {
    body = await readJsonBody(request, MOST_BODY_BYTES);
    admission.excludeUpload(performance.now() - uploadStart);
  } catch (error) {
    releaseReserved();
    throw error;
  } finally {
    clearTimeout(readHold);
  }
  if (body.kind !== "json") {
    releaseReserved();
    if (body.kind === "left") {
      return clientLeft("The body stopped before its end");
    }
    if (body.kind === "too-large") {
      const message = `The deck check's body holds at most ${MOST_BODY_BYTES} bytes`;
      return refuseTooLarge(message, body);
    }
    return badRequest("The deck check's body is not JSON in UTF-8");
  }

  if (sent?.recovery && holdsLink(body.value)) {
    releaseReserved();
    return badRequest("Only a pasted list can be recovered: the player must submit a link again");
  }

  const takeReserved = () => {
    const place = reserved;
    reserved = undefined;
    return place;
  };

  const checkSubmission = async (signal: AbortSignal, attempt?: SharedAttempt) => {
    let place = takeReserved();
    try {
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
        // Hold no check place while waiting on Moxfield.
        place?.release();
        place = undefined;
        if (attempt && parseMoxfieldDeckUrl(link)) {
          const refused = await notStarted(attempt);
          if (refused) return { refused };
          // Until the gate says nothing was sent, count the read as made.
          attempt.started = true;
        }
        const moxfieldStart = performance.now();
        const read = await getMoxfieldDeck(dbFor("moxfield"), link, { signal, endpoint });
        admission.excludeTime(performance.now() - moxfieldStart);
        if (attempt) attempt.started = read.sent;
        if (!read.ok) {
          if (read.why === "aborted") return { aborted: true as const };
          return moxfieldRefusal(read);
        }
        deck = read.deck;
      } else {
        return badRequest("The deck check's body holds either a list or a link");
      }
      if (list !== undefined && signal.aborted) return { aborted: true as const };
      if (!place) {
        // A link has spent its Moxfield read, so it waits even if everyone has left: a copy
        // sent again since gets this check's answer.
        const waiting = list !== undefined ? signal : new AbortController().signal;
        const admitted = await admission.reservePlace(waiting);
        if (admitted.kind === "aborted") return { aborted: true as const };
        if (admitted.kind === "busy") return busyAnswer();
        place = admitted.place;
      }
      // Take the place first, so a busy line never uses up the attempt.
      if (attempt && list !== undefined) {
        const refused = await notStarted(attempt);
        if (refused) return { refused };
        // Everyone who sent the list can leave while its ID is recorded. Nothing has
        // started, so the ID is given back.
        if (signal.aborted) return { aborted: true as const };
        attempt.started = true;
      }
      const include = new Set(asked.data.include);
      let check: DeckCheck;
      try {
        check = await checkDeck(dbFor("deck"), deck, {
          include,
          mode,
          area,
          timeLimitMs: admission.timeLeftMs(),
          // A link has spent its Moxfield read, so finish it for any retry; a pasted list
          // cancels its Postgres query as soon as every connected caller leaves.
          signal: list !== undefined ? signal : undefined,
        });
      } catch (error) {
        if (isAborted(error)) return { aborted: true as const };
        throw error;
      }
      if (!check.ok) {
        const message = "The deck check took longer than its time limit";
        return refuse({ refusal: check.refusal, message }, true);
      }
      return {
        status: 200,
        headers: { ...NOT_KEPT, "Content-Type": "application/json" },
        bodyBytes: Buffer.from(JSON.stringify(deckAnswer(deck, check)), "utf8"),
        late: false,
      };
    } finally {
      place?.release();
    }
  };
  return answerOnce(body.bytes, request.signal, checkSubmission, limits, {
    submission,
    onReuse: releaseReserved,
    acceptsGzip: acceptsGzip(request.headers.get("accept-encoding")),
  });
}
