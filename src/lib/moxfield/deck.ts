import type { Db } from "@/db/query";
import type { DeckList } from "@/lib/deck/deck-list";
import {
  moxfieldDeckId,
  moxfieldUserAgentProblem,
  sendDeckRequest,
  type LoopbackEndpoint,
  type MoxfieldDeckId,
} from "@/lib/http-client/moxfield";
import { callMoxfield, type GateAnswer } from "@/lib/moxfield/gate";
import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";

const DECK_HOSTS = new Set(["moxfield.com", "www.moxfield.com"]);
const DECK_PATH = /^\/decks\/([^/]+)\/?$/;

// A deck page's address, with or without https:// and www., or the id on its own.
export function parseMoxfieldDeckUrl(input: string): MoxfieldDeckId | undefined {
  const text = input.trim();
  const id = moxfieldDeckId(text);
  if (id) return id;
  const url = URL.parse(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  if (!url || url.username || url.password || url.port || !DECK_HOSTS.has(url.hostname)) {
    return undefined;
  }
  const inPath = DECK_PATH.exec(url.pathname)?.[1];
  return inPath === undefined ? undefined : moxfieldDeckId(inPath);
}

type DeckProblem =
  | "link"
  | "unconfigured"
  | "not-found-or-private"
  | "private"
  | "mismatch"
  | "shape"
  | "too-large"
  | "paused"
  | "busy"
  | "aborted"
  | "trouble";

type MoxfieldDeckResult =
  | { ok: true; deck: DeckList }
  | { ok: false; why: DeckProblem; message: string };

// Sends nothing for an address that isn't a deck's, or without the user-agent, and
// otherwise one call at most, when the gate and the moxfield_pace row allow it.
export async function getMoxfieldDeck(
  db: Db,
  urlOrId: string,
  options: { signal?: AbortSignal; endpoint?: LoopbackEndpoint } = {},
): Promise<MoxfieldDeckResult> {
  const publicId = parseMoxfieldDeckUrl(urlOrId);
  if (!publicId) {
    return failed("link", "That is not a Moxfield deck's address, such as moxfield.com/decks/…");
  }
  const unconfigured = moxfieldUserAgentProblem();
  if (unconfigured) return failed("unconfigured", unconfigured);
  const { endpoint, signal } = options;
  const answer = await callMoxfield(
    db,
    publicId,
    () => sendDeckRequest(publicId, { endpoint }),
    signal,
  );
  return answer.kind === "deck" ? readMoxfieldDeck(answer.body, publicId) : problemOf(answer);
}

function problemOf(answer: Exclude<GateAnswer, { kind: "deck" }>): MoxfieldDeckResult {
  switch (answer.kind) {
    case "not-found":
      return failed(
        "not-found-or-private",
        "Moxfield has no public or unlisted deck at that address. If the deck is private, paste its deck list instead",
      );
    case "too-large":
      return failed("too-large", "The deck is too large to read: paste its deck list instead");
    case "limited":
    case "refused":
      return failed("paused", "Moxfield asked us to stop for a while: paste the deck list instead");
    case "paused":
      return failed(
        "paused",
        `Moxfield links are paused for ${minutes(answer.waitMs)}: paste the deck list instead`,
      );
    case "busy":
      return failed(
        "busy",
        "Too many decks are waiting for Moxfield: try again in a few seconds, or paste the deck list",
      );
    case "aborted":
      return failed("aborted", "The check was stopped");
    case "trouble":
      return failed(
        "trouble",
        `Moxfield didn't answer properly (${answer.problem}): try again in a minute, or paste the deck list`,
      );
  }
}

function minutes(ms: number): string {
  const count = Math.ceil(ms / 60_000);
  return count === 1 ? "about a minute" : `about ${count} minutes`;
}

function failed(why: DeckProblem, message: string): MoxfieldDeckResult {
  return { ok: false, why, message };
}
